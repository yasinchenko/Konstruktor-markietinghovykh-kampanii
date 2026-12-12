import { Controller, HttpCode, Param, Post, Req } from "@nestjs/common";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import { db, Prisma } from "@workspace/db";
import { lockedCampaign, writable } from "../audience/audience.service";
import { digest, GUEST_COOKIE, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";
import { enabled, validateMaterial } from "../content/material";
import { MODEL, PROMPT_VERSION, parseAssistantInput, safeContext } from "./assistant-policy";
import { callAssistant } from "./openai-adapter";
import { publicAssistantMessage } from "./public-message";
import { assertCompleteBrief } from "./brief-readiness";

@Controller("v1/campaigns/:id/assistant")
export class AssistantController {
  @Post()
  @HttpCode(200)
  async suggest(@Param("id") id: string, @Req() req: ApiRequest) {
    if (!z.uuid().safeParse(id).success) problem(404, "NOT_FOUND", "Кампания не найдена.");
    const input = parseAssistantInput(req.body);
    const fingerprint = digest(JSON.stringify(input));
    const where = { campaign_id_request_id: { campaign_id: id, request_id: input.request_id } };
    const reserved = await db.$transaction(async tx => {
      // The campaign lock serializes idempotency, not an assistant usage quota.
      const current = await lockedCampaign(tx, id, req);
      if (!/^(?:"[1-9]\d*"|[1-9]\d*)$/.test(req.get("if-match") ?? "")) problem(422, "REVISION_REQUIRED", "Укажите текущую версию проекта.");
      const old = await tx.assistant_request.findUnique({ where });
      if (old) {
        if (old.fingerprint !== fingerprint) problem(409, "AI_REQUEST_CONFLICT", "Этот request_id уже использован для других данных.");
        if (old.status !== "pending") return { old };
        if (old.created_at.getTime() > Date.now() - 90_000) problem(409, "AI_PENDING", "Запрос ещё выполняется. Проверка того же request_id не запускает новую генерацию.");
        const error = { status: 503, code: "AI_INTERRUPTED", message: "Подготовка была прервана. Повторите запрос, когда будете готовы." };
        await tx.assistant_request.update({ where, data: { status: "failed", result: error } });
        return { old: { ...old, status: "failed", result: error } };
      }
      writable(current, req);
      assertCompleteBrief(current);
      if (input.channel) enabled(input.channel, current);
      if (input.material && input.channel) validateMaterial(input.material, input.channel, current);
      const segment = input.segment_id ? await tx.segment.findFirst({
        where: { campaign_id: id, id: input.segment_id }, select: { name: true, criteria: true },
      }) : null;
      if (input.segment_id && !segment) problem(404, "SEGMENT_NOT_FOUND", "Сегмент не найден.");
      const quotaKey = digest(req.actor?.id ?? req.cookies?.[GUEST_COOKIE] ?? "unavailable");
      await tx.assistant_usage.deleteMany({ where: { created_at: { lt: new Date(Date.now() - 48 * 3600_000) } } });
      await tx.assistant_request.create({ data: { ...where.campaign_id_request_id, fingerprint, quota_key: quotaKey, status: "pending" } });
      await tx.assistant_usage.create({ data: { ...where.campaign_id_request_id, quota_key: quotaKey } });
      return { context: safeContext(current, input, segment), revision: current.revision };
    });
    if ("old" in reserved && reserved.old) {
      const stored = reserved.old;
      if (stored.status === "succeeded") return stored.result;
      const error = stored.result as { status: number; code: string; message: string };
      problem(error.status, error.code, publicAssistantMessage(error.message));
    }
    if (!("context" in reserved) || !reserved.context) problem(503, "AI_UNAVAILABLE", "Помощник временно недоступен.");
    try {
      const proposal = await callAssistant(reserved.context);
      const result = {
        request_id: input.request_id, operation: input.operation, segment_id: input.segment_id, channel: input.channel,
        basis_revision: reserved.revision, model: MODEL, prompt_version: PROMPT_VERSION, proposal,
      };
      const settled = await db.assistant_request.updateMany({
        where: { ...where.campaign_id_request_id, status: "pending" },
        data: { status: "succeeded", result: result as Prisma.InputJsonValue },
      });
      if (!settled.count) {
        const previous = await db.assistant_request.findUnique({ where });
        if (!previous) problem(404, "NOT_FOUND", "Кампания больше недоступна. Предложение не применено.");
        if (previous.status === "succeeded") return previous.result;
        const error = previous.result as { status: number; code: string; message: string };
        problem(error.status, error.code, publicAssistantMessage(error.message));
      }
      return result;
    } catch (e) {
      const body = e instanceof HttpException ? e.getResponse() as { code?: string; message?: string } : {};
      const error = { status: e instanceof HttpException ? e.getStatus() : 503, code: body.code ?? "AI_UNAVAILABLE", message: body.message ?? "ИИ временно недоступен. Ручные тексты не изменены." };
      await db.assistant_request.updateMany({
        where: { ...where.campaign_id_request_id, status: "pending" }, data: { status: "failed", result: error },
      });
      problem(error.status, error.code, error.message);
    }
  }
}
