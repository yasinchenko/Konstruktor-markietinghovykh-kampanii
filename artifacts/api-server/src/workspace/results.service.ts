import { db, Prisma, type campaign } from "@workspace/db";
import { zipSync, strToU8 } from "fflate";
import { assertAccess } from "../campaign/campaign.policy";
import { digest, GUEST_COOKIE, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";
import { renderEmail, type MaterialFields } from "../content/material";
import { materialFields } from "./release.service";
import type { Tx } from "./plan-policy";

export async function readableCampaign(tx: Tx, id: string, req: ApiRequest) {
  const c = await tx.campaign.findUnique({ where: { id } });
  const key = req.get("x-api-key");
  if (key !== undefined) {
    if (!key || key.length > 200 || !c || c.status === "draft" ||
      !await tx.api_key.findFirst({ where: { campaign_id: id, secret_hash: digest(key), revoked_at: null } })) {
      problem(404, "NOT_FOUND", "Кампания не найдена.");
    }
  } else assertAccess(c, req.actor, req.cookies?.[GUEST_COOKIE]);
  if (c.status === "draft") problem(409, "RELEASE_REQUIRED", "Сначала выпустите кампанию. Предпросмотр черновика доступен в редакторе.");
  return c;
}

export function substitute(fields: MaterialFields, values: { promo_code: string | null; game_url: string | null }): MaterialFields {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k === "accent" ? v :
    v.replace(/\{\{(promo_code|game_url)\}\}/g, (match, name: keyof typeof values) => values[name] ?? match)])) as MaterialFields;
}
export function gameUrl(c: campaign, token: string | null) {
  if (!token) return null;
  const edition = c.release_edition as { origin?: string } | null;
  if (!edition?.origin) problem(500, "EDITION_MISSING", "Нет сохранённого адреса выпуска.");
  return `${edition.origin}/game/${encodeURIComponent(token)}`;
}
export function imageUri(asset: { mime: string; data: Uint8Array }) {
  return `data:${asset.mime};base64,${Buffer.from(asset.data).toString("base64")}`;
}

export async function resultPage(tx: Tx, c: campaign, options: { cursor?: string; limit: number; external_id?: string }, includeTexts = true) {
  const where = { campaign_id: c.id, ...(options.external_id !== undefined ? { external_id: options.external_id } : {}) };
  const rows = await tx.participant.findMany({
    where: { ...where, ...(options.cursor ? { id: { gt: options.cursor } } : {}) }, orderBy: { id: "asc" },
    take: options.limit + 1,
  });
  const hasMore = rows.length > options.limit;
  if (hasMore) rows.pop();
  // Flat campaign-scoped reads avoid Prisma's enormous OR predicates for
  // composite relation includes at 10,000 participants.
  const ids = rows.map(p => p.id);
  const spins = ids.length ? await tx.spin.findMany({ where: { campaign_id: c.id, participant_id: { in: ids } }, orderBy: { number: "asc" } }) : [];
  const codes = ids.length ? await tx.personal_code.findMany({ where: { campaign_id: c.id, participant_id: { in: ids } },
    select: { participant_id: true, spin_id: true, value: true } }) : [];
  const segments = await tx.segment.findMany({ where: { campaign_id: c.id }, select: { id: true, key: true } });
  const sectors = await tx.sector.findMany({ where: { campaign_id: c.id } });
  const directCodes = new Map(codes.filter(x => x.spin_id === null).map(x => [x.participant_id, x.value]));
  const prizeCodes = new Map(codes.filter(x => x.spin_id !== null).map(x => [x.spin_id!, x.value]));
  const spinGroups = new Map<string, typeof spins>();
  for (const spin of spins) {
    const group = spinGroups.get(spin.participant_id) ?? [];
    group.push(spin); spinGroups.set(spin.participant_id, group);
  }
  const materials = includeTexts ? await tx.material.findMany({ where: { campaign_id: c.id } }) : [];
  const all = includeTexts ? await tx.segment.findFirst({ where: { campaign_id: c.id, key: "all" } }) : null;
  const rules = await tx.promo_rule.findMany({ where: { campaign_id: c.id } });
  const direct = rules.find(r => r.sector_id === null);
  const results = rows.map(p => {
    const values = { promo_code: direct?.kind === "common" ? direct.common_value : directCodes.get(p.id) ?? null,
      game_url: gameUrl(c, p.game_token) };
    const text = (channel: "email" | "sms") => {
      if (!(channel === "email" ? c.use_email : c.use_sms)) return null;
      const m = materials.find(m => m.segment_id === p.segment_id && m.channel === channel) ??
        materials.find(m => m.segment_id === all?.id && m.channel === channel);
      if (!m) return null;
      const fields = substitute(materialFields(m), values);
      // Do not repeat a 5 MB common image in each row of a 100-row API response.
      // The cid names the same UUID as the image in the ZIP package.
      return channel === "sms" ? fields.body : renderEmail(fields, false, m.asset_id ? `cid:${m.asset_id}` : undefined);
    };
    return {
      id: p.id, external_id: p.external_id, segment: segments.find(s => s.id === p.segment_id)!.key, game_url: values.game_url, direct_code: values.promo_code,
      attempts: (spinGroups.get(p.id) ?? []).map(s => ({ id: s.id, number: s.number, sector_id: s.sector_id, sector: sectors.find(x => x.id === s.sector_id)!.label,
        prize: sectors.find(x => x.id === s.sector_id)!.prize,
        code: prizeCodes.get(s.id) ?? rules.find(r => r.sector_id === s.sector_id && r.kind === "common")?.common_value ?? null,
        created_at: s.created_at.toISOString() })),
      email: includeTexts ? text("email") : null, sms: includeTexts ? text("sms") : null,
    };
  });
  return {
    campaign_number: c.campaign_number, revision: c.revision, selected_proposal_id: c.selected_proposal_id,
    common_code: direct?.kind === "common" ? direct.common_value : null, results,
    next_cursor: hasMore ? rows.at(-1)!.id : null,
    total: await tx.participant.count({ where }),
  };
}

