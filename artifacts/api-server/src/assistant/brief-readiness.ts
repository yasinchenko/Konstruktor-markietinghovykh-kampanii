import type { campaign } from "@workspace/db";
import { problem } from "../common/problem";

type Brief = Pick<campaign, "title" | "organization_name" | "goal" | "emotion" | "offer" | "terms" | "starts_at" | "ends_at">;

export function assertCompleteBrief(brief: Brief): void {
  const missing = [
    { field: "title", label: "название кампании", ok: !!brief.title.trim() },
    { field: "organization_name", label: "название организации", ok: !!brief.organization_name?.trim() },
    { field: "goal", label: "цель", ok: !!brief.goal.trim() },
    { field: "emotion", label: "эмоцию", ok: !!brief.emotion },
    { field: "offer", label: "оффер", ok: !!brief.offer.trim() },
    { field: "terms", label: "условия", ok: !!brief.terms.trim() },
    { field: "starts_at", label: "начало", ok: !!brief.starts_at && Number.isFinite(brief.starts_at.getTime()) },
    { field: "ends_at", label: "окончание", ok: !!brief.ends_at && Number.isFinite(brief.ends_at.getTime()) },
  ].filter(f => !f.ok);
  if (missing.length) problem(422, "BRIEF_INCOMPLETE",
    "Для запуска помощника заполните бриф: " + missing.map(f => f.label).join(", ") + ".",
    { field: missing[0]!.field, fields: missing.map(f => f.field) });
  if (brief.ends_at! <= brief.starts_at!) problem(422, "BRIEF_INVALID_DATES",
    "Окончание кампании должно быть позже начала.", { field: "ends_at" });
}
