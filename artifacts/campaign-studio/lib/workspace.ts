import type {
  CampaignMechanics, CampaignPlan, CampaignProposal, CampaignWorkspace, MaterialInput, PromoSettings,
  WheelSector, WheelSettings, WorkspaceInput, WorkspaceResult,
} from "@workspace/api-client-react";
import { problem } from "@/lib/util";

export function uuid(): string {
  return crypto.randomUUID();
}

/** Body of a workspace action without the request id (added by the runner). */
export type ActBody = Omit<WorkspaceInput, "request_id">;
/** Runs an action. `key` groups retries: an uncertain failure keeps the same request id for an identical body. */
export type ActRun = (key: string, body: ActBody) => Promise<WorkspaceResult>;

/** Uncertain failure: the server may or may not have applied the request. */
export function isUncertain(x: unknown): boolean {
  const s = problem(x).status;
  return s === 0 || s === 502 || s === 503 || s === 504;
}

export const ACTION_LABEL: Record<string, string> = {
  prepare: "Подготовка вариантов", choose: "Выбор варианта", confirm: "Согласование",
  generate: "Генерация плана", refine: "Доработка", alternatives: "Варианты", review: "Проверка",
  edit: "Ручная правка", approve: "Подтверждение", apply: "Применение", reject: "Отклонение",
  mechanics: "Механики", release: "Запуск", stop: "Остановка", duplicate: "Копия", key: "Ключ API", revoke: "Отзыв ключа",
};

export const PROPOSAL_STATUS: Record<CampaignProposal["status"], string> = {
  prepared: "подготовлен", checked: "проверен", needs_clarification: "нужны уточнения", approved: "подтверждён", rejected: "отклонён",
};

/** Server may expose `stale`; until then derive it from revisions. */
export function isStale(p: CampaignProposal, campaignRevision: number): boolean {
  const s = (p as CampaignProposal & { stale?: unknown }).stale;
  void campaignRevision;
  return s === true; // server is authoritative (basis = brief, not navigation/audience)
}

export type ProposalEvent = { action: string; acknowledged: boolean; created_at: string };
export const proposalEvents = (p: CampaignProposal): ProposalEvent[] => {
  const e = (p as CampaignProposal & { events?: unknown }).events;
  return Array.isArray(e) ? (e as ProposalEvent[]) : [];
};
export const hasPending = (ws: CampaignWorkspace | undefined) => !!ws?.jobs.some((j) => j.status === "pending");

export const EMPTY_MATERIAL: MaterialInput = { subject: "", preheader: "", headline: "", body: "", cta_label: "", cta_url: "", accent: "#24565A" };
export const defaultPromo = (): PromoSettings => ({ kind: "individual", common_value: "", prefix: "", suffix_len: 8 });
const PALETTE = ["#E2553A", "#24565A", "#E9A23B", "#5B6B3A", "#2C3150", "#B8483A", "#3E7C82", "#C98A2B", "#7A5C8C", "#4F6B8A", "#A04A5E", "#6E8B3D"];
export const sectorColor = (i: number) => PALETTE[i % PALETTE.length];
export function defaultWheel(): WheelSettings {
  return {
    title: "Колесо подарков", description: "", max_attempts: 1,
    sectors: [
      { label: "Скидка 10%", prize: "Скидка 10%", weight: 3000, color: sectorColor(0), rule: defaultPromo() },
      { label: "Без приза", prize: null, weight: 7000, color: sectorColor(1), rule: null },
    ],
  };
}
export const emptyMechanics = (): CampaignMechanics => ({ direct: null, wheel: null });

export function emptyPlan(): CampaignPlan {
  return {
    concept: "", appeal: "", rationale: "", offer: "", terms: "", channels: ["email"],
    email: { ...EMPTY_MATERIAL }, sms: null,
    cascade: [{ id: "s1", channel: "email", delay_hours: 0, condition: "", external_event: "" }],
    mechanics: emptyMechanics(), assumptions: [], questions: [],
  };
}

export function validatePromo(p: PromoSettings, where: string): string[] {
  const e: string[] = [];
  if (p.kind === "common" && !/^[A-Za-z0-9_-]{1,64}$/.test(p.common_value)) e.push(where + ": общий код — 1–64 латинских буквы, цифры, дефис или подчёркивание.");
  if (p.kind === "individual" && p.common_value !== "") e.push(where + ": у персонального правила очистите общий код — переключитесь на общий код, затем обратно на персональный.");
  if (p.kind === "individual" && p.prefix && !/^[A-Za-z0-9_-]{1,12}$/.test(p.prefix)) e.push(where + ": префикс — до 12 латинских букв, цифр, дефисов или подчёркиваний.");
  if (p.common_value.length > 64) e.push(where + ": общий код не длиннее 64 символов.");
  if (p.prefix.length > 12) e.push(where + ": префикс не длиннее 12 символов.");
  if (p.kind === "individual" && (!Number.isInteger(p.suffix_len) || p.suffix_len < 6 || p.suffix_len > 24)) e.push(where + ": длина случайной части 6–24.");
  return e;
}
export function weightTotal(s: WheelSector[]) { return s.reduce((a, x) => a + (Number.isFinite(x.weight) ? x.weight : 0), 0); }
export function validateMechanics(m: CampaignMechanics): string[] {
  const e: string[] = [];
  if (m.direct) e.push(...validatePromo(m.direct, "Прямой промокод"));
  const w = m.wheel;
  if (w) {
    if (!w.title.trim()) e.push("Колесо: нужно название.");
    if (w.description.length > 2000) e.push("Колесо: описание не длиннее 2000 символов.");
    if (!Number.isInteger(w.max_attempts) || w.max_attempts < 1 || w.max_attempts > 10) e.push("Колесо: попыток от 1 до 10.");
    if (w.sectors.length < 2 || w.sectors.length > 12) e.push("Колесо: от 2 до 12 секторов.");
    w.sectors.forEach((s, i) => {
      const n = "Сектор " + (i + 1);
      if (!s.label.trim()) e.push(n + ": нужна подпись.");
      if (!Number.isInteger(s.weight) || s.weight < 0 || s.weight > 10000) e.push(n + ": вес — целое число 0–10000.");
      if (!/^#[0-9a-fA-F]{6}$/.test(s.color)) e.push(n + ": цвет в формате #RRGGBB.");
      if (s.rule && !s.prize?.trim()) e.push(n + ": промокод выдаётся только вместе с призом.");
      if (s.rule) e.push(...validatePromo(s.rule, n));
    });
    const t = weightTotal(w.sectors);
    if (t !== 10000) e.push("Колесо: сумма весов " + t + ", нужно ровно 10000.");
  }
  const common = [m.direct, ...(w?.sectors.map(s => s.rule) ?? [])].filter(p => p?.kind === "common").map(p => p!.common_value);
  if (new Set(common).size !== common.length) e.push("Разные правила используют один общий код. Укажите отдельный общий код для каждого правила.");
  return e;
}

/** Local weighted draw for the TEST simulation only. Never touches the server. */
export function drawSector(sectors: WheelSector[]): number {
  const total = weightTotal(sectors);
  if (total <= 0) return 0;
  let r = Math.random() * total;
  for (let i = 0; i < sectors.length; i++) { r -= sectors[i].weight; if (r < 0) return i; }
  return sectors.length - 1;
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const TZ = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