// CSV cannot be both spreadsheet-executable and injection-safe. Explicit encoding
// metadata allows an importer to recover an ID byte-for-byte without guessing.
export const formulaLike = (s: string) => /^[\s]*[=+\-@\t\r]/u.test(s);
export function csvCell(value: string) {
  const safe = formulaLike(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function resultsCsv(page: Awaited<ReturnType<typeof resultPage>>) {
  const header = ["id", "external_id", "external_id_encoding", "segment", "game_url", "direct_code", "direct_code_encoding", "attempts_json"];
  return "\uFEFF" + [header.join(","), ...page.results.map(r => [
    r.id, r.external_id, formulaLike(r.external_id) ? "apostrophe-prefix" : "literal", r.segment,
    r.game_url ?? "", r.direct_code ?? "", r.direct_code && formulaLike(r.direct_code) ? "apostrophe-prefix" : "literal", JSON.stringify(r.attempts),
  ].map(csvCell).join(","))].join("\r\n") + "\r\n";
}

export async function exportFile(id: string, req: ApiRequest, format: string) {
  return db.$transaction(async tx => {
    const c = await readableCampaign(tx, id, req);
    const page = await resultPage(tx, c, { limit: 10000 }, false);
    const csv = resultsCsv(page);
    const base = `campoview-${c.campaign_number}`;
    const directRule = await tx.promo_rule.findFirst({ where: { campaign_id: id, sector_id: null } });
    const personal = c.use_game || directRule?.kind === "individual";
    if (format === "csv" && !personal) problem(422, "NO_PERSONAL_DATA", "Персональных кодов и игровых ссылок нет. Выгрузка аудитории не требуется — используйте общие материалы кампании.");
    if (format === "csv") return { bytes: Buffer.from(csv), mime: "text/csv; charset=utf-8", filename: `${base}.csv` };
    const edition = c.release_edition as Prisma.JsonObject | null;
    if (!edition) problem(500, "EDITION_MISSING", "Снимок выпуска недоступен.");
    const manifest = { campaign_number: c.campaign_number, revision: c.revision, status: c.status,
      selected_proposal_id: c.selected_proposal_id, starts_at: c.starts_at, ends_at: c.ends_at,
      ...edition, assignments: personal ? page : null };
    if (format === "json") return { bytes: Buffer.from(JSON.stringify(manifest, null, 2)), mime: "application/json", filename: `${base}.json` };
    const materials = await tx.material.findMany({ where: { campaign_id: id }, include: { segment: true }, orderBy: { segment: { key: "asc" } } });
    const assets = await tx.asset.findMany({ where: { campaign_id: id } });
    const direct = await tx.promo_rule.findFirst({ where: { campaign_id: id, sector_id: null, kind: "common" } });
    const files: Record<string, Uint8Array> = { "campaign.json": strToU8(JSON.stringify(manifest, null, 2)),
      ...(personal ? { "audience.csv": strToU8(csv) } : {}) };
    const html: { key: string; text: string }[] = [], sms: string[] = [];
    for (const m of materials) {
      if (!(m.channel === "email" ? c.use_email : c.use_sms)) continue;
      const fields = substitute(materialFields(m), { promo_code: direct?.common_value ?? null, game_url: null });
      if (m.channel === "sms") {
        files[`materials/${m.segment.key}/sms.txt`] = strToU8(fields.body);
        sms.push(`[${m.segment.key}]\n${fields.body}`);
      } else {
        const a = assets.find(a => a.id === m.asset_id);
        const name = a ? `${a.id}.${a.mime === "image/png" ? "png" : a.mime === "image/webp" ? "webp" : "jpg"}` : null;
        if (a && name) files[`images/${name}`] = a.data;
        files[`materials/${m.segment.key}/email.html`] = strToU8(renderEmail(fields, false, name ? `../../images/${name}` : undefined));
        html.push({ key: m.segment.key, text: renderEmail(fields, false, a ? imageUri(a) : undefined) });
      }
    }
    if (format === "html") {
      const selected = html.find(h => h.key === "all") ?? html[0];
      if (!selected) problem(422, "NO_EMAIL", "В этой кампании нет Email.");
      return { bytes: Buffer.from(selected.text), mime: "text/html; charset=utf-8", filename: `${base}-${selected.key}.html` };
    }
    if (format === "sms") {
      if (!sms.length) problem(422, "NO_SMS", "В этой кампании нет SMS.");
      return { bytes: Buffer.from(sms.join("\n\n")), mime: "text/plain; charset=utf-8", filename: `${base}-sms.txt` };
    }
    if (format !== "zip") problem(422, "INVALID_FORMAT", "Выберите CSV, HTML, SMS, JSON или ZIP.");
    files["README.txt"] = strToU8(`CampoView — кампания №${c.campaign_number}
Выпуск: ${c.released_at?.toISOString()}. Выбранная редакция: ${c.selected_proposal_id ?? "ручная"}.
ZIP получен из одного согласованного снимка БД. Повтор экспорта не создаёт назначения.
campaign.json содержит фактическую зафиксированную конфигурацию и описание каскада.
audience.csv создаётся только при наличии персональных кодов или игровых ссылок.
Строки и ID сгенерированы платформой по заданным объёмам сегментов. Присоедините их к получателям в своей CRM.
Для связи с CRM используйте external_id — это сгенерированный ID назначения, не ID из вашей базы; id — технический ID строки.
Клиентскую базу загружать в CampoView не нужно. Общий код без игры не требует выгрузки аудитории.
audience.csv: ID, сегмент, постоянная ссылка, прямой код и ВСЕ сохранённые игровые попытки.
external_id_encoding=apostrophe-prefix: удалите ровно один первый апостроф для восстановления исходного ID.
direct_code_encoding использует такое же правило для кода, начинающегося с символа формулы.
Это защита от CSV-формул. Сохраняйте ID строками; JSON/API содержат исходные ID без этой кодировки.
materials содержит шаблоны всех сегментов. При отсутствии своего материала используйте сегмент all.
{{promo_code}} — прямой код из CSV; {{game_url}} — ссылка из CSV. Призовой код находится в attempts_json.
Персональные данные и контакты здесь не хранятся. Отправка и события доставки/покупки настраиваются во внешней CRM.
Задержка в cascade считается от предыдущего шага; external_event описывает требуемое внешнее событие.
Проверка ИИ сопоставляет проект с брифом, но не подтверждает внешние факты. Допущения проверяет автор.
HTML отдельно — общий (либо первый) Email. Все сегменты и изображения находятся в ZIP.
Не меняйте расположение папок ZIP: относительные пути изображений должны сохраниться.
Игровые ссылки являются секретами доступа участника. Не публикуйте этот архив.
Сроки трактуются как [starts_at, ends_at); после остановки новая игра запрещена, история сохранена.
`);
    return { bytes: Buffer.from(zipSync(files, { level: 1 })), mime: "application/zip", filename: `${base}.zip` };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 60000, maxWait: 10000 });
}
