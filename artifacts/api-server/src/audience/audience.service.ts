import { randomUUID, createHash } from "node:crypto";
import { db, Prisma, type campaign } from "@workspace/db";
import { assertAccess, assertRevision, presentCampaign } from "../campaign/campaign.policy";
import { cookieOptions, GUEST_COOKIE, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";
import type { Response } from "express";
import { csvError, MAX_PARTICIPANTS, type CsvParticipant } from "./csv";

type Tx = Prisma.TransactionClient;
export const hashOperation = (kind: string, input: Uint8Array | string) =>
  createHash("sha256").update(kind).update("\0").update(input).digest("hex");

export async function lockedCampaign(tx: Tx, id: string, req: ApiRequest, write = true) {
  const rows = write
    ? await tx.$queryRaw<campaign[]>`SELECT * FROM campaign WHERE id = ${id}::uuid FOR UPDATE`
    : await tx.$queryRaw<campaign[]>`SELECT * FROM campaign WHERE id = ${id}::uuid FOR SHARE`;
  const current = rows[0];
  assertAccess(current, req.actor, req.cookies?.[GUEST_COOKIE]);
  return current;
}

export function writable(current: campaign, req: ApiRequest) {
  assertRevision(req.get("if-match"), current.revision);
  if (current.status !== "draft") problem(409, "READ_ONLY", "Выпущенную или остановленную кампанию нельзя изменять.");
}

export async function touch(tx: Tx, current: campaign) {
  return tx.campaign.update({
    where: { id: current.id },
    data: { revision: { increment: 1 }, updated_at: new Date(),
      ...(current.owner_id ? {} : { guest_until: new Date(Date.now() + 24 * 3600_000) }) },
  });
}

export function refreshGuest(req: ApiRequest, res: Response, row: campaign) {
  if (!row.owner_id) res.cookie(GUEST_COOKIE, req.cookies[GUEST_COOKIE], {
    ...cookieOptions(`/api/v1/campaigns/${row.id}`),
    // On replay do not extend cookie beyond the persisted server deadline.
    maxAge: Math.max(0, (row.guest_until?.getTime() ?? 0) - Date.now()),
  });
}

export async function mutateSegment(id: string, req: ApiRequest, res: Response, action: (tx: Tx) => Promise<void>) {
  const row = await db.$transaction(async tx => {
    const current = await lockedCampaign(tx, id, req);
    writable(current, req);
    await action(tx);
    return touch(tx, current);
  });
  refreshGuest(req, res, row);
  return presentCampaign(row);
}

export async function addAudience(
  id: string, req: ApiRequest, res: Response, requestId: string, fingerprint: string,
  source: { rows: CsvParticipant[] } | { segment_id: string; count: number },
) {
  const result = await db.$transaction(async tx => {
    const current = await lockedCampaign(tx, id, req);
    // Require syntactically valid If-Match even for a receipt replay.
    if (!/^(?:"[1-9]\d*"|[1-9]\d*)$/.test(req.get("if-match") ?? "")) {
      problem(422, "REVISION_REQUIRED", "Для сохранения нужна текущая версия проекта.");
    }
    const previous = await tx.audience_operation.findUnique({
      where: { campaign_id_request_id: { campaign_id: id, request_id: requestId } },
    });
    if (previous) {
      if (previous.fingerprint !== fingerprint) problem(409, "IDEMPOTENCY_CONFLICT", "Этот request_id уже использован для других данных.");
      // Access is checked before reading receipts; replay does not renew guest TTL.
      return { row: current, receipt: previous.result };
    }
    writable(current, req);
    const total = await tx.participant.count({ where: { campaign_id: id } });
    const added = "rows" in source ? source.rows.length : source.count;
    if (total + added > MAX_PARTICIPANTS) {
      const extra = "rows" in source ? { line: source.rows[Math.max(0, MAX_PARTICIPANTS - total)].line, field: "file" } : { field: "count" };
      problem(422, "AUDIENCE_LIMIT", `Лимит кампании — 10 000 участников. Сейчас ${total}, свободно ${MAX_PARTICIPANTS - total}.`, extra);
    }
    let data: { campaign_id: string; external_id: string; segment_id: string; origin: string }[];
    if ("rows" in source) {
      const segments = await tx.segment.findMany({ where: { campaign_id: id }, select: { id: true, key: true } });
      const byKey = new Map(segments.map(s => [s.key, s.id]));
      const ids = source.rows.map(r => r.external_id);
      const existing = await tx.participant.findMany({
        where: { campaign_id: id, external_id: { in: ids } }, select: { external_id: true },
      });
      const existingIds = new Set(existing.map(p => p.external_id));
      data = source.rows.map(r => {
        const segmentId = byKey.get(r.segment_key);
        if (!segmentId) csvError(r.line, "указанный сегмент не принадлежит этой кампании или не существует.");
        if (existingIds.has(r.external_id)) csvError(r.line, "ID уже есть в кампании; импорт не выполнен.");
        return { campaign_id: id, external_id: r.external_id, segment_id: segmentId, origin: "csv" };
      });
    } else {
      const segment = await tx.segment.findFirst({ where: { id: source.segment_id, campaign_id: id } });
      if (!segment) problem(422, "INVALID_SEGMENT", "Выберите сегмент этой кампании.", { field: "segment_id" });
      data = Array.from({ length: source.count }, () => ({
        campaign_id: id, external_id: randomUUID(), segment_id: source.segment_id, origin: "generated",
      }));
    }
    // No skipDuplicates: one failure rolls back participants, version and receipt.
    await tx.participant.createMany({ data });
    // Compatibility generation also records an explicit volume.
    const changedSegments = [...new Set(data.map(p => p.segment_id))];
    for (const segmentId of changedSegments) {
      await tx.segment.update({ where: { id: segmentId }, data: {
        planned_count: await tx.participant.count({ where: { campaign_id: id, segment_id: segmentId } }),
      } });
    }
    const row = await touch(tx, current);
    const receipt = { request_id: requestId, added, total: total + added, revision: row.revision };
    await tx.audience_operation.create({ data: { campaign_id: id, request_id: requestId, fingerprint, result: receipt } });
    return { row, receipt };
  }, { timeout: 30_000, maxWait: 10_000 });
  refreshGuest(req, res, result.row);
  return result.receipt;
}

/** Set desired sizes atomically, retaining every existing exported identifier. */
export async function saveVolumes(
  id: string, req: ApiRequest, res: Response,
  input: { request_id: string; segments: { segment_id: string; count: number }[] },
) {
  const fingerprint = hashOperation("volumes", JSON.stringify([...input.segments].sort((a, b) => a.segment_id.localeCompare(b.segment_id))));
  const result = await db.$transaction(async tx => {
    const current = await lockedCampaign(tx, id, req);
    if (!/^(?:"[1-9]\d*"|[1-9]\d*)$/.test(req.get("if-match") ?? "")) problem(422, "REVISION_REQUIRED", "Нужна текущая версия проекта.");
    const previous = await tx.audience_operation.findUnique({ where: {
      campaign_id_request_id: { campaign_id: id, request_id: input.request_id },
    } });
    if (previous) {
      if (previous.fingerprint !== fingerprint) problem(409, "IDEMPOTENCY_CONFLICT", "Этот запрос уже использован для других объёмов.");
      return { row: current, receipt: previous.result };
    }
    writable(current, req);
    const segments = await tx.segment.findMany({ where: { campaign_id: id }, include: { _count: { select: { participant: true } } } });
    const desired = new Map(input.segments.map(s => [s.segment_id, s.count]));
    if (desired.size !== input.segments.length || desired.size !== segments.length || segments.some(s => !desired.has(s.id))) {
      problem(422, "SEGMENT_VOLUMES_REQUIRED", "Укажите объём каждого сегмента кампании ровно один раз.", { field: "segments" });
    }
    const total = input.segments.reduce((sum, s) => sum + s.count, 0);
    if (total > MAX_PARTICIPANTS) problem(422, "AUDIENCE_LIMIT", "Суммарный объём кампании — не больше 10 000 получателей.");
    let added = 0;
    for (const s of segments) {
      const target = desired.get(s.id)!;
      const existing = s._count.participant;
      if (target < existing) problem(422, "AUDIENCE_WOULD_DELETE",
        `В сегменте «${s.name}» уже создано ${existing} ID. Укажите не меньше ${existing}: удаление ранее выданных ID небезопасно для связей с CRM.`,
        { field: s.id });
      const delta = target - existing;
      for (let offset = 0; offset < delta; offset += 1000) {
        await tx.participant.createMany({ data: Array.from({ length: Math.min(1000, delta - offset) }, () => ({
          campaign_id: id, segment_id: s.id, external_id: randomUUID(), origin: "generated",
        })) });
      }
      added += delta;
      await tx.segment.update({ where: { id: s.id }, data: { planned_count: target } });
    }
    const row = await touch(tx, current);
    const receipt = { request_id: input.request_id, added, total, revision: row.revision };
    await tx.audience_operation.create({ data: { campaign_id: id, request_id: input.request_id, fingerprint, result: receipt } });
    return { row, receipt };
  }, { timeout: 30_000, maxWait: 10_000 });
  refreshGuest(req, res, result.row);
  return result.receipt;
}
