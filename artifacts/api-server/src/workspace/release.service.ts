import { randomBytes } from "node:crypto";
import { HttpException } from "@nestjs/common";
import type { campaign } from "@workspace/db";
import { problem } from "../common/problem";
import { validateMaterial, type MaterialFields } from "../content/material";
import { isFresh, mechanicsFindings, readMechanics, requireNoErrors, type Finding, type Plan, type Tx } from "./plan-policy";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 symbols: unbiased byte & 31.
export function allocateCode(
  rule: { prefix: string; suffix_len: number }, used: Set<string>,
  entropy: (size: number) => Uint8Array = randomBytes,
) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const code = rule.prefix + Array.from(entropy(rule.suffix_len), n => alphabet[n & 31]).join("");
    if (!used.has(code)) { used.add(code); return code; }
  }
  problem(409, "CODE_COLLISION", "Не удалось создать уникальный код. Операция целиком отменена; повторите тот же запрос.");
}

export function materialFields(m: {
  subject: string | null; preheader: string | null; headline: string | null; body: string;
  cta_label: string | null; cta_url: string | null; accent: string;
}): MaterialFields {
  return { subject: m.subject ?? "", preheader: m.preheader ?? "", headline: m.headline ?? "",
    body: m.body, cta_label: m.cta_label ?? "", cta_url: m.cta_url ?? "", accent: m.accent };
}

export async function releaseFindings(tx: Tx, c: campaign, now = Date.now()): Promise<Finding[]> {
  const out: Finding[] = [];
  const error = (field: string, message: string) => out.push({ severity: "error", field, message });
  if (!c.title.trim() || !c.goal.trim()) error("brief", "Шаг 1: заполните название и цель кампании.");
  if (!c.starts_at || !c.ends_at || c.ends_at <= c.starts_at || c.ends_at.getTime() <= now) {
    error("dates", "Шаг 1: задайте начало и окончание; окончание должно быть позже начала и текущего времени.");
  }
  if (!c.use_email && !c.use_sms && !c.use_game && !c.use_promo) error("modules", "Шаг 2: выберите хотя бы один модуль.");
  const mechanics = await readMechanics(tx, c.id);
  out.push(...mechanicsFindings(mechanics));
  if (c.use_game !== (mechanics.wheel !== null)) error("wheel", "Шаг 5: включённой игре нужна настройка колеса; выключенной — не нужна.");
  const hasRule = !!mechanics.direct || !!mechanics.wheel?.sectors.some(s => s.rule);
  if (c.use_promo !== hasRule) error("promo", "Шаг 5: настройте выбранные промокоды либо отключите модуль и удалите правила.");
  const count = await tx.participant.count({ where: { campaign_id: c.id } });
  if (count > 10000) error("audience", "Шаг 3: максимум 10 000 участников.");
  if (!count && (c.use_game || mechanics.direct?.kind === "individual")) {
    error("audience", "Шаг 3: для игровых ссылок и индивидуальных кодов укажите ненулевой объём хотя бы одного сегмента.");
  }
  const segments = await tx.segment.findMany({ where: { campaign_id: c.id }, include: { _count: { select: { participant: true } } } });
  for (const s of segments) {
    if (s.planned_count === null) error("audience", `Шаг 3: укажите объём сегмента «${s.name}» (0 — не использовать) и сохраните объёмы.`);
    else if (s.planned_count !== s._count.participant) error("audience", `Шаг 3: обновите ID сегмента «${s.name}» в соответствии с его объёмом.`);
  }
  const all = segments.find(s => s.key === "all");
  const materials = await tx.material.findMany({ where: { campaign_id: c.id } });
  const targets = segments.filter(s => s._count.participant > 0);
  if (!targets.length && all) targets.push(all);
  for (const channel of ["email", "sms"] as const) {
    if (!(channel === "email" ? c.use_email : c.use_sms)) continue;
    for (const segment of targets) {
      const m = materials.find(m => m.segment_id === segment.id && m.channel === channel) ??
        materials.find(m => m.segment_id === all?.id && m.channel === channel);
      if (!m || !m.body.trim() || (channel === "email" && !m.subject?.trim())) {
        error(`materials.${segment.id}.${channel}`, `Шаг 4: для «${segment.name}» нужен ${channel === "email" ? "Email с темой и текстом" : "текст SMS"} либо общий материал.`);
        continue;
      }
      try { validateMaterial(materialFields(m), channel, c); }
      catch (e) {
        const body = e instanceof HttpException ? e.getResponse() as { message?: string } : {};
        error(`materials.${segment.id}.${channel}`, body.message ?? "Проверьте материал.");
      }
      if (Object.values(materialFields(m)).some(v => v.includes("{{promo_code}}")) && !mechanics.direct) {
        error(`materials.${segment.id}.${channel}`, "Переменная {{promo_code}} использует прямое правило, не призовой код. Настройте прямое правило на шаге 5.");
      }
    }
  }
  if (c.selected_proposal_id) {
    const p = await tx.campaign_proposal.findUnique({ where: { id: c.selected_proposal_id } });
    if (!p || p.status !== "approved" || !p.reviewed || !isFresh(p, c)) {
      error("proposal", "Согласуйте актуальный вариант кампании перед запуском.");
    } else {
      const plan = p.plan as Plan;
      if (plan.cascade.some(s => !(s.channel === "email" ? c.use_email : c.use_sms))) {
        error("cascade", "В выбранном каскаде есть выключенный канал. Согласуйте и примените подходящую редакцию.");
      }
    }
  }
  return out;
}

