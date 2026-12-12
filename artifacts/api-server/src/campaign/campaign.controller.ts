import { Controller, Get, HttpCode, Param, Patch, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { db, type campaign } from "@workspace/db";
import { UpdateCampaignBody } from "@workspace/api-zod";
import { z } from "zod";
import { GUEST_COOKIE, cookieOptions, digest, freshSecret, rateLimit, requireActor, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";
import { assertAccess, assertRevision, presentCampaign } from "./campaign.policy";

function campaignId(raw: string): string {
  if (!z.uuid().safeParse(raw).success) problem(404, "NOT_FOUND", "Кампания не найдена.");
  return raw;
}
const lifetime = 24 * 3600_000;
const guestPath = (id: string) => `/api/v1/campaigns/${id}`;

@Controller("v1/campaigns")
export class CampaignController {
  @Get()
  async list(@Req() req: ApiRequest) {
    if (!req.actor) return [];
    const rows = await db.campaign.findMany({ where: { owner_id: req.actor.id }, orderBy: { updated_at: "desc" } });
    return rows.map(presentCampaign);
  }

  @Post()
  async create(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    rateLimit(`draft:${req.ip}`, 60);
    const secret = freshSecret();
    const row = await db.$transaction(async tx => {
      const created = await tx.campaign.create({
        data: req.actor ? { owner_id: req.actor.id } : {
          guest_hash: digest(secret), guest_until: new Date(Date.now() + lifetime),
        },
      });
      await tx.segment.create({ data: { campaign_id: created.id, key: "all", name: "Вся аудитория" } });
      return created;
    });
    if (!req.actor) res.cookie(GUEST_COOKIE, secret, { ...cookieOptions(guestPath(row.id)), maxAge: lifetime });
    return presentCampaign(row);
  }

  @Get(":id")
  async get(@Param("id") rawId: string, @Req() req: ApiRequest) {
    const row = await db.campaign.findUnique({ where: { id: campaignId(rawId) } });
    assertAccess(row, req.actor, req.cookies?.[GUEST_COOKIE]);
    return presentCampaign(row);
  }

  @Patch(":id")
  async update(@Param("id") rawId: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const id = campaignId(rawId);
    const parsed = UpdateCampaignBody.safeParse(req.body);
    if (!parsed.success || !req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      problem(422, "INVALID_CAMPAIGN", "Проверьте поля кампании и формат дат.");
    }
    const allowed = new Set(["title","organization_name","goal","emotion","offer","terms","step","use_email","use_sms","use_promo","use_game","starts_at","ends_at"]);
    if (Object.keys(req.body).some(key => !allowed.has(key))) {
      problem(422, "UNKNOWN_FIELD", "Запрос содержит недопустимые поля.");
    }
    const row = await db.$transaction(async tx => {
      const [current] = await tx.$queryRaw<campaign[]>`SELECT * FROM campaign WHERE id = ${id}::uuid FOR UPDATE`;
      assertAccess(current, req.actor, req.cookies?.[GUEST_COOKIE]);
      assertRevision(req.get("if-match"), current.revision);
      if (current.status !== "draft") problem(409, "READ_ONLY", "Выпущенную кампанию нельзя изменять.");
      const input = parsed.data;
      const starts_at = input.starts_at === undefined ? current.starts_at : input.starts_at ? new Date(input.starts_at) : null;
      const ends_at = input.ends_at === undefined ? current.ends_at : input.ends_at ? new Date(input.ends_at) : null;
      if ((starts_at && Number.isNaN(starts_at.getTime())) || (ends_at && Number.isNaN(ends_at.getTime()))) {
        problem(422, "INVALID_DATE", "Укажите корректные даты.", { field: "starts_at" });
      }
      if (starts_at && ends_at && ends_at <= starts_at) {
        problem(422, "INVALID_DATES", "Окончание должно быть позже начала.", { field: "ends_at" });
      }
      return tx.campaign.update({
        where: { id },
        data: { ...input, starts_at, ends_at, revision: { increment: 1 }, updated_at: new Date(),
          ...(current.owner_id ? {} : { guest_until: new Date(Date.now() + lifetime) }) },
      });
    });
    if (!row.owner_id) {
      res.cookie(GUEST_COOKIE, req.cookies[GUEST_COOKIE], { ...cookieOptions(guestPath(id)), maxAge: lifetime });
    }
    return presentCampaign(row);
  }

  @Post(":id/claim")
  @HttpCode(200)
  async claim(@Param("id") rawId: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const actor = requireActor(req);
    const id = campaignId(rawId);
    const row = await db.$transaction(async tx => {
      const [current] = await tx.$queryRaw<campaign[]>`SELECT * FROM campaign WHERE id = ${id}::uuid FOR UPDATE`;
      if (current?.owner_id === actor.id) return current;
      assertAccess(current, actor, req.cookies?.[GUEST_COOKIE]);
      return tx.campaign.update({
        where: { id },
        data: { owner_id: actor.id, guest_hash: null, guest_until: null, updated_at: new Date(), revision: { increment: 1 } },
      });
    });
    res.clearCookie(GUEST_COOKIE, cookieOptions(guestPath(id)));
    return presentCampaign(row);
  }
}
