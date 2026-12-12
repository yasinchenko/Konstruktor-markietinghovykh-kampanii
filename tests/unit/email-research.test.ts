import { describe, expect, it } from "vitest";
import { sourcedResearch } from "../../artifacts/api-server/src/assistant/company-research";
import { emailBodySchema } from "../../artifacts/api-server/src/assistant/email-copy";
import { mechanicsFindings, requireNoErrors } from "../../artifacts/api-server/src/workspace/plan-policy";

const body = "В магазине действует предложение для покупателей: можно выбрать подходящие товары и познакомиться с условиями акции.\n\nВыберите товары, которые вам нужны, и подготовьте заказ с учётом условий предложения.\n\nПри оформлении заказа проверьте его состав и воспользуйтесь предложением магазина.";
describe("Email и сведения об организации", () => {
  it("принимает три содержательных абзаца длиной 200–500 символов", () => {
    expect(body.length).toBeGreaterThanOrEqual(200);
    expect(emailBodySchema.safeParse(body).success).toBe(true);
  });
  it.each(["Короткий текст", "А".repeat(501), "А".repeat(250), "А".repeat(110) + "\n\n" + "Б".repeat(110), "А".repeat(220) + "\n\n \n\n"])("не принимает нарушение структуры %#", text => {
    expect(emailBodySchema.safeParse(text).success).toBe(false);
  });
  it("принимает только ссылки из фактических метаданных поиска", () => {
    const source = { title: "О компании", url: "https://example.com/about" };
    const result = sourcedResearch({ status: "found", website: source.url,
      facts: [{ statement: "Магазин книг", source_url: source.url }] }, [source]);
    expect(result.website).toBe(source.url);
    expect(result.facts).toHaveLength(1);
    expect(result.sources).toEqual([source]);
    expect(sourcedResearch({ status: "found", website: "https://guessed.example.com/",
      facts: [{ statement: "Выдуманный факт", source_url: "https://guessed.example.com/" }] }, [source]))
      .toMatchObject({ website: null, facts: [] });
  });
  it.each(["https://127.0.0.1/", "https://[::1]/", "https://metadata.internal/", "http://example.com/", "https://user:password@example.com/"])("отклоняет небезопасный адрес %s", url => {
    expect(sourcedResearch({ status: "found", website: url, facts: [{ statement: "Факт", source_url: url }] },
      [{ title: "Источник", url }])).toMatchObject({ website: null, facts: [], sources: [] });
  });
  it("не выбирает произвольную компанию при неоднозначном названии", () => {
    expect(sourcedResearch({ status: "ambiguous", website: "https://example.com/", facts: [] },
      [{ title: "Источник", url: "https://example.com/" }])).toMatchObject({ status: "ambiguous", website: null, sources: [] });
  });
  it("ошибка механик содержит конкретную причину, а не ссылку на невидимые замечания", () => {
    const findings = mechanicsFindings({ direct: { kind: "individual", common_value: "", prefix: "русский", suffix_len: 8 }, wheel: null });
    expect(findings).toHaveLength(1);
    expect(() => requireNoErrors(findings)).toThrow(/Префикс/);
    expect(() => requireNoErrors(findings)).not.toThrow(/Исправьте замечания/);
  });
});