/** The caller owns the campaign's FOR UPDATE lock for the whole release. */
export async function releaseCampaign(tx: Tx, c: campaign, origin: string) {
  requireNoErrors(await releaseFindings(tx, c));
  const mechanics = await readMechanics(tx, c.id);
  if (c.use_game) {
    await tx.$executeRaw`UPDATE participant SET game_token = gen_random_uuid()
      WHERE campaign_id = ${c.id}::uuid AND game_token IS NULL`;
  }
  const direct = await tx.promo_rule.findFirst({ where: { campaign_id: c.id, sector_id: null } });
  if (direct?.kind === "individual") {
    const participants = await tx.participant.findMany({ where: { campaign_id: c.id }, select: { id: true }, orderBy: { id: "asc" } });
    const common = await tx.promo_rule.findMany({ where: { campaign_id: c.id, kind: "common" }, select: { common_value: true } });
    const used = new Set(common.map(r => r.common_value!));
    const data = participants.map(p => ({ campaign_id: c.id, participant_id: p.id, rule_id: direct.id,
      value: allocateCode(direct, used) }));
    for (let i = 0; i < data.length; i += 1000) await tx.personal_code.createMany({ data: data.slice(i, i + 1000) });
  }
  const proposal = c.selected_proposal_id ? await tx.campaign_proposal.findUnique({ where: { id: c.selected_proposal_id } }) : null;
  const p = proposal?.plan as Plan | undefined;
  const segments = await tx.segment.findMany({ where: { campaign_id: c.id }, select: { id: true, key: true, name: true, criteria: true, planned_count: true } });
  const materials = await tx.material.findMany({ where: { campaign_id: c.id } });
  const edition = {
    origin, proposal_id: proposal?.id ?? null,
    organization_name: c.organization_name,
    concept: p?.concept ?? c.title, appeal: p?.appeal ?? "", rationale: p?.rationale ?? c.goal,
    offer: p?.offer ?? c.offer, terms: p?.terms ?? c.terms, assumptions: p?.assumptions ?? [], questions: p?.questions ?? [],
    // A description for external CRM, never an executable sending workflow.
    cascade: p?.cascade ?? (["email", "sms"] as const).filter(ch => ch === "email" ? c.use_email : c.use_sms)
      .map((channel, i) => ({ id: `step-${i + 1}`, channel, delay_hours: 0,
        condition: "Запуск вручную во внешней системе", external_event: "" })),
    mechanics, segments, materials: materials.map(m => ({ id: m.id, segment_id: m.segment_id, channel: m.channel,
      fields: materialFields(m), asset_id: m.asset_id })),
  };
  await tx.campaign.update({ where: { id: c.id }, data: { status: "released", released_at: new Date(), release_edition: edition } });
}
