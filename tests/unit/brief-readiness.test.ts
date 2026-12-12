import { describe, expect, it } from "vitest";
import { assertCompleteBrief } from "../../artifacts/api-server/src/assistant/brief-readiness";
import { briefBlockReason } from "../../artifacts/campaign-studio/lib/brief-readiness";

const full = {
  title: "Чай", organization_name: "Чайная лавка", goal: "Вернуть клиентов", emotion: "care", offer: "Скидка 10%", terms: "Самовывоз",
  starts_at: "2026-12-01T10:00", ends_at: "2026-12-02T10:00",
};
const server = (brief: typeof full) => ({ ...brief,
  starts_at: brief.starts_at ? new Date(brief.starts_at) : null,
  ends_at: brief.ends_at ? new Date(brief.ends_at) : null,
});

describe("обязательный бриф перед любым запуском помощника", () => {
  it("разрешает заполненный бриф", () => {
    expect(briefBlockReason(full)).toBeNull();
    expect(() => assertCompleteBrief(server(full))).not.toThrow();
  });
  it.each(["title", "organization_name", "goal", "emotion", "offer", "terms", "starts_at", "ends_at"] as const)(
    "блокирует запуск без %s на клиенте и сервере", field => {
      const brief = { ...full, [field]: "" };
      expect(briefBlockReason(brief)).toBeTruthy();
      expect(() => assertCompleteBrief(server(brief))).toThrow();
    });
  it.each(["title", "organization_name", "goal", "offer", "terms"] as const)("отклоняет пробелы в %s", field => {
    const brief = { ...full, [field]: " \t\n " };
    expect(briefBlockReason(brief)).toBeTruthy();
    expect(() => assertCompleteBrief(server(brief))).toThrow();
  });
  it.each(["2026-12-01T10:00", "2026-11-30T10:00", "not-a-date"])("отклоняет недопустимое окончание %s", ends_at => {
    const brief = { ...full, ends_at };
    expect(briefBlockReason(brief)).toBeTruthy();
    expect(() => assertCompleteBrief(server(brief))).toThrow();
  });
});
