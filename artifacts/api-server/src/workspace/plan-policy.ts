import { HttpException } from "@nestjs/common";
import { ActCampaignWorkspaceBody } from "@workspace/api-zod";
import type { campaign, Prisma } from "@workspace/db";
import { z } from "zod";
import { digest } from "../common/security";
import { problem } from "../common/problem";
import { validateMaterial } from "../content/material";
import { hasPlatformBrand } from "../assistant/client-brand";

export const planSchema = ActCampaignWorkspaceBody.shape.plan.unwrap().strict();
export const mechanicsSchema = ActCampaignWorkspaceBody.shape.mechanics.unwrap().strict();
export type Plan = z.infer<typeof planSchema>;
export type Mechanics = z.infer<typeof mechanicsSchema>;
export type Finding = { severity: "info" | "warning" | "error"; field: string; message: string };
export type ProposalRow = Prisma.campaign_proposalGetPayload<Record<string, never>>;
export type Tx = Prisma.TransactionClient;

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .filter(([, v]) => v !== undefined).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** Reject unknown keys in nested generated schemas too, not merely at the root. */
export function strictInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success || canonical(parsed.data) !== canonical(raw)) {
    problem(422, "INVALID_CONFIGURATION", "Проверьте обязательные поля, допустимые значения и отсутствие лишних свойств.", {
      field: !parsed.success ? parsed.error.issues[0]?.path.join(".") : undefined,
    });
  }
  return parsed.data;
}

/** Only dependencies of the proposal. Navigation and audience edits do not invalidate it. */
export function briefBasis(c: campaign) {
  return {
    organization_name: c.organization_name ?? "", goal: c.goal, emotion: c.emotion, offer: c.offer, terms: c.terms,
    starts_at: c.starts_at?.toISOString() ?? null, ends_at: c.ends_at?.toISOString() ?? null,
  };
}
function semanticBasis(value: unknown) {
  const b = value as ReturnType<typeof briefBasis>;
  return { organization_name: b.organization_name ?? "", goal: b.goal, emotion: b.emotion, offer: b.offer, terms: b.terms, starts_at: b.starts_at, ends_at: b.ends_at };
}
export function isFresh(p: ProposalRow, c: campaign) {
  const hash = digest(canonical(briefBasis(c)));
  return digest(canonical(semanticBasis(p.brief_snapshot))) === hash ||
    (p.applied_snapshot !== null && digest(canonical(semanticBasis(p.applied_snapshot))) === hash);
}
export function assertFresh(p: ProposalRow, c: campaign) {
  if (!isFresh(p, c)) problem(409, "PROPOSAL_STALE",
    "Основа брифа изменена. Уточните проект у ассистента или сохраните новую ручную редакцию и проверьте её.");
}
export function flagsFor(m: Mechanics, channels: Plan["channels"]) {
  return {
    use_email: channels.includes("email"), use_sms: channels.includes("sms"),
    use_game: m.wheel !== null,
    use_promo: m.direct !== null || !!m.wheel?.sectors.some(s => s.rule !== null),
  };
}

export function mechanicsFindings(m: Mechanics): Finding[] {
  const out: Finding[] = [];
  const error = (field: string, message: string) => out.push({ severity: "error", field, message });
  if (m.wheel && m.wheel.sectors.reduce((n, s) => n + s.weight, 0) !== 10000) {
    error("wheel.sectors", "Сумма целых весов секторов должна равняться 10 000.");
  }
  m.wheel?.sectors.forEach((s, i) => {
    if (s.rule && !s.prize?.trim()) error(`wheel.sectors.${i}.prize`, "Для призового кода укажите, какой приз он представляет.");
  });
  const codes = new Set<string>();
  const rules = [{ rule: m.direct, field: "direct" },
    ...(m.wheel?.sectors.map((s, i) => ({ rule: s.rule, field: `wheel.sectors.${i}.rule` })) ?? [])];
  for (const { rule, field } of rules) {
    if (!rule) continue;
    if (rule.kind === "common") {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(rule.common_value)) error(field, "Общий код: 1–64 латинских буквы, цифры, дефис или подчёркивание.");
      if (codes.has(rule.common_value)) error(field, "Разные правила не должны использовать один и тот же общий код.");
      codes.add(rule.common_value);
    } else {
      if (rule.common_value !== "") error(field, "У индивидуального правила поле общего кода должно быть пустым.");
      if (rule.prefix && !/^[A-Za-z0-9_-]{1,12}$/.test(rule.prefix)) error(field, "Префикс: до 12 латинских букв, цифр, дефисов или подчёркиваний.");
    }
  }
  return out;
}

