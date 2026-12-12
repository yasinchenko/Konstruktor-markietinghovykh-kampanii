import { describe, expect, it } from "vitest";
import { assertRevision } from "../../artifacts/api-server/src/campaign/campaign.policy";

describe("контроль версии черновика", () => {
  it("принимает точную текущую версию", () => {
    expect(() => assertRevision("3", 3)).not.toThrow();
    expect(() => assertRevision('"3"', 3)).not.toThrow();
  });

  it("отклоняет устаревшую версию с актуальным номером", () => {
    try {
      assertRevision("2", 3);
      throw new Error("Конфликт не обнаружен");
    } catch (error) {
      const fault = error as { getStatus: () => number; getResponse: () => unknown };
      expect(fault.getStatus()).toBe(409);
      expect(fault.getResponse()).toMatchObject({ revision: 3 });
    }
  });

  it.each([undefined, "", "*", "0", "-1", "2x", "W/\"2\""])("отклоняет недопустимый If-Match %s", header => {
    expect(() => assertRevision(header, 2)).toThrow();
  });
});
