import type { AssistantInput, AssistantInputOperation, AssistantInputTone, AssistantSuggestion, MaterialInput } from "@workspace/api-client-react";

export type AssistantKind = "brief" | "content";
export const ASSISTANT_TIMEOUT_MS = 25_000;

/** Thrown by the parent when the brief changed while it was being saved: nothing was sent, nothing charged. */
export class AssistantContextChanged extends Error {
  constructor() { super("assistant-context-changed"); }
}
/** Client-side 25 s timeout. The server may still finish: check with the same ID. */
export class AssistantTimeout extends Error {
  constructor() { super("assistant-timeout"); }
}

const TEXT_FIELDS: (keyof MaterialInput)[] = ["subject", "preheader", "headline", "body", "cta_label", "cta_url"];
export const hasBody = (m: MaterialInput | null | undefined) => !!m && m.body.trim() !== "";
export const hasMaterialText = (m: MaterialInput | null | undefined) => !!m && TEXT_FIELDS.some((f) => m[f].trim() !== "");

export type OpAvailability = { op: AssistantInputOperation; ok: boolean; why?: string };
export function contentOps(channel: "email" | "sms", material: MaterialInput | null): OpAvailability[] {
  // The backend rejects shorten/tone/check without a body; subject/CTA alone do not count.
  const has = hasBody(material);
  const need = "Сначала напишите основной текст (поле «Текст»).";
  return [
    { op: "generate", ok: true },
    { op: "shorten", ok: channel === "sms" && has, why: channel !== "sms" ? "Сокращение доступно только для SMS." : need },
    { op: "tone", ok: has, why: need },
    { op: "check", ok: has, why: need },
  ];
}

export function buildInput(p: {
  id: string; kind: AssistantKind; op: AssistantInputOperation; tone: AssistantInputTone;
  segmentId: string | null; channel: "email" | "sms" | null; material: MaterialInput | null;
}): AssistantInput {
  if (p.kind === "brief") return { request_id: p.id, operation: "brief", segment_id: null, channel: null, tone: p.tone, material: null };
  return {
    request_id: p.id, operation: p.op, segment_id: p.segmentId, channel: p.channel, tone: p.tone,
    material: p.material && (p.op !== "generate" || hasMaterialText(p.material)) ? { ...p.material } : null,
  };
}

/** Stable serialisation (sorted keys) so equal contexts give equal keys. */
export function contextKey(parts: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, norm((v as Record<string, unknown>)[k])]));
    return v ?? null;
  };
  return JSON.stringify(norm(parts));
}

export type StoredResult = { suggestion: AssistantSuggestion; contextKey: string; requestId: string };
/** A proposal may be applied only to the exact context it was requested for, at the same server revision. */
export function isFresh(r: StoredResult | null, currentKey: string, revision: number): boolean {
  return !!r && r.contextKey === currentKey && r.suggestion.basis_revision === revision && r.suggestion.request_id === r.requestId;
}

export type ErrorView = { title: string; text: string; sameIdCheck: boolean; charged: "no" | "maybe" | "unknown" };
export function describeAssistantError(status: number, code: string, message: string, kind: "abort" | "timeout" | "http"): ErrorView {
  const c = code.toUpperCase();
  if (kind === "abort") return { title: "Запрос не отправлен", text: message, sameIdCheck: false, charged: "no" };
  if (kind === "timeout") return { title: "Помощник не ответил вовремя", text: "Запрос мог выполниться на сервере. «Повторить» проверит результат по тому же ID без дубликата.", sameIdCheck: true, charged: "maybe" };
  if (status === 409 && c === "AI_PENDING") return { title: "Ответ ещё готовится", text: "Проверьте чуть позже — повторное нажатие вернёт тот же ответ.", sameIdCheck: true, charged: "maybe" };
  if (status === 409 || status === 412) return { title: "Кампания изменилась", text: "Версия на сервере новее вашей. Обновите кампанию, затем сделайте новый запрос.", sameIdCheck: false, charged: "no" };
  if (status === 429) return { title: "Помощник занят", text: "Помощник сейчас занят. Подождите немного и повторите.", sameIdCheck: true, charged: "no" };
  if (status === 503 && c === "AI_UNSAFE_PROPOSAL") return { title: "Предложение не прошло проверку", text: message + " Повтор проверит тот же результат, а новый вариант требует явного нового запроса.", sameIdCheck: true, charged: "maybe" };
  if (status === 503) return { title: "Помощник недоступен", text: "Попробуйте чуть позже. " + message, sameIdCheck: true, charged: "unknown" };
  if (status === 504) return { title: "Помощник не ответил вовремя", text: "Повтор с тем же ID вернёт сохранённый результат, если он появился.", sameIdCheck: true, charged: "maybe" };
  if (status === 0) return { title: "Нет связи с сервером", text: "Повтор отправит тот же запрос с тем же ID.", sameIdCheck: true, charged: "unknown" };
  return { title: "Помощник вернул ошибку", text: message, sameIdCheck: true, charged: "unknown" };
}

export function newRequestId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  const h = "0123456789abcdef";
  let s = "";
  for (let i = 0; i < 36; i++) s += i === 8 || i === 13 || i === 18 || i === 23 ? "-" : i === 14 ? "4" : i === 19 ? h[8 + Math.floor(Math.random() * 4)] : h[Math.floor(Math.random() * 16)];
  return s;
}

/** Exact replacement for an explicit insert: SMS takes body only; Email takes every text field,
 *  including intentional empty strings. Accent is taken only if valid, else kept. */
export function stageMaterial(cur: MaterialInput, proposed: MaterialInput, channel: "email" | "sms"): MaterialInput {
  if (channel === "sms") return { ...cur, body: proposed.body };
  return { ...proposed, accent: /^#[0-9a-fA-F]{6}$/.test(proposed.accent) ? proposed.accent : cur.accent };
}
export const proposalFields = (channel: "email" | "sms"): (keyof MaterialInput)[] => (channel === "sms" ? ["body"] : TEXT_FIELDS);

/** Text that a proposal would overwrite or clear (non-empty and different). */
export function overwrites(current: Record<string, string>, proposed: Record<string, string>, fields: string[]): string[] {
  return fields.filter((f) => (current[f] ?? "").trim() !== "" && current[f] !== proposed[f]);
}