export function planFindings(plan: Plan, basis: ReturnType<typeof briefBasis>): Finding[] {
  const out = mechanicsFindings(plan.mechanics);
  const error = (field: string, message: string) => out.push({ severity: "error" as const, field, message });
  if (hasPlatformBrand(JSON.stringify(plan))) error("brand", "Уберите название платформы из текстов кампании: отправитель — организация клиента.");
  if (plan.audience) {
    const keys = plan.audience.map(s => s.key);
    if (!keys.includes("all") || new Set(keys).size !== keys.length) {
      error("audience", "Включите общую аудиторию all и используйте неповторяющиеся ключи сегментов.");
    }
  }
  if (new Set(plan.channels).size !== plan.channels.length) error("channels", "Каналы не должны повторяться.");
  for (const channel of ["email", "sms"] as const) {
    const material = plan[channel];
    if (plan.channels.includes(channel) !== (material !== null)) error(channel, "Выбранному каналу нужен материал; невыбранному — null.");
    if (!material) continue;
    try { validateMaterial(material, channel, flagsFor(plan.mechanics, plan.channels)); }
    catch (e) {
      const body = e instanceof HttpException ? e.getResponse() as { field?: string; message?: string } : {};
      error(`${channel}.${body.field ?? ""}`, body.message ?? "Недопустимый материал.");
    }
    if (!material.body.trim() || (channel === "email" && !material.subject.trim())) error(channel, "Заполните текст, а для Email — ещё и тему.");
  }
  if (new Set(plan.cascade.map(s => s.id)).size !== plan.cascade.length) error("cascade", "У каждого шага должен быть свой ID.");
  for (const step of plan.cascade) {
    if (!plan.channels.includes(step.channel) || !plan[step.channel]) error("cascade", "Шаг должен ссылаться на подготовленный материал выбранного канала.");
    if (!step.condition.trim()) error("cascade", "Опишите условие каждого шага.");
  }
  if (plan.cascade[0]?.delay_hours !== 0) error("cascade", "Первый шаг начинается без задержки; далее задержки считаются от предыдущего шага.");
  // Existing user-confirmed conditions are never silently rewritten by AI.
  if (basis.offer.trim() && plan.offer !== basis.offer) error("offer", "Сохраните подтверждённый оффер дословно. Для его изменения сначала измените бриф.");
  if (basis.terms.trim() && plan.terms !== basis.terms) error("terms", "Сохраните подтверждённые условия дословно. Для их изменения сначала измените бриф.");
  if ((!basis.offer.trim() && plan.offer.trim()) || (!basis.terms.trim() && plan.terms.trim()) || plan.assumptions.length) {
    out.push({ severity: "warning", field: "assumptions", message: "Новые условия и допущения — предложения, а не подтверждённые сведения. Перед согласованием подтвердите их вручную." });
  }
  if (plan.questions.length) out.push({ severity: "warning", field: "questions", message: "У проекта остались вопросы. Проверьте ответы и обязательные условия до выпуска." });
  const source = `${basis.offer}\n${basis.terms}\n${basis.goal}`;
  const claims = `${plan.email?.body ?? ""}\n${plan.sms?.body ?? ""}\n${plan.mechanics.wheel?.sectors.map(s => s.prize ?? "").join("\n") ?? ""}`;
  const numbers = claims.match(/\d+(?:[.,]\d+)?\s*(?:%|₽|руб(?:лей|ля)?|дн(?:ей|я)|час(?:ов|а)?)/giu) ?? [];
  if (numbers.some(n => !source.includes(n))) out.push({
    severity: "warning", field: "claims",
    message: "В материалах есть числовые обещания, которых нет дословно в брифе. Проверьте их и подтвердите предложенные условия; внешняя достоверность не установлена.",
  });
  return out;
}

export function requireNoErrors(findings: Finding[]) {
  if (findings.some(f => f.severity === "error")) {
    problem(422, "CONFIGURATION_ERRORS", findings.filter(f => f.severity === "error").map(f => f.message).join(" "), { findings });
  }
}

export async function readMechanics(tx: Tx, id: string): Promise<Mechanics> {
  const rules = await tx.promo_rule.findMany({ where: { campaign_id: id } });
  const wheel = await tx.wheel.findUnique({ where: { campaign_id: id }, include: { sector: { orderBy: { position: "asc" } } } });
  const present = (r: (typeof rules)[number] | undefined) => !r ? null : {
    kind: r.kind as "common" | "individual", common_value: r.common_value ?? "", prefix: r.prefix, suffix_len: r.suffix_len,
  };
  return {
    direct: present(rules.find(r => r.sector_id === null)),
    wheel: !wheel ? null : { title: wheel.title, description: wheel.description, max_attempts: wheel.max_attempts,
      sectors: wheel.sector.map(s => ({ label: s.label, prize: s.prize, weight: s.weight, color: s.color,
        rule: present(rules.find(r => r.sector_id === s.id)) })) },
  };
}

/** Draft only, under the campaign lock. No issued codes/tokens/attempts exist here. */
export async function writeMechanics(tx: Tx, id: string, input: Mechanics) {
  requireNoErrors(mechanicsFindings(input));
  await tx.promo_rule.deleteMany({ where: { campaign_id: id } });
  await tx.wheel.deleteMany({ where: { campaign_id: id } });
  const saveRule = async (r: NonNullable<Mechanics["direct"]>, sector_id: string | null) => {
    await tx.promo_rule.create({ data: { campaign_id: id, sector_id, kind: r.kind,
      common_value: r.kind === "common" ? r.common_value : null, prefix: r.prefix, suffix_len: r.suffix_len } });
  };
  if (input.direct) await saveRule(input.direct, null);
  if (input.wheel) {
    await tx.wheel.create({ data: { campaign_id: id, title: input.wheel.title, description: input.wheel.description, max_attempts: input.wheel.max_attempts } });
    for (const [i, s] of input.wheel.sectors.entries()) {
      const sector = await tx.sector.create({ data: { campaign_id: id, position: i + 1, label: s.label, prize: s.prize?.trim() || null, weight: s.weight, color: s.color } });
      if (s.rule) await saveRule(s.rule, sector.id);
    }
  }
}
