import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { CreateSegmentBody, UpdateSegmentBody, GenerateAudienceBody, SaveAudienceVolumesBody, GetAudienceQueryParams } from "@workspace/api-zod";
import { presentCampaign } from "../campaign/campaign.policy";
import { type ApiRequest, rateLimit } from "../common/security";
import { problem } from "../common/problem";
import { addAudience, hashOperation, lockedCampaign, mutateSegment, saveVolumes } from "./audience.service";

function uuid(value: string) {
  if (!z.uuid().safeParse(value).success) problem(404, "NOT_FOUND", "Запись не найдена.");
  return value;
}

@Controller("v1/campaigns/:id")
export class AudienceController {
  @Get("audience")
  async list(@Param("id") rawId: string, @Query() query: unknown, @Req() req: ApiRequest) {
    const id = uuid(rawId);
    const parsed = GetAudienceQueryParams.safeParse(query);
    if (!parsed.success) problem(422, "INVALID_PAGE", "Проверьте номер страницы, размер и сегмент.");
    const { page = 1, page_size = 25, segment_id } = parsed.data;
    if (!Number.isSafeInteger(page) || page > 10000) problem(422, "INVALID_PAGE", "Недопустимый номер страницы.");
    return db.$transaction(async tx => {
      const row = await lockedCampaign(tx, id, req, false);
      const segments = await tx.segment.findMany({
        where: { campaign_id: id }, orderBy: [{ key: "asc" }, { id: "asc" }],
        include: { _count: { select: { participant: true, material: true } } },
      });
      if (segment_id && !segments.some(s => s.id === segment_id)) problem(422, "INVALID_SEGMENT", "Выберите сегмент этой кампании.");
      const where = { campaign_id: id, ...(segment_id ? { segment_id } : {}) };
      const participants = await tx.participant.findMany({
        where, orderBy: { id: "asc" }, skip: (page - 1) * page_size, take: page_size,
        select: { id: true, external_id: true, segment_id: true, origin: true },
      });
      const total = segments.reduce((n, s) => n + s._count.participant, 0);
      return {
        campaign: presentCampaign(row),
        segments: segments.map(({ _count, campaign_id: _cid, ...s }) => ({
          ...s, count: _count.participant, in_use: _count.participant > 0 || _count.material > 0,
        })),
        participants, total, filtered_total: segment_id ? segments.find(s => s.id === segment_id)!._count.participant : total,
        page, page_size,
      };
    });
  }

  @Post("segments")
  async create(@Param("id") id: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const input = segmentBody(req.body, false);
    rateLimit(`segments:${req.ip}`, 120);
    return mutateSegment(uuid(id), req, res, async tx => {
      if (await tx.segment.findFirst({ where: { campaign_id: id, key: input.key } })) {
        problem(422, "SEGMENT_KEY_EXISTS", "Такой ключ уже есть в кампании.", { field: "key" });
      }
      await tx.segment.create({ data: { campaign_id: id, ...input } });
    });
  }

  @Patch("segments/:segmentId")
  async update(@Param("id") id: string, @Param("segmentId") sid: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const input = segmentBody(req.body, true);
    uuid(sid);
    return mutateSegment(uuid(id), req, res, async tx => {
      const current = await tx.segment.findFirst({ where: { id: sid, campaign_id: id } });
      if (!current) problem(404, "NOT_FOUND", "Сегмент не найден.");
      if (current.key === "all" && input.key !== "all") problem(409, "ALL_SEGMENT", "Ключ обязательного сегмента all нельзя изменять.");
      const existing = await tx.segment.findFirst({ where: { campaign_id: id, key: input.key, NOT: { id: sid } } });
      if (existing) problem(422, "SEGMENT_KEY_EXISTS", "Такой ключ уже есть в кампании.", { field: "key" });
      await tx.segment.update({ where: { id: sid }, data: input });
    });
  }

  @Delete("segments/:segmentId")
  async remove(@Param("id") id: string, @Param("segmentId") sid: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    uuid(sid);
    return mutateSegment(uuid(id), req, res, async tx => {
      const current = await tx.segment.findFirst({
        where: { id: sid, campaign_id: id }, include: { _count: { select: { participant: true, material: true } } },
      });
      if (!current) problem(404, "NOT_FOUND", "Сегмент не найден.");
      if (current.key === "all") problem(409, "ALL_SEGMENT", "Обязательный сегмент all нельзя удалить.");
      if (current._count.participant || current._count.material) problem(409, "SEGMENT_IN_USE", "Сегмент используется участниками или материалами; удалить его нельзя.");
      await tx.segment.delete({ where: { id: sid } });
    });
  }

  @Post("audience/import")
  @HttpCode(200)
  upload() {
    problem(410, "AUDIENCE_IMPORT_DISABLED", "Загрузка клиентских данных отключена. Укажите объёмы сегментов — CampoView создаст идентификаторы для вашей CRM.");
  }

  @Post("audience/volumes")
  @HttpCode(200)
  async volumes(@Param("id") id: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    rateLimit(`audience:${req.ip}`, 60);
    const parsed = SaveAudienceVolumesBody.strict().safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_VOLUMES", "Укажите целое количество получателей для каждого сегмента. Ноль означает, что сегмент не участвует.");
    return saveVolumes(uuid(id), req, res, parsed.data);
  }

  @Post("audience/generate")
  @HttpCode(200)
  async generate(@Param("id") id: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    rateLimit(`audience:${req.ip}`, 60);
    const parsed = GenerateAudienceBody.strict().safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_GENERATION", "Укажите сегмент, целое количество от 1 до 10 000 и request_id.");
    const { request_id, ...input } = parsed.data;
    return addAudience(uuid(id), req, res, request_id, hashOperation("generated", JSON.stringify(input)), input);
  }
}

function segmentBody(body: unknown, update: boolean) {
  const parsed = (update ? UpdateSegmentBody : CreateSegmentBody).strict().safeParse(body);
  if (!parsed.success) problem(422, "INVALID_SEGMENT", "Ключ: 1–64 латинских букв, цифр, _ или -. Название: 1–200 символов, описание — до 5000.");
  if (parsed.data.name !== parsed.data.name.trim() || /[\p{Cc}\p{Cf}]/u.test(parsed.data.name)) {
    problem(422, "INVALID_SEGMENT", "Название не должно содержать внешние пробелы или управляющие символы.", { field: "name" });
  }
  return parsed.data;
}
