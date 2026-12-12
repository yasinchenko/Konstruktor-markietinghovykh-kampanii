import OpenAI from "openai";
import { z } from "zod";
import { SaveMaterialBody } from "@workspace/api-zod";
import { problem } from "../common/problem";
import { MODEL, proposalSchema, SYSTEM_PROMPT, validateProposal, type SafeContext } from "./assistant-policy";
import { researchCompany, researchFindings } from "./company-research";
import { emailProviderBodySchema } from "./email-copy";

export const AI_TIMEOUT_MS = 25_000;
/** Lazy construction: a missing/invalid AI key must not prevent manual editing. */
export async function callAssistant(context: SafeContext, inspectSyntheticOutput?: (raw: unknown) => void) {
  if (!process.env.OPENAI_API_KEY) problem(503, "AI_NOT_CONFIGURED", "ИИ пока не подключён. Ручное редактирование доступно.");
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: "https://api.openai.com/v1", maxRetries: 0, timeout: AI_TIMEOUT_MS, logLevel: "off" });
  if (context.channel === "email" && context.operation !== "check") {
    context = { ...context, organization_research: await researchCompany(context.brief.organization_name) };
  }
  const hasLink = !!context.material?.cta_url || context.modules.use_game || !!context.organization_research?.website || /https:\/\//i.test(context.brief.offer + "\n" + context.brief.terms);
  const emailBase = SaveMaterialBody.extend({ body: emailProviderBodySchema });
  const emailSchema = hasLink ? emailBase.strict() : emailBase.extend({ cta_label: z.literal(""), cta_url: z.literal("") }).strict();
  const materialSchema = context.channel === "sms" ? SaveMaterialBody.extend({
    subject: z.literal(""), preheader: z.literal(""), headline: z.literal(""), cta_label: z.literal(""), cta_url: z.literal(""),
  }).strict() : emailSchema;
  // Restrict irrelevant branches in the provider schema itself, rather than
  // relying on prose alone (some models echo the brief during generation).
  const responseSchema = proposalSchema.extend({
    brief: context.operation === "brief" ? proposalSchema.shape.brief : z.null(),
    material: context.operation === "brief" || context.operation === "check" ? z.null() : materialSchema,
  });
  const schema = z.toJSONSchema(responseSchema);
  delete schema.$schema;
  let raw: string;
  try {
    const r = await client.responses.create({
      model: MODEL, store: false, max_output_tokens: 4096,
      reasoning: { effort: "low" },
      instructions: SYSTEM_PROMPT,
      input: [{ role: "user", content: JSON.stringify(context) }],
      text: { format: { type: "json_schema", name: "campaign_proposal", strict: true, schema } },
    });
    if (r.status !== "completed" || !r.output_text) problem(503, "AI_INCOMPLETE", "Модель не завершила предложение. Ручные тексты не изменены.");
    raw = r.output_text;
  } catch (e) {
    // Never forward provider errors/headers/messages: they may include secrets
    // or echoed prompts. Unknown SDK failures are sanitized too.
    if (e instanceof OpenAI.APIConnectionTimeoutError) problem(504, "AI_TIMEOUT", "OpenAI не ответил за 25 секунд. Ручной текст сохранён на экране.");
    if (e instanceof OpenAI.APIError && (e.status === 401 || e.status === 403)) problem(503, "AI_ACCESS", "Проверьте ключ и доступ к модели в аккаунте OpenAI. Ручной редактор работает.");
    if (e instanceof OpenAI.APIError && e.status === 429) problem(503, "AI_QUOTA", "Ассистент временно недоступен. Попробуйте ещё раз позже.");
    problem(503, "AI_UNAVAILABLE", "OpenAI временно недоступен. Ручные тексты не изменены; автоматического повтора нет.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { problem(503, "AI_INVALID_RESPONSE", "Не удалось разобрать ответ модели. Ручные тексты не изменены."); }
  inspectSyntheticOutput?.(parsed);
  const result = validateProposal(parsed, context);
  if (context.organization_research) result.findings = [...researchFindings(context.organization_research), ...result.findings].slice(0, 20);
  return result;
}
