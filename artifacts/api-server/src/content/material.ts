import { problem } from "../common/problem";

export type MaterialFields = {
  subject: string; preheader: string; headline: string; body: string;
  cta_label: string; cta_url: string; accent: string;
};
export type Channel = "email" | "sms";
type Modules = { use_email: boolean; use_sms: boolean; use_promo: boolean; use_game: boolean };
const textFields = ["subject", "preheader", "headline", "body", "cta_label", "cta_url"] as const;
export const emptyMaterial: MaterialFields = {
  subject: "", preheader: "", headline: "", body: "", cta_label: "", cta_url: "", accent: "#24565A",
};
const samples = { promo_code: "TEST-PROMO-CODE", game_url: "https://example.invalid/test-game" };

export function assertChannel(channel: string): asserts channel is Channel {
  if (channel !== "email" && channel !== "sms") problem(422, "INVALID_CHANNEL", "Выберите Email или SMS.", { field: "channel" });
}
export function enabled(channel: Channel, flags: Modules) {
  if (!(channel === "email" ? flags.use_email : flags.use_sms)) {
    problem(422, "CHANNEL_DISABLED", "Этот канал выключен. Выберите его в «Модулях», если он нужен.", { field: "channel" });
  }
}
export function validateMaterial(fields: MaterialFields, channel: Channel, flags: Modules) {
  enabled(channel, flags);
  for (const key of textFields) {
    const text = fields[key];
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || (key !== "body" && /[\r\n\t]/.test(text))) {
      problem(422, "INVALID_TEXT", "Удалите управляющие символы из поля.", { field: key });
    }
    if (channel === "sms" && key !== "body" && text !== "") {
      problem(422, "EMAIL_FIELD_IN_SMS", "Для SMS используется только текст сообщения.", { field: key });
    }
    // No expressions, arbitrary interpolation or partially understood tokens.
    const rest = text.replace(/\{\{(promo_code|game_url)\}\}/g, (_match, variable: keyof typeof samples) => {
      if (!(variable === "promo_code" ? flags.use_promo : flags.use_game)) {
        problem(422, "VARIABLE_MODULE_DISABLED",
          variable === "promo_code"
            ? "Переменная {{promo_code}} требует включённого модуля промокодов. Удалите её или выберите модуль."
            : "Переменная {{game_url}} требует включённой игры. Удалите её или выберите модуль.",
          { field: key });
      }
      return "";
    });
    if (/[{}]/.test(rest)) {
      problem(422, "UNKNOWN_VARIABLE", "Фигурные скобки допустимы только в {{promo_code}} и {{game_url}}, без пробелов внутри.", { field: key });
    }
  }
  if (channel === "email") {
    if (!!fields.cta_label !== !!fields.cta_url) {
      problem(422, "INCOMPLETE_CTA", "Заполните и подпись, и ссылку кнопки — либо оставьте оба поля пустыми.",
        { field: fields.cta_label ? "cta_url" : "cta_label" });
    }
    if (fields.cta_url && fields.cta_url !== "{{game_url}}") validateLink(fields.cta_url);
  }
}

export function validateLink(value: string) {
  let safe = false;
  try {
    const url = new URL(value);
    safe = /^https:\/\//i.test(value) && url.protocol === "https:" && !!url.hostname &&
      !url.username && !url.password && !/[\s\\{}]/u.test(value) && !/[\x00-\x1f\x7f]/.test(value);
  } catch { /* report the same field error, not a parser exception */ }
  if (!safe) problem(422, "UNSAFE_URL", "Используйте полную HTTPS-ссылку без пробелов и логина либо {{game_url}} целиком.", { field: "cta_url" });
}

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
export function testSubstitutions(fields: MaterialFields): MaterialFields {
  return Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key, key === "accent" ? value : value.replace(/\{\{(promo_code|game_url)\}\}/g, (_m, v: keyof typeof samples) => samples[v]),
  ])) as MaterialFields;
}

/** Only validated fields enter this fixed template; text is never interpreted as markup. */
export function renderEmail(fields: MaterialFields, testOnly = false, imageSrc?: string) {
  const esc = escapeHtml;
  const buttonStyle = `display:inline-block;padding:14px 24px;border-radius:6px;background:${fields.accent};color:#fff;text-decoration:none;overflow-wrap:anywhere`;
  const button = !fields.cta_url ? "" : testOnly
    ? `<span aria-disabled="true" style="${buttonStyle}">${esc(fields.cta_label)}</span>`
    : `<a href="${esc(fields.cta_url)}" style="${buttonStyle}">${esc(fields.cta_label)}</a>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: cid:; base-uri 'none'; form-action 'none'">
<title>${esc(fields.subject)}</title></head><body style="margin:0;background:#f4f3ef;color:#172c2b;font:16px/1.6 Arial,sans-serif;overflow-wrap:anywhere">
${testOnly ? '<div style="padding:12px;text-align:center;background:#fff1c4;font-size:12px">ТЕСТОВЫЙ ПРЕДПРОСМОТР · подстановки вымышлены · кнопка неактивна</div>' : ""}
<div style="display:none;max-height:0;overflow:hidden">${esc(fields.preheader)}</div>
<table role="presentation" style="width:100%;border-collapse:collapse"><tr><td style="padding:24px 12px"><table role="presentation" style="width:100%;max-width:600px;margin:auto;background:#fff;border-top:5px solid ${fields.accent};border-collapse:collapse"><tr><td style="padding:28px;word-break:break-word">
${fields.headline ? `<h1 style="font-size:26px;line-height:1.25;margin:0 0 20px">${esc(fields.headline)}</h1>` : ""}
${imageSrc ? `<img src="${esc(imageSrc)}" alt="" style="display:block;max-width:100%;height:auto;margin:0 0 20px">` : ""}
<div style="white-space:pre-wrap;margin-bottom:24px">${esc(fields.body)}</div>${button}
</td></tr></table></td></tr></table></body></html>`;
}

export function buildPreview(fields: MaterialFields, channel: Channel, source: string, imageSrc?: string) {
  const sample = testSubstitutions(fields);
  const warnings: string[] = [];
  if (!fields.body.trim()) warnings.push("Текст пока пуст: это незавершённый черновик.");
  if (channel === "email" && !fields.subject.trim()) warnings.push("Перед выпуском письму понадобится тема.");
  if (textFields.some(key => fields[key].includes("{{promo_code}}"))) warnings.push("TEST-PROMO-CODE — вымышленный код, не реальная выдача.");
  if (textFields.some(key => fields[key].includes("{{game_url}}"))) warnings.push("example.invalid/test-game — тестовая заглушка, не персональная ссылка. Настройка игры ещё предстоит.");
  return { test_only: true as const, source_segment_id: source,
    subject: channel === "email" ? sample.subject : null,
    html: channel === "email" ? renderEmail(sample, true, imageSrc) : null,
    sms: channel === "sms" ? sample.body : null, warnings };
}
