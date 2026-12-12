import { describe, expect, it } from "vitest";
import { buildPreview, emptyMaterial, escapeHtml, renderEmail, validateLink, validateMaterial } from "../../artifacts/api-server/src/content/material";

const flags = { use_email: true, use_sms: true, use_promo: true, use_game: true };
describe("безопасный ручной материал", () => {
  it.each(["javascript:alert(1)", "data:text/html,test", "http://example.com", "//example.com",
    "https:example.com", " https://example.com", "https://u:p@example.com", "https://example.com/a b",
    "https://example.com\\@evil.com", "https://example.com/\n", "https://example.com/{{game_url}}",
    "{{promo_code}}", "https://example.com/\u0000"])("отклоняет небезопасную ссылку %s", url => {
    expect(() => validateLink(url)).toThrow();
  });
  it.each(["https://example.com", "HTTPS://EXAMPLE.COM/a?b=1&c=2#anchor"])("принимает HTTPS %s", url => {
    expect(() => validateLink(url)).not.toThrow();
  });
  it.each(["{{name}}", "{{ promo_code }}", "{{promo_code}", "{{{promo_code}}}", "{{game_url", "{oops}", "value }}"])("не понимает переменную частично: %s", body => {
    expect(() => validateMaterial({ ...emptyMaterial, body }, "email", flags)).toThrow();
  });
  it("не включает несовместимые модули автоматически", () => {
    expect(() => validateMaterial({ ...emptyMaterial, body: "{{promo_code}}" }, "email", { ...flags, use_promo: false })).toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, body: "{{game_url}}" }, "sms", { ...flags, use_game: false })).toThrow();
    expect(() => validateMaterial(emptyMaterial, "sms", { ...flags, use_sms: false })).toThrow();
  });
  it("разрешает черновик и только целую переменную ссылки игры", () => {
    expect(() => validateMaterial(emptyMaterial, "email", flags)).not.toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, cta_url: "{{game_url}}", cta_label: "Тест" }, "email", flags)).not.toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, cta_url: "{{game_url}}" }, "email", flags)).toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, subject: "Тема" }, "sms", flags)).toThrow();
  });
  it("экранирует каждый пользовательский текст и атрибут, не делает HTML из body", () => {
    const fields = { ...emptyMaterial, subject: '<script>alert("subject")</script>', preheader: '<img src=x onerror=alert(1)>',
      headline: "A & B", body: "<a href='javascript:test'>Текст</a>\nНовая строка",
      cta_url: "https://example.com/?a=1&b=2", cta_label: '<img src=x onerror=alert(2)>' };
    validateMaterial(fields, "email", flags);
    const html = renderEmail(fields);
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&lt;img");
    expect(html).toContain("A &amp; B");
    expect(html).toContain('href="https://example.com/?a=1&amp;b=2"');
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
  it("предпросмотр только тестовый, без активной кнопки и внешних ресурсов", () => {
    const f = { ...emptyMaterial, subject: "{{promo_code}}", body: "{{promo_code}} → {{game_url}}",
      cta_label: "Открыть {{promo_code}}", cta_url: "{{game_url}}" };
    const p = buildPreview(f, "email", "all");
    expect(p).toMatchObject({ test_only: true, subject: "TEST-PROMO-CODE", sms: null });
    expect(p.html).toContain("https://example.invalid/test-game");
    expect(p.html).not.toMatch(/href=|src=/);
    expect(p.html).toContain("ТЕСТОВЫЙ ПРЕДПРОСМОТР");
    expect(p.warnings).toHaveLength(2);
    expect(buildPreview({ ...emptyMaterial, body: "{{promo_code}}" }, "sms", "all").sms).toBe("TEST-PROMO-CODE");
    expect(buildPreview(emptyMaterial, "email", "all").warnings).toHaveLength(2);
    expect(f.subject).toBe("{{promo_code}}");
  });
  it("отклоняет управляющие символы до записи PostgreSQL", () => {
    expect(() => validateMaterial({ ...emptyMaterial, body: "NUL\u0000" }, "email", flags)).toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, subject: "Тема\r\nHeader" }, "email", flags)).toThrow();
    expect(() => validateMaterial({ ...emptyMaterial, body: "Строка\r\n\tТекст" }, "email", flags)).not.toThrow();
  });
});
