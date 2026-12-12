import { SaveAbort, isRevisionConflict, problem } from "./util";

export type MaterialMessage = { tone: "error" | "warn"; title: string; text: string };

/** A conflict while flushing the brief needs the same non-destructive refresh
 * as a conflict from PUT material. Neither has discarded the local draft. */
export function describeMaterialError(err: unknown): MaterialMessage {
  if (err instanceof SaveAbort) {
    if (isRevisionConflict(err.cause)) {
      return { tone: "warn", title: "Кампанию изменили в другом окне",
        text: "Перед сохранением материала возник конфликт версии брифа. Ваш текст на месте. Обновите данные, оставив свой текст." };
    }
    return { tone: "error", title: "Не отправлено", text: "Сначала не удалось сохранить бриф: " + problem(err.cause).message + " Текст материала остался на экране." };
  }
  if (isRevisionConflict(err)) return { tone: "warn", title: "Кампанию изменили в другом окне", text: "Материал не сохранён, ваш текст на месте. Обновите данные, оставив свой текст, и повторите сохранение." };
  const p = problem(err);
  if (p.status === 503) return { tone: "warn", title: "Сервис временно недоступен", text: p.message + " Текст на месте — повторите позже." };
  return { tone: "error", title: "Сервер отклонил материал", text: p.message };
}
