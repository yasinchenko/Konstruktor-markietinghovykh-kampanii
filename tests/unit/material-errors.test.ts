import { describe, expect, it } from "vitest";
import { describeMaterialError } from "../../artifacts/campaign-studio/lib/material-errors";
import { SaveAbort } from "../../artifacts/campaign-studio/lib/util";

describe("сохранность ручного контента при ошибках очереди", () => {
  const conflict = { status: 409, data: { code: "REVISION_CONFLICT", revision: 14, message: "Другая версия" } };
  it("предлагает неразрушающее обновление и при конфликте предварительного PATCH брифа", () => {
    const msg = describeMaterialError(new SaveAbort(conflict));
    expect(msg.tone).toBe("warn"); // the UI exposes refresh for warnings, not only direct PUT conflicts
    expect(msg.text).toContain("Обновите данные, оставив свой текст");
  });
  it.each([409, 412])("сохраняет путь обновления при прямом конфликте %s", status => {
    expect(describeMaterialError({ ...conflict, status }).tone).toBe("warn");
  });
  it("отличает сбой брифа от уже отправленного материала", () => {
    const msg = describeMaterialError(new SaveAbort({ status: 503, data: { message: "Тестовый отказ" } }));
    expect(msg).toMatchObject({ tone: "error", title: "Не отправлено" });
    expect(msg.text).toContain("Тестовый отказ");
  });
  it("не предлагает заменять readonly как конфликт версии", () => {
    expect(describeMaterialError({ status: 409, data: { code: "READ_ONLY", message: "Только просмотр" } }).tone).toBe("error");
  });
});
