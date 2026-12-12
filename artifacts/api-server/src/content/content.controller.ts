import { Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { db, type material } from "@workspace/db";
import { SaveMaterialBody, PreviewMaterialBody } from "@workspace/api-zod";
import { z } from "zod";
import { problem } from "../common/problem";
import { rateLimit, type ApiRequest } from "../common/security";
import { presentCampaign } from "../campaign/campaign.policy";
import { lockedCampaign, refreshGuest, touch, writable } from "../audience/audience.service";
import { assertChannel, buildPreview, emptyMaterial, validateMaterial, type MaterialFields } from "./material";
import { imageUri } from "../workspace/results.service";

function uuid(id: string) {
  if (!z.uuid().safeParse(id).success) problem(404, "NOT_FOUND", "Кампания или сегмент не найдены.");
  return id;
}
function fields(row: material): MaterialFields {
  return { subject: row.subject ?? "", preheader: row.preheader ?? "", headline: row.headline ?? "",
    body: row.body, cta_label: row.cta_label ?? "", cta_url: row.cta_url ?? "", accent: row.accent };
}
function parseInput(body: unknown) {
  const parsed = SaveMaterialBody.strict().safeParse(body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    problem(422, "INVALID_MATERIAL", "Проверьте длину полей, цвет #RRGGBB и допустимые поля материала.", { field: typeof field === "string" ? field : undefined });
  }
  return parsed.data;
}

@Controller("v1/campaigns/:id")
export class ContentController {
  @Get("materials")
  async get(@Param("id") raw: string, @Req() req: ApiRequest) {
    const id = uuid(raw);
    return db.$transaction(async tx => {
      const current = await lockedCampaign(tx, id, req, false);
      const segments = await tx.segment.findMany({ where: { campaign_id: id }, select: { id: true, key: true, name: true }, orderBy: { key: "asc" } });
      const materials = await tx.material.findMany({ where: { campaign_id: id }, orderBy: { id: "asc" } });
      return { campaign: presentCampaign(current), segments, materials: materials.map(m => ({
        id: m.id, segment_id: m.segment_id, channel: m.channel, fields: fields(m),
      })) };
    });
  }

  @Put("materials/:segmentId/:channel")
  async save(@Param("id") raw: string, @Param("segmentId") rawSegment: string, @Param("channel") channel: string,
    @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const id = uuid(raw), segment_id = uuid(rawSegment);
    assertChannel(channel);
    rateLimit(`material:${req.ip}`, 300);
    const input = parseInput(req.body);
    const row = await db.$transaction(async tx => {
      const current = await lockedCampaign(tx, id, req);
      writable(current, req);
      if (!await tx.segment.findFirst({ where: { campaign_id: id, id: segment_id } })) problem(404, "SEGMENT_NOT_FOUND", "Сегмент не найден.");
      validateMaterial(input, channel, current);
      await tx.material.upsert({
        where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id, channel } },
        create: { campaign_id: id, segment_id, channel, ...input },
        // Never replace the material ID, image or unrelated segment/channel.
        update: input,
      });
      return touch(tx, current);
    });
    refreshGuest(req, res, row);
    return presentCampaign(row);
  }

  @Delete("materials/:segmentId/:channel")
  async remove(@Param("id") raw: string, @Param("segmentId") rawSegment: string, @Param("channel") channel: string,
    @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const id = uuid(raw), segment_id = uuid(rawSegment);
    assertChannel(channel);
    rateLimit(`material:${req.ip}`, 300);
    const row = await db.$transaction(async tx => {
      const current = await lockedCampaign(tx, id, req);
      writable(current, req);
      if (!await tx.segment.findFirst({ where: { campaign_id: id, id: segment_id } })) problem(404, "SEGMENT_NOT_FOUND", "Сегмент не найден.");
      await tx.material.deleteMany({ where: { campaign_id: id, segment_id, channel } });
      return touch(tx, current);
    });
    refreshGuest(req, res, row);
    return presentCampaign(row);
  }

  @Post("preview")
  @HttpCode(200)
  async preview(@Param("id") raw: string, @Req() req: ApiRequest) {
    const id = uuid(raw);
    rateLimit(`preview:${req.ip}`, 300);
    const parsed = PreviewMaterialBody.strict().safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_PREVIEW", "Выберите канал и сегмент; передавайте только поля материала.");
    const { channel, segment_id } = parsed.data;
    return db.$transaction(async tx => {
      const current = await lockedCampaign(tx, id, req, false);
      const segment = await tx.segment.findFirst({ where: { campaign_id: id, id: segment_id } });
      if (!segment) problem(404, "SEGMENT_NOT_FOUND", "Сегмент не найден.");
      let source = segment_id;
      // Validate the original nested object too: generated nested schemas strip
      // unknown properties, but arbitrary HTML, asset IDs and expressions are not inputs.
      let input = parsed.data.material ? parseInput(req.body.material) : null;
      if (!input) {
        const own = await tx.material.findUnique({ where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id, channel } } });
        const fallback = own ?? await tx.material.findFirst({ where: { campaign_id: id, channel, segment: { key: "all" } } });
        if (!fallback) problem(422, "MATERIAL_MISSING", "Нет своего или общего материала для этого канала. Заполните текст.", { field: "body" });
        source = fallback.segment_id;
        input = { ...emptyMaterial, ...fields(fallback) };
      }
      validateMaterial(input, channel, current);
      const stored = channel === "email" ? await tx.material.findUnique({
        where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id: source, channel } },
      }) : null;
      const asset = stored?.asset_id ? await tx.asset.findFirst({ where: { id: stored.asset_id, campaign_id: id } }) : null;
      return buildPreview(input, channel, source, asset ? imageUri(asset) : undefined);
    });
  }
}
