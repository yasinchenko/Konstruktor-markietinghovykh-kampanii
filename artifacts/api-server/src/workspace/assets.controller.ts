import { Controller, Delete, Get, Param, Post, Req, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Response } from "express";
import sharp from "sharp";
import { db } from "@workspace/db";
import { problem } from "../common/problem";
import { rateLimit, type ApiRequest } from "../common/security";
import { lockedCampaign, refreshGuest, touch, writable } from "../audience/audience.service";
import { presentCampaign } from "../campaign/campaign.policy";
import { emptyMaterial } from "../content/material";
import { validId } from "./workspace.controller";

export const MAX_IMAGE_BYTES = 5_000_000;
export async function validateImage(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) problem(413, "IMAGE_TOO_LARGE", "Изображение должно быть не больше 5 000 000 байт.");
  try {
    // Decode, restrict pixel memory, reject animation/SVG, re-encode to strip
    // metadata and appended payloads. Extension and submitted MIME are not trusted.
    const input = sharp(bytes, { limitInputPixels: 25_000_000, failOn: "warning", animated: true });
    const meta = await input.metadata();
    if (!meta.format || !["png", "jpeg", "webp"].includes(meta.format) || (meta.pages ?? 1) !== 1) {
      problem(422, "INVALID_IMAGE", "Допустимы статичные PNG, JPEG или WebP, не SVG и не анимация.");
    }
    const data = await input.toFormat(meta.format as "png" | "jpeg" | "webp").toBuffer();
    if (data.length > MAX_IMAGE_BYTES) problem(413, "IMAGE_TOO_LARGE", "После безопасной обработки изображение больше 5 000 000 байт. Уменьшите размер.");
    return { data, mime: `image/${meta.format}` };
  } catch (e) {
    if (e && typeof e === "object" && "getStatus" in e) throw e;
    problem(422, "INVALID_IMAGE", "Файл повреждён, слишком велик по числу пикселей либо не является допустимым изображением.");
  }
}

@Controller("v1/campaigns/:id/assets")
export class AssetsController {
  @Post()
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 1, fieldSize: 100 } }))
  async upload(@Param("id") raw: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response,
    @UploadedFile() file?: { buffer: Buffer; originalname: string }) {
    const id = validId(raw), segmentId = validId(String(req.body?.segment_id ?? ""));
    rateLimit(`asset-upload:${req.ip}`, 50);
    // Check access before spending CPU decoding untrusted bytes.
    await db.$transaction(async tx => writable(await lockedCampaign(tx, id, req, false), req));
    if (!file) problem(422, "FILE_REQUIRED", "Выберите изображение.");
    const image = await validateImage(file.buffer);
    const row = await db.$transaction(async tx => {
      const c = await lockedCampaign(tx, id, req);
      writable(c, req);
      if (!c.use_email) problem(422, "EMAIL_DISABLED", "Включите Email.");
      if (!await tx.segment.findFirst({ where: { campaign_id: id, id: segmentId } })) problem(404, "SEGMENT_NOT_FOUND", "Сегмент не найден.");
      if (await tx.asset.count({ where: { campaign_id: id } }) >= 20) problem(422, "ASSET_LIMIT", "До 20 изображений на кампанию. Удалите неиспользуемое.");
      const old = await tx.material.findUnique({ where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id: segmentId, channel: "email" } } });
      const asset = await tx.asset.create({ data: { campaign_id: id,
        filename: file.originalname.replace(/[\p{Cc}\p{Cf}/\\]/gu, "_").slice(0, 160) || "image", ...image } });
      await tx.material.upsert({ where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id: segmentId, channel: "email" } },
        create: { campaign_id: id, segment_id: segmentId, channel: "email", ...emptyMaterial, asset_id: asset.id }, update: { asset_id: asset.id } });
      if (old?.asset_id && !await tx.material.count({ where: { asset_id: old.asset_id } })) {
        await tx.asset.delete({ where: { id: old.asset_id } });
      }
      return touch(tx, c);
    });
    refreshGuest(req, res, row);
    return presentCampaign(row);
  }

  @Get(":assetId")
  async read(@Param("id") raw: string, @Param("assetId") assetId: string, @Req() req: ApiRequest, @Res() res: Response) {
    const id = validId(raw);
    validId(assetId);
    const asset = await db.$transaction(async tx => {
      await lockedCampaign(tx, id, req, false);
      return tx.asset.findFirst({ where: { id: assetId, campaign_id: id } });
    });
    if (!asset) problem(404, "ASSET_NOT_FOUND", "Изображение не найдено.");
    res.setHeader("Content-Type", asset.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.send(Buffer.from(asset.data));
  }

  @Delete(":assetId")
  async remove(@Param("id") raw: string, @Param("assetId") assetId: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const id = validId(raw);
    validId(assetId);
    const row = await db.$transaction(async tx => {
      const c = await lockedCampaign(tx, id, req);
      writable(c, req);
      if (!await tx.asset.findFirst({ where: { id: assetId, campaign_id: id } })) problem(404, "ASSET_NOT_FOUND", "Изображение не найдено.");
      await tx.material.updateMany({ where: { campaign_id: id, asset_id: assetId }, data: { asset_id: null } });
      await tx.asset.delete({ where: { id: assetId } });
      return touch(tx, c);
    });
    refreshGuest(req, res, row);
    return presentCampaign(row);
  }
}
