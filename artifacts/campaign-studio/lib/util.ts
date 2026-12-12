import type { ApiProblem, Campaign } from "@workspace/api-client-react";

export type ApiErr = { status?: number; data?: Partial<ApiProblem> | null; message?: string };

export function problem(err: unknown): { status: number; code: string; message: string; field?: string; revision?: number } {
  const e = (err ?? {}) as ApiErr;
  const status = typeof e.status === "number" ? e.status : 0;
  const d = e.data && typeof e.data === "object" ? e.data : {};
  return {
    status,
    code: d.code ?? (status ? "http_" + status : "network"),
    message: d.message ?? (status === 0 ? "Нет связи с сервером. Проверьте подключение." : "Сервер ответил ошибкой " + status + "."),
    field: d.field,
    revision: d.revision,
  };
}

const RECENT = "kampania.recent-drafts";
export function readRecent(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const v = JSON.parse(window.localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 12) : [];
  } catch {
    return [];
  }
}
export function rememberRecent(id: string) {
  const next = [id, ...readRecent().filter((x) => x !== id)].slice(0, 12);
  window.localStorage.setItem(RECENT, JSON.stringify(next));
}
export function forgetRecent(id: string) {
  window.localStorage.setItem(RECENT, JSON.stringify(readRecent().filter((x) => x !== id)));
}

const fmt = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : fmt.format(d);
}

/** ISO (UTC) -> value for <input type="datetime-local"> in local time */
export function isoToLocal(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
}
export function localToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export const STEPS = [
  { n: 1, label: "Бриф", note: "цель, оффер, условия", ready: true },
  { n: 2, label: "Модули", note: "каналы и механики", ready: true },
  { n: 3, label: "Аудитория", note: "сегменты и участники", ready: true },
  { n: 4, label: "Контент", note: "письма и SMS", ready: true },
  { n: 5, label: "Механики", note: "промокод и колесо", ready: true },
  { n: 6, label: "Запуск", note: "проверка, результаты", ready: true },
] as const;

export const STATUS_LABEL: Record<Campaign["status"], string> = {
  draft: "черновик",
  released: "запущена",
  stopped: "остановлена",
};

/** Global, framework-agnostic navigation guard for dirty editors. */
export const navGuard = { dirty: false, busy: false };
export function confirmLeave(): boolean {
  if (navGuard.busy) {
    window.alert("Идёт сохранение. Дождитесь ответа сервера, чтобы не потерять результат.");
    return false;
  }
  if (!navGuard.dirty) return true;
  return window.confirm("Есть несохранённые изменения. Уйти и потерять их?");
}

/** Thrown when the parent brief save fails before an audience request; the request was NOT sent. */
export class SaveAbort extends Error {
  constructor(public cause: unknown) { super("save-abort"); }
}

const DISTINCT_409 = ["SEGMENT_IN_USE", "ALL_SEGMENT", "READ_ONLY", "IDEMPOTENCY_CONFLICT"];
/** Only genuine revision conflicts; domain 409s (segment in use, etc.) are not. */
export function isRevisionConflict(err: unknown): boolean {
  const p = problem(err);
  if (p.status === 412) return true;
  if (p.status !== 409) return false;
  const code = p.code.toUpperCase();
  if (DISTINCT_409.includes(code)) return false;
  return /REVISION|PRECONDITION|STALE|VERSION/.test(code) || p.revision !== undefined;
}
export function problemCode(err: unknown): string { return problem(err).code.toUpperCase(); }
