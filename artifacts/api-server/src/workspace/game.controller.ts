import { randomInt } from "node:crypto";
import { Controller, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import { PlayPublicGameBody } from "@workspace/api-zod";
import { db, Prisma, type campaign } from "@workspace/db";
import { z } from "zod";
import { problem } from "../common/problem";
import { rateLimit, type ApiRequest } from "../common/security";
import { allocateCode } from "./release.service";
import type { Tx } from "./plan-policy";

export function pickSector<T extends { weight: number }>(sectors: T[], value = randomInt(10000)): T {
  if (sectors.length < 2 || sectors.some(s => !Number.isInteger(s.weight) || s.weight < 0) ||
    sectors.reduce((sum, s) => sum + s.weight, 0) !== 10000 || !Number.isInteger(value) || value < 0 || value >= 10000) {
    problem(422, "INVALID_WHEEL", "Колесо настроено некорректно.");
  }
  let bound = 0;
  for (const s of sectors) { bound += s.weight; if (value < bound) return s; }
  problem(422, "INVALID_WHEEL", "Веса не покрывают диапазон.");
}

async function tokenOwner(tx: Tx, raw: string, lock = false) {
  if (!z.uuid().safeParse(raw).success) problem(404, "GAME_NOT_FOUND", "Игра не найдена.");
  const p = await tx.participant.findUnique({ where: { game_token: raw } });
  if (!p) problem(404, "GAME_NOT_FOUND", "Игра не найдена.");
  const rows = await tx.$queryRaw<campaign[]>`SELECT * FROM campaign WHERE id = ${p.campaign_id}::uuid FOR SHARE`;
  const c = rows[0];
  if (!c || c.status === "draft" || !c.use_game) problem(404, "GAME_NOT_FOUND", "Игра не найдена.");
  if (lock) await tx.$executeRaw`SELECT id FROM participant WHERE id = ${p.id}::uuid FOR UPDATE`;
  return { c, p };
}

async function gameState(tx: Tx, c: campaign, participantId: string, requestId?: string) {
  const wheel = await tx.wheel.findUnique({ where: { campaign_id: c.id }, include: { sector: { orderBy: { position: "asc" } } } });
  if (!wheel) problem(404, "GAME_NOT_FOUND", "Игра не найдена.");
  const spins = await tx.spin.findMany({ where: { participant_id: participantId },
    orderBy: { number: "asc" }, include: { sector: true, personal_code: true } });
  const common = await tx.promo_rule.findMany({ where: { campaign_id: c.id, kind: "common", sector_id: { not: null } } });
  const attempts = spins.map(s => ({ id: s.id, number: s.number, sector_id: s.sector_id, sector: s.sector.label, prize: s.sector.prize,
    code: s.personal_code[0]?.value ?? common.find(r => r.sector_id === s.sector_id)?.common_value ?? null,
    created_at: s.created_at.toISOString() }));
  const remaining = Math.max(0, wheel.max_attempts - spins.length);
  const now = Date.now();
  const message = c.status === "stopped" ? "Кампания остановлена. Сохранённые результаты доступны." :
    !c.starts_at || now < c.starts_at.getTime() ? "Игра ещё не началась." :
    !c.ends_at || now >= c.ends_at.getTime() ? "Срок игры завершён. Сохранённые результаты доступны." :
    !remaining ? "Все попытки использованы." : "Можно вращать колесо.";
  return {
    title: wheel.title, description: wheel.description, status: c.status, remaining,
    sectors: wheel.sector.map(s => ({ id: s.id, label: s.label, color: s.color })), attempts,
    request_result: requestId ? attempts[spins.findIndex(s => s.request_id === requestId)] ?? null : attempts.at(-1) ?? null,
    can_play: c.status === "released" && !!remaining && !!c.starts_at && !!c.ends_at &&
      now >= c.starts_at.getTime() && now < c.ends_at.getTime(), message,
  };
}

@Controller("v1/game/:token")
export class GameController {
  @Get()
  async get(@Param("token") token: string, @Req() req: ApiRequest) {
    rateLimit(`game-read:${req.ip}`, 600);
    return db.$transaction(async tx => {
      const { c, p } = await tokenOwner(tx, token);
      return gameState(tx, c, p.id);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Post("visit")
  @HttpCode(200)
  async visit(@Param("token") token: string, @Req() req: ApiRequest) {
    rateLimit(`game-visit:${req.ip}`, 300);
    const parsed = PlayPublicGameBody.strict().safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_VISIT", "Для визита нужен request_id в формате UUID.");
    const { request_id } = parsed.data;
    await db.$transaction(async tx => {
      const { p } = await tokenOwner(tx, token, true);
      if (await tx.game_visit.findUnique({ where: { participant_id_request_id: { participant_id: p.id, request_id } } })) return;
      await tx.game_visit.create({ data: { participant_id: p.id, request_id } });
      await tx.participant.update({ where: { id: p.id }, data: { visits: { increment: 1 } } });
    });
    return { status: "ok" };
  }

  @Post()
  @HttpCode(200)
  async play(@Param("token") token: string, @Req() req: ApiRequest) {
    rateLimit(`game-spin:${req.ip}`, 200);
    const parsed = PlayPublicGameBody.strict().safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_ATTEMPT", "Для попытки нужен request_id в формате UUID.");
    const { request_id } = parsed.data;
    return db.$transaction(async tx => {
      const { c, p } = await tokenOwner(tx, token, true);
      // Replay precedes status, dates and remaining-count checks, including after stop.
      if (await tx.spin.findUnique({ where: { participant_id_request_id: { participant_id: p.id, request_id } } })) {
        return gameState(tx, c, p.id, request_id);
      }
      const now = Date.now();
      if (c.status !== "released" || !c.starts_at || !c.ends_at || now < c.starts_at.getTime() || now >= c.ends_at.getTime()) {
        problem(409, "GAME_CLOSED", "Сейчас новые попытки недоступны. Сохранённая история не изменена.");
      }
      const wheel = await tx.wheel.findUnique({ where: { campaign_id: c.id }, include: { sector: { orderBy: { position: "asc" } } } });
      if (!wheel) problem(404, "GAME_NOT_FOUND", "Игра не найдена.");
      const count = await tx.spin.count({ where: { participant_id: p.id } });
      if (count >= wheel.max_attempts) problem(409, "ATTEMPTS_EXHAUSTED", "Все попытки уже использованы.");
      const sector = pickSector(wheel.sector);
      const spin = await tx.spin.create({ data: { campaign_id: c.id, participant_id: p.id, sector_id: sector.id, number: count + 1, request_id } });
      const rule = await tx.promo_rule.findFirst({ where: { campaign_id: c.id, sector_id: sector.id } });
      if (rule?.kind === "individual") {
        const codes = await tx.personal_code.findMany({ where: { campaign_id: c.id }, select: { value: true } });
        const common = await tx.promo_rule.findMany({ where: { campaign_id: c.id, kind: "common" }, select: { common_value: true } });
        const used = new Set([...codes.map(c => c.value), ...common.map(r => r.common_value!)]);
        await tx.personal_code.create({ data: { campaign_id: c.id, participant_id: p.id, rule_id: rule.id, spin_id: spin.id, value: allocateCode(rule, used) } });
      }
      return gameState(tx, c, p.id, request_id);
    }, { timeout: 15000, maxWait: 10000 });
  }
}
