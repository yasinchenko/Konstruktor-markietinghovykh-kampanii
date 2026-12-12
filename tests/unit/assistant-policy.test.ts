import { describe, expect, it, vi, afterEach } from "vitest";
import { callAssistant } from "../../artifacts/api-server/src/assistant/openai-adapter";
import { parseAssistantInput, safeContext, validateProposal } from "../../artifacts/api-server/src/assistant/assistant-policy";
import { emptyMaterial } from "../../artifacts/api-server/src/content/material";
import type { campaign } from "@workspace/db";

const input = { request_id: "64304baf-e8db-4eeb-b381-3e817b79cd42", operation: "generate" as const, segment_id: "64304baf-e8db-4eeb-b381-3e817b79cd43", channel: "sms" as const, tone: "friendly" as const, material: { ...emptyMaterial } };
const c = { id: "PRIVATE-CAMPAIGN", organization_name: "Чайная лавка", owner_id: "PRIVATE-OWNER", guest_hash: "SECRET-HASH", goal: "Вернуть покупателей", emotion: "care",
  offer: "Скидка 10%", terms: "Только на чай от 500 рублей.", starts_at: null, ends_at: null,
  use_email: true, use_sms: true, use_promo: false, use_game: false } as unknown as campaign;
const context = () => safeContext(c, input, { name: "Давно не покупали", criteria: "Нет покупок полгода" });
const proposal = (body = "Скидка 10%\nТолько на чай от 500 рублей.") => ({ summary: "Вариант сообщения", material: { ...emptyMaterial, body }, brief: null, findings: [] });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("безопасный контракт и контекст ИИ", () => {
  it("принимает только явные операции", () => expect(parseAssistantInput(input)).toEqual(input));
  it.each(["external_id", "participants", "api_key", "html"])("не принимает %s в запросе", extra => {
    expect(() => parseAssistantInput({ ...input, [extra]: "secret" })).toThrow();
    expect(() => parseAssistantInput({ ...input, material: { ...emptyMaterial, [extra]: "secret" } })).toThrow();
  });
  it("не передаёт внутренние UUID, владельца, гостевые секреты и строки участников", () => {
    const text = JSON.stringify(context());
    expect(text).not.toMatch(/PRIVATE|SECRET|request_id|segment_id|campaign_id|external_id|participant|owner_id|guest/);
    expect(text).toContain("care"); expect(text).toContain(c.goal); expect(text).toContain("Нет покупок полгода");
    expect(text).toContain(c.organization_name);
  });
  it.each([
    { operation: "shorten", channel: "email" }, { operation: "tone" }, { operation: "check" },
    { operation: "brief" }, { segment_id: null }, { operation: "tone", material: null },
  ])("проверяет совместимость и наличие текста %#", patch => expect(() => parseAssistantInput({ ...input, ...patch })).toThrow());
});
describe("факты в предложении", () => {
  it.each(["CampoView", "CAMPOVIEW", "Campo View", "КампоВью", "Campo\u200bView"])("не пропускает название платформы %s", brand => {
    expect(() => validateProposal(proposal("В " + brand + " действует акция."), context())).toThrow();
  });
  it("использует название организации с числом без разрешения новых экономических обещаний", () => {
    const ctx = safeContext({ ...c, organization_name: "Чай365" }, input, null);
    expect(validateProposal(proposal("Чай365 ждёт вас."), ctx).material?.body).toContain("Чай365");
    expect(() => validateProposal(proposal("Чай365: скидка 365%"), ctx)).toThrow();
  });
  it("принимает допустимый текст и не меняет исходный материал", () => {
    const ctx = context(), before = JSON.stringify(ctx);
    expect(validateProposal(proposal(), ctx).material?.body).toContain(c.terms);
    expect(JSON.stringify(ctx)).toBe(before);
  });
  it.each(["Скидка 50%", "Бесплатная доставка", "Подарок каждому", "Предложение для всех", "Успейте завтра", "До воскресенья", "До 31 декабря", "Перейти https://bad.invalid/"])("отклоняет неподтверждённое обещание: %s", body => {
    expect(() => validateProposal(proposal(body), context())).toThrow();
  });
  it("сохраняет оффер и условия дословно, даже если модель их пропустила", () => {
    const out = validateProposal(proposal("Мы снова рады вам."), context());
    expect(out.material?.body).toContain(c.offer); expect(out.material?.body).toContain(c.terms);
    expect(out.findings[0]?.field).toBe("body");
  });
  it("не пропускает отключённые/неизвестные переменные и email-поля в SMS", () => {
    expect(() => validateProposal(proposal("{{promo_code}}"), context())).toThrow();
    expect(() => validateProposal(proposal("{{name}}"), context())).toThrow();
    const out = proposal(); out.material.subject = "Скрытая тема";
    expect(() => validateProposal(out, context())).toThrow();
  });
  it("не теряет вставленную переменную", () => {
    const ctx = context(); ctx.modules.use_promo = true; ctx.material!.body = "{{promo_code}}";
    expect(() => validateProposal(proposal(), ctx)).toThrow();
    expect(validateProposal(proposal("{{promo_code}}"), ctx).material?.body).toContain("{{promo_code}}");
  });
  it("сохраняет даты канонически, не превращая их в выдуманный срок", () => {
    const ctx = context(); ctx.brief.ends_at = "2026-12-01T18:00:00.000Z";
    expect(validateProposal(proposal(), ctx).material?.body).toContain(ctx.brief.ends_at);
  });
  it("не путает русскую дату с десятичной скидкой или концом слова", () => {
    const ctx = context(); ctx.brief.ends_at = "2026-12-20T18:00:00.000Z";
    expect(validateProposal(proposal("Действует до 20.12.2026 18:00 UTC"), ctx).material?.body).toContain("20.12.2026");
    expect(validateProposal(proposal("Принимая решение, загляните к нам."), context()).material?.body).toContain("Принимая");
    expect(() => validateProposal(proposal("Скидка 20.12%"), ctx)).toThrow();
    expect(() => validateProposal(proposal("Действует до 12.20.2026 12:20 UTC"), ctx)).toThrow();
    expect(() => validateProposal(proposal("Скидка 20%"), ctx)).toThrow();
    expect(() => validateProposal(proposal("Скидка 2026 рублей"), ctx)).toThrow();
  });
  it("не принимает новые условия при уточнении брифа", () => {
    const ctx = context(); ctx.operation = "brief"; ctx.channel = null; ctx.material = null;
    expect(() => validateProposal({ summary: "", material: null, brief: { goal: c.goal, offer: "Скидка 99%", terms: "" }, findings: [] }, ctx)).toThrow();
    expect(validateProposal({ summary: "", material: null, brief: { goal: c.goal, offer: c.offer, terms: c.terms }, findings: [] }, ctx).brief?.terms).toBe(c.terms);
  });
  it("проверка условий ничего не переписывает", () => {
    const ctx = context(); ctx.operation = "check";
    expect(validateProposal({ summary: "Нужна правка", material: null, brief: null, findings: [{ severity: "error", field: "body", message: "Лишняя скидка" }] }, ctx).material).toBeNull();
    expect(() => validateProposal(proposal(), ctx)).toThrow();
  });
});
describe("ограниченный серверный адаптер", () => {
  it("без ключа не вызывает провайдера и не мешает ручному редактору", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    await expect(callAssistant(context())).rejects.toThrow(); expect(fetch).not.toHaveBeenCalled();
  });
  it("не повторяет 429 и не раскрывает ответ провайдера", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-test-key");
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: { message: "SECRET-SHOULD-NOT-LEAK", type: "rate_limit_error", code: "insufficient_quota" } }), { status: 429, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    try { await callAssistant(context()); expect.fail("должен быть отказ"); } catch (e) {
      expect(String(e)).not.toContain("SECRET-SHOULD-NOT-LEAK");
    }
    expect(fetch).toHaveBeenCalledOnce();
  });
});
