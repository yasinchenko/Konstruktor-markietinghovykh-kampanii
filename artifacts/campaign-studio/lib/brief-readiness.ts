type Brief = {
  title: string; organization_name: string; goal: string; offer: string; terms: string; emotion: string | null;
  starts_at: string; ends_at: string;
};

export function briefBlockReason(brief: Brief): string | null {
  const missing = [
    !brief.title.trim() && "название кампании",
    !brief.organization_name?.trim() && "название организации",
    !brief.goal.trim() && "цель",
    !brief.emotion && "эмоцию",
    !brief.offer.trim() && "оффер",
    !brief.terms.trim() && "условия",
    (!brief.starts_at || !Number.isFinite(Date.parse(brief.starts_at))) && "начало",
    (!brief.ends_at || !Number.isFinite(Date.parse(brief.ends_at))) && "окончание",
  ].filter(Boolean);
  if (missing.length) return "Для запуска помощника заполните бриф: " + missing.join(", ") + ".";
  if (Date.parse(brief.ends_at) <= Date.parse(brief.starts_at)) return "Окончание кампании должно быть позже начала.";
  return null;
}
