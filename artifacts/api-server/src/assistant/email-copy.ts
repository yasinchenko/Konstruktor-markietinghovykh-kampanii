import { z } from "zod";

export const EMAIL_COPY_RULES = `Основной текст Email (body) — от 200 до 500 символов суммарно, минимум три содержательных абзаца.
Разделяй абзацы пустой строкой. Первый объясняет, что происходит и в чём предложение,
второй — какое действие требуется получателю, третий — как его выполнить: понятные шаги,
известная ссылка/кнопка/промокод или способ участия из брифа. Не печатай сами вопросы
«Что происходит?», «Что нужно сделать?» и «Как это сделать?». Не заменяй повествование заголовками.
Не выдумывай способ участия, сайт, размер скидки или условия. Если они неизвестны, задай вопрос.
Тема, прехедер, заголовок и подпись кнопки не входят в эти 200–500 символов.`;

// JSON-Schema-compatible pattern: at least three non-empty paragraphs.
export const emailProviderBodySchema = z.string().min(200).max(500);
export const emailBodySchema = emailProviderBodySchema
  .regex(/\S[\s\S]*\n[ \t]*\n[ \t]*\S[\s\S]*\n[ \t]*\n[ \t]*\S/);
export const validEmailCopy = (body: string) => emailBodySchema.safeParse(body).success;
