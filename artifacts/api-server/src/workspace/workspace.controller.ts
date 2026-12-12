import { Controller, Get, HttpCode, Param, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { db, Prisma, type campaign } from "@workspace/db";
import { ActCampaignWorkspaceBody } from "@workspace/api-zod";
import { assertRevision, presentCampaign } from "../campaign/campaign.policy";
import { lockedCampaign, refreshGuest, touch, writable } from "../audience/audience.service";
import { digest, freshSecret, rateLimit, requireActor, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";
import { briefBasis, canonical, flagsFor, isFresh, assertFresh, planFindings, requireNoErrors, strictInput,
  readMechanics, writeMechanics, type Finding, type Plan, type Tx } from "./plan-policy";
import { proposalFor, reservePlanJob, runPlanJob } from "./plan-jobs";
import { stageCampaignVariant } from "./campaign-draft.service";
import { publicAssistantMessage } from "../assistant/public-message";
import { materialFields, releaseCampaign, releaseFindings } from "./release.service";
import { exportFile, readableCampaign, resultPage } from "./results.service";

export function validId(id: string) {
  if (!z.uuid().safeParse(id).success) problem(404, "NOT_FOUND", "Кампания не найдена.");
  return id;
}

async function snapshot(tx: Tx, c: campaign) {
  const proposals = await tx.campaign_proposal.findMany({ where: { campaign_id: c.id }, orderBy: { created_at: "desc" } });
  const events = await tx.proposal_event.findMany({ where: { campaign_id: c.id }, orderBy: { created_at: "asc" } });
  const jobs = await tx.campaign_job.findMany({ where: { campaign_id: c.id }, include: { ai_call: true }, orderBy: { created_at: "desc" }, take: 30 });
  const assets = await tx.asset.findMany({ where: { campaign_id: c.id }, select: { id: true, filename: true, mime: true, material: { select: { segment_id: true } } } });
  const keys = await tx.api_key.findMany({ where: { campaign_id: c.id }, select: { id: true, label: true, created_at: true, revoked_at: true }, orderBy: { created_at: "desc" } });
  const visits = await tx.participant.aggregate({ where: { campaign_id: c.id }, _sum: { visits: true } });
  return {
    campaign: presentCampaign(c), selected_proposal_id: c.selected_proposal_id,
    proposals: proposals.map(p => ({
      id: p.id, parent_id: p.parent_id, basis_revision: p.basis_revision, applied_revision: p.applied_revision,
      status: p.status, plan: p.plan, findings: p.findings, reviewed: p.reviewed, stale: !isFresh(p, c), created_at: p.created_at.toISOString(),
      events: events.filter(e => e.proposal_id === p.id).map(e => ({ action: e.action, acknowledged: e.acknowledged, created_at: e.created_at.toISOString() })),
    })),
    jobs: jobs.map(j => ({ id: j.id, action: j.action, status: j.status, message: publicAssistantMessage(j.message), reserved_calls: j.reserved_calls,
      calls: j.ai_call.filter(c => c.status !== "reserved").length, input_tokens: j.ai_call.reduce((n, c) => n + c.input_tokens, 0),
      output_tokens: j.ai_call.reduce((n, c) => n + c.output_tokens, 0), created_at: j.created_at.toISOString() })),
    mechanics: await readMechanics(tx, c.id),
    assets: assets.map(a => ({ id: a.id, filename: a.filename, mime: a.mime, segment_id: a.material[0]?.segment_id ?? null })),
    keys: keys.map(k => ({ ...k, created_at: k.created_at.toISOString(), revoked_at: k.revoked_at?.toISOString() ?? null })),
    validation: c.status === "draft" ? await releaseFindings(tx, c) : [],
    stats: { participants: await tx.participant.count({ where: { campaign_id: c.id } }), visits: visits._sum.visits ?? 0,
      attempts: await tx.spin.count({ where: { campaign_id: c.id } }),
      prizes: await tx.spin.count({ where: { campaign_id: c.id, sector: { prize: { not: null } } } }),
      personal_codes: await tx.personal_code.count({ where: { campaign_id: c.id } }) },
  };
}

export async function workspaceSnapshot(id: string, req: ApiRequest) {
  return db.$transaction(async tx => {
    const c = await lockedCampaign(tx, id, req, false);
    // Jobs are never automatically resumed after process interruption.
    await tx.campaign_job.updateMany({ where: { campaign_id: id, status: "pending", created_at: { lt: new Date(Date.now() - 180000) } },
      data: { status: "failed", message: "Подготовка была прервана. Сохранённые данные на месте." } });
    return snapshot(tx, c);
  }, { timeout: 15000 });
}

async function duplicate(tx: Tx, c: campaign, ownerId: string) {
  const copy = await tx.campaign.create({ data: { owner_id: ownerId, title: `${c.title || "Кампания"} — копия`.slice(0, 200),
    organization_name: c.organization_name, goal: c.goal, emotion: c.emotion, offer: c.offer, terms: c.terms, starts_at: c.starts_at, ends_at: c.ends_at,
    use_email: c.use_email, use_sms: c.use_sms, use_promo: c.use_promo, use_game: c.use_game, step: 1 } });
  const segments = await tx.segment.findMany({ where: { campaign_id: c.id } });
  const segmentIds = new Map<string, string>();
  for (const s of segments) {
    const fresh = await tx.segment.create({ data: { campaign_id: copy.id, key: s.key, name: s.name, criteria: s.criteria } });
    segmentIds.set(s.id, fresh.id);
  }
  const images = await tx.asset.findMany({ where: { campaign_id: c.id } });
  const assetIds = new Map<string, string>();
  for (const a of images) {
    const fresh = await tx.asset.create({ data: { campaign_id: copy.id, filename: a.filename, mime: a.mime, data: a.data } });
    assetIds.set(a.id, fresh.id);
  }
  for (const m of await tx.material.findMany({ where: { campaign_id: c.id } })) {
    await tx.material.create({ data: { campaign_id: copy.id, segment_id: segmentIds.get(m.segment_id)!, channel: m.channel,
      ...materialFields(m), asset_id: m.asset_id ? assetIds.get(m.asset_id)! : null } });
  }
  await writeMechanics(tx, copy.id, await readMechanics(tx, c.id));
  if (c.selected_proposal_id) {
    const p = await tx.campaign_proposal.findUnique({ where: { id: c.selected_proposal_id } });
    if (p && p.status === "approved" && isFresh(p, c)) {
      const fresh = await tx.campaign_proposal.create({ data: { campaign_id: copy.id, basis_revision: 1,
        brief_snapshot: briefBasis(copy), applied_snapshot: briefBasis(copy), applied_revision: 1,
        status: "approved", reviewed: p.reviewed, plan: p.plan as Prisma.InputJsonValue, findings: p.findings as Prisma.InputJsonValue } });
      return tx.campaign.update({ where: { id: copy.id }, data: { selected_proposal_id: fresh.id } });
    }
  }
  return copy;
}

@Controller("v1/campaigns/:id")
export class WorkspaceController {
  @Get("workspace")
  async get(@Param("id") raw: string, @Req() req: ApiRequest) {
    rateLimit(`workspace-read:${req.ip}`, 1500);
    return workspaceSnapshot(validId(raw), req);
  }

  @Post("workspace")
  @HttpCode(200)
  async act(@Param("id") raw: string, @Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    const id = validId(raw);
    rateLimit(`workspace-write:${req.ip}`, 300);
    const input = strictInput(ActCampaignWorkspaceBody.strict(), req.body);
    if (!/^(?:"[1-9]\d*"|[1-9]\d*)$/.test(req.get("if-match") ?? "")) problem(422, "REVISION_REQUIRED", "Укажите текущую revision.");
    if (["prepare", "generate", "refine", "alternatives", "review"].includes(input.action)) {
      const reservation = await reservePlanJob(id, req, input);
      // All errors are settled by the job; no unhandled promise or automatic retry.
      if (!reservation.replay) void runPlanJob(reservation).catch(async () => {
        await db.campaign_job.updateMany({ where: { id: reservation.jobId, status: "pending" },
          data: { status: "failed", message: "ИИ-цикл прерван; повтор запускается только явно." } }).catch(() => undefined);
      });
      if (reservation.current) refreshGuest(req, res, reservation.current);
      return { workspace: await workspaceSnapshot(id, req), campaign_copy: null, secret: null };
    }
    const result = await db.$transaction(async tx => {
      let c = await lockedCampaign(tx, id, req);
      const fingerprint = digest(canonical(input));
      const where = { campaign_id_request_id: { campaign_id: id, request_id: input.request_id } };
      const old = await tx.workspace_operation.findUnique({ where });
      if (await tx.campaign_job.findUnique({ where: { campaign_id_request_id: where.campaign_id_request_id } })) {
        problem(409, "IDEMPOTENCY_CONFLICT", "request_id уже занят ИИ-задачей.");
      }
      if (old) {
        if (old.fingerprint !== fingerprint) problem(409, "IDEMPOTENCY_CONFLICT", "request_id уже использован для других данных.");
        const saved = old.result as { copy_id?: string };
        const copy = saved.copy_id ? await tx.campaign.findFirst({ where: { id: saved.copy_id, owner_id: req.actor?.id ?? "" } }) : null;
        return { c, copy, secret: null };
      }
      assertRevision(req.get("if-match"), c.revision);
      const receipt: { copy_id?: string; key_id?: string } = {};
      let copy: campaign | null = null, secret: string | null = null;
      let changed = true;
      if (["key", "revoke", "stop", "duplicate", "release"].includes(input.action)) {
        requireActor(req);
        if (!c.owner_id || c.owner_id !== req.actor!.id) problem(401, "CLAIM_REQUIRED", "Сначала сохраните гостевой проект в своём аккаунте.");
      }
      if (input.action === "duplicate") {
        copy = await duplicate(tx, c, req.actor!.id);
        receipt.copy_id = copy.id;
        changed = false;
      } else if (input.action === "release") {
        if (c.status === "stopped") problem(409, "READ_ONLY", "Остановку нельзя отменить. Создайте копию.");
        if (c.status === "released") changed = false;
        else {
          await releaseCampaign(tx, c, new URL(req.get("origin")!).origin);
          c = (await tx.campaign.findUnique({ where: { id } }))!;
        }
      } else if (input.action === "stop") {
        if (c.status === "draft") problem(409, "RELEASE_REQUIRED", "Черновик ещё не выпущен.");
        if (c.status === "stopped") changed = false;
        else c = await tx.campaign.update({ where: { id }, data: { status: "stopped" } });
      } else if (input.action === "key" || input.action === "revoke") {
        if (c.status === "draft") problem(409, "RELEASE_REQUIRED", "Ключи чтения доступны после выпуска.");
        if (input.action === "key") {
          if (!input.label?.trim()) problem(422, "LABEL_REQUIRED", "Укажите название ключа.");
          if (await tx.api_key.count({ where: { campaign_id: id, revoked_at: null } }) >= 10) problem(422, "KEY_LIMIT", "Максимум 10 действующих ключей.");
          secret = `cvk_${freshSecret()}`;
          const key = await tx.api_key.create({ data: { campaign_id: id, label: input.label.trim(), secret_hash: digest(secret) } });
          receipt.key_id = key.id;
        } else {
          const key = await tx.api_key.findFirst({ where: { id: input.key_id ?? "00000000-0000-0000-0000-000000000000", campaign_id: id } });
          if (!key) problem(404, "KEY_NOT_FOUND", "Ключ не найден.");
          if (key.revoked_at) changed = false;
          else await tx.api_key.update({ where: { id: key.id }, data: { revoked_at: new Date() } });
        }
      } else {
        writable(c, req);
        if (input.action === "choose" || input.action === "confirm") {
          const p = await proposalFor(tx, id, input.proposal_id);
          c = await stageCampaignVariant(tx, c, p);
          if (input.action === "confirm") {
            await tx.campaign_proposal.update({ where: { id: p.id }, data: { status: "approved" } });
          }
          await tx.proposal_event.create({ data: { campaign_id: id, proposal_id: p.id,
            action: input.action === "confirm" ? "approve" : "apply",
            request_id: input.request_id, acknowledged: input.action === "confirm" } });
        } else if (input.action === "manual") {
          c = await tx.campaign.update({ where: { id }, data: { selected_proposal_id: null } });
        } else if (input.action === "mechanics") {
          if (!input.mechanics) problem(422, "MECHANICS_REQUIRED", "Передайте настройки механик.");
          await writeMechanics(tx, id, input.mechanics);
          const flags = flagsFor(input.mechanics, (["email", "sms"] as const).filter(ch => ch === "email" ? c.use_email : c.use_sms));
          c = await tx.campaign.update({ where: { id }, data: { use_game: flags.use_game, use_promo: flags.use_promo } });
        } else {
          const p = await proposalFor(tx, id, input.proposal_id);
          if (input.action === "edit") {
            if (!input.plan) problem(422, "PLAN_REQUIRED", "Передайте полный проект.");
            const findings = planFindings(input.plan, briefBasis(c));
            const fresh = await tx.campaign_proposal.create({ data: { campaign_id: id, parent_id: p.id, basis_revision: c.revision,
              brief_snapshot: briefBasis(c), status: "prepared", plan: input.plan, findings, reviewed: false } });
            await tx.proposal_event.create({ data: { campaign_id: id, proposal_id: fresh.id, action: "edit", request_id: input.request_id } });
          } else if (input.action === "approve") {
            assertFresh(p, c);
            if (!p.reviewed || p.status === "rejected") problem(422, "REVIEW_REQUIRED", "Сначала выполните отдельную проверку этой редакции.");
            requireNoErrors(p.findings as Finding[]);
            if (!input.acknowledged) problem(422, "ACK_REQUIRED", "Подтвердите условия, допущения и замечания вручную.");
            await tx.campaign_proposal.update({ where: { id: p.id }, data: { status: "approved" } });
            await tx.proposal_event.create({ data: { campaign_id: id, proposal_id: p.id, action: "approve",
              request_id: input.request_id, acknowledged: true } });
          } else if (input.action === "apply") {
            assertFresh(p, c);
            if (p.status !== "approved" || !p.reviewed) problem(422, "APPROVAL_REQUIRED", "Сначала проверьте и согласуйте эту редакцию.");
            const plan = p.plan as Plan;
            requireNoErrors(planFindings(plan, p.brief_snapshot as ReturnType<typeof briefBasis>));
            requireNoErrors(p.findings as Finding[]);
            await writeMechanics(tx, id, plan.mechanics);
            // Applying explicitly replaces texts across segments, preserving IDs/images.
            const segments = await tx.segment.findMany({ where: { campaign_id: id } });
            for (const s of segments) for (const channel of plan.channels) {
              const fields = plan[channel]!;
              await tx.material.upsert({ where: { campaign_id_segment_id_channel: { campaign_id: id, segment_id: s.id, channel } },
                create: { campaign_id: id, segment_id: s.id, channel, ...fields }, update: fields });
            }
            c = await tx.campaign.update({ where: { id }, data: { ...flagsFor(plan.mechanics, plan.channels),
              offer: plan.offer, terms: plan.terms, title: c.title.trim() ? c.title : plan.concept.slice(0, 200),
              goal: c.goal.trim() ? c.goal : plan.rationale, selected_proposal_id: p.id } });
            await tx.campaign_proposal.update({ where: { id: p.id }, data: { applied_revision: c.revision + 1, applied_snapshot: briefBasis(c) } });
            await tx.proposal_event.create({ data: { campaign_id: id, proposal_id: p.id, action: "apply", request_id: input.request_id } });
          } else if (input.action === "reject") {
            if (c.selected_proposal_id === p.id) problem(409, "SELECTED_PROPOSAL", "Применённую редакцию нельзя отклонить. Сначала выберите другую.");
            await tx.campaign_proposal.update({ where: { id: p.id }, data: { status: "rejected" } });
            await tx.proposal_event.create({ data: { campaign_id: id, proposal_id: p.id, action: "reject", request_id: input.request_id } });
          } else problem(422, "UNKNOWN_ACTION", "Действие не поддерживается.");
        }
      }
      if (changed) c = await touch(tx, c);
      await tx.workspace_operation.create({ data: { ...where.campaign_id_request_id, fingerprint, result: receipt } });
      return { c, copy, secret };
    }, { timeout: 60000, maxWait: 10000 });
    refreshGuest(req, res, result.c);
    return { workspace: await workspaceSnapshot(id, req), campaign_copy: result.copy ? presentCampaign(result.copy) : null, secret: result.secret };
  }

  @Get("results")
  async results(@Param("id") raw: string, @Req() req: ApiRequest) {
    const id = validId(raw);
    rateLimit(`results:${req.ip}`, 600);
    const query = z.object({ cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).default(25),
      external_id: z.string().min(1).max(128).optional() }).strict().safeParse(req.query);
    if (!query.success) problem(422, "INVALID_QUERY", "Проверьте cursor, limit (1–100) и точный external_id.");
    return db.$transaction(async tx => resultPage(tx, await readableCampaign(tx, id, req), query.data),
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15000 });
  }

  @Get("export")
  async export(@Param("id") raw: string, @Req() req: ApiRequest, @Res() res: Response) {
    rateLimit(`export:${req.ip}`, 60);
    const file = await exportFile(validId(raw), req, String(req.query.format ?? ""));
    res.setHeader("Content-Type", file.mime);
    res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(file.bytes);
  }
}
