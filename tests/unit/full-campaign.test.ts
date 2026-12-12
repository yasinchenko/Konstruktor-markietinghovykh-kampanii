import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { ActCampaignWorkspaceBody } from "../../lib/api-zod/src";
import type { campaign } from "../../lib/db/src";
import { briefBasis, isFresh, planFindings, strictInput, type Plan, type ProposalRow } from "../../artifacts/api-server/src/workspace/plan-policy";
import { allocateCode } from "../../artifacts/api-server/src/workspace/release.service";
import { pickSector } from "../../artifacts/api-server/src/workspace/game.controller";
import { fullPlanContext, generationSchema, redactForAi } from "../../artifacts/api-server/src/workspace/plan-jobs";
import { csvCell, resultsCsv } from "../../artifacts/api-server/src/workspace/results.service";
import { MAX_IMAGE_BYTES, validateImage } from "../../artifacts/api-server/src/workspace/assets.controller";
import { renderEmail, emptyMaterial } from "../../artifacts/api-server/src/content/material";
import { MAX_CSV_BYTES, parseAudienceCsv } from "../../artifacts/api-server/src/audience/csv";

const c = {
  id: randomUUID(), owner_id: randomUUID(), organization_name: "Чайная лавка", goal: "Привлечь внимание", emotion: "care", offer: "", terms: "",
  starts_at: null, ends_at: null, use_email: true, use_sms: false, use_game: false, use_promo: false,
} as campaign;
const good: Plan = {
  concept: "Предложение", appeal: "Забота", rationale: "Помочь выбрать", offer: "", terms: "",
  channels: ["email"], email: { ...emptyMaterial, subject: "Тема", body: "Текст" }, sms: null,
  cascade: [{ id: "first", channel: "email", delay_hours: 0, condition: "Запуск", external_event: "" }],
  mechanics: { direct: null, wheel: null }, assumptions: [], questions: [],
};
const clone = () => structuredClone(good);
function status(fn: () => unknown) {
  try { fn(); } catch (e) { return e && typeof e === "object" && "getStatus" in e ? (e.getStatus as () => number)() : 0; }
  return 200;
}

describe("полный проект кампании", () => {
  it.each(["concept", "email", "mechanics"] as const)("отклоняет бренд платформы в %s", field => {
    const plan = clone();
    if (field === "concept") plan.concept = "Акция CampoView";
    if (field === "email") plan.email!.subject = "Campo View приглашает";
    if (field === "mechanics") plan.mechanics.wheel = { title: "КампоВью", description: "", max_attempts: 1,
      sectors: [{ label: "A", prize: null, weight: 5000, color: "#24565A", rule: null },
        { label: "B", prize: null, weight: 5000, color: "#24565A", rule: null }] };
    expect(planFindings(plan, briefBasis(c)).some(f => f.field === "brand" && f.severity === "error")).toBe(true);
  });
  it("сохраняет совместимость снимка без организации с пустым именем, но не с новым брендом", () => {
    const { organization_name: _oldField, ...legacy } = briefBasis(c);
    const p = { brief_snapshot: legacy, applied_snapshot: null } as ProposalRow;
    expect(isFresh(p, { ...c, organization_name: "" })).toBe(true);
    expect(isFresh(p, c)).toBe(false);
  });
  it("проверяет согласованный проект и ловит рассогласование каскада/канала", () => {
    expect(planFindings(good, briefBasis(c))).toEqual([]);
    const bad = clone(); bad.cascade[0].channel = "sms";
    expect(planFindings(bad, briefBasis(c)).some(f => f.severity === "error")).toBe(true);
  });
  it("не разрешает неизвестные поля даже глубоко в структуре", () => {
    expect(status(() => strictInput(ActCampaignWorkspaceBody.strict(), {
      action: "edit", request_id: randomUUID(), proposal_id: randomUUID(),
      plan: { ...good, email: { ...good.email, html: "<script>alert(1)</script>" } },
    }))).toBe(422);
  });
  it("не подменяет подтверждённый оффер и явно обозначает новые условия", () => {
    const plan = clone(); plan.offer = "Скидка 20%"; plan.email!.body = "Скидка 20%"; plan.assumptions = ["Оффер предложен"];
    expect(planFindings(plan, { ...briefBasis(c), offer: "Скидка 10%" }).some(f => f.field === "offer" && f.severity === "error")).toBe(true);
    expect(planFindings(plan, briefBasis(c)).some(f => f.field === "assumptions" && f.severity === "warning")).toBe(true);
  });
  it("не считает навигацию/импорт/claim изменением основы, но замечает бриф", () => {
    const p = { brief_snapshot: briefBasis(c), applied_snapshot: null } as ProposalRow;
    expect(isFresh(p, { ...c, revision: 97, step: 6, owner_id: randomUUID() })).toBe(true);
    expect(isFresh(p, { ...c, offer: "Другой оффер" })).toBe(false);
    expect(isFresh(p, { ...c, organization_name: "Другой магазин" })).toBe(false);
  });
  it("передаёт ИИ только белый список и маскирует случайные контакты", () => {
    const raw = { ...c, identity: "PRIVATE", game_token: "GAME-SECRET", secret_hash: "HASH-SECRET" };
    const serialized = JSON.stringify(fullPlanContext(raw, "Позвони +7 (999) 123-45-67 или test@example.org", null));
    for (const hidden of [raw.id, raw.owner_id, "PRIVATE", "GAME-SECRET", "HASH-SECRET", "test@example.org", "123-45-67"]) {
      expect(serialized).not.toContain(hidden);
    }
    expect(redactForAi("cvk_abcdefghijklmnopqrstuvwxyz")).toContain("СКРЫТ");
    expect(serialized).toContain(c.organization_name);
  });
});

describe("колесо и выдача", () => {
  const sectors = [{ weight: 0, name: "zero" }, { weight: 5000, name: "A" }, { weight: 5000, name: "B" }];
  it("покрывает границы без выбора нулевого сектора", () => {
    expect(pickSector(sectors, 0).name).toBe("A");
    expect(pickSector(sectors, 4999).name).toBe("A");
    expect(pickSector(sectors, 5000).name).toBe("B");
    expect(pickSector(sectors, 9999).name).toBe("B");
  });
  it("отклоняет неправильные веса/диапазон", () => {
    expect(status(() => pickSector([{ weight: 10000 }], 0))).toBe(422);
    expect(status(() => pickSector([{ weight: 10001 }, { weight: -1 }], 0))).toBe(422);
    expect(status(() => pickSector(sectors, 10000))).toBe(422);
  });
  it("создаёт уникальные коды и имеет конечный предел разрешения коллизий", () => {
    const used = new Set<string>();
    const rule = { prefix: "CV-", suffix_len: 10 };
    const codes = Array.from({ length: 1000 }, () => allocateCode(rule, used));
    expect(new Set(codes).size).toBe(1000);
    expect(codes.every(c => /^CV-[A-Z2-9]{10}$/.test(c))).toBe(true);
    expect(status(() => allocateCode({ prefix: "", suffix_len: 6 }, new Set(["AAAAAA"]), n => new Uint8Array(n)))).toBe(409);
  });
});

describe("изображения, HTML и CSV", () => {
  it("различает допустимый по размеру, но некорректный CSV и превышение ровно на байт", () => {
    expect(MAX_CSV_BYTES).toBe(5_000_000);
    const boundary = Buffer.alloc(MAX_CSV_BYTES, 120);
    boundary.write('"a"x');
    expect(status(() => parseAudienceCsv(boundary))).toBe(422);
    expect(status(() => parseAudienceCsv(Buffer.alloc(MAX_CSV_BYTES + 1)))).toBe(413);
  });
  // A valid static 1x1 PNG, not an extension-based assertion.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=", "base64");
  it("проверяет декодирование и точный предел 5 МБ", async () => {
    expect(MAX_IMAGE_BYTES).toBe(5_000_000);
    // Valid JPEG bytes generated through the same runtime dependency, padded to test input size.
    const sharp = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url))("sharp");
    const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
    const boundary = Buffer.alloc(MAX_IMAGE_BYTES); jpeg.copy(boundary);
    expect((await validateImage(boundary)).mime).toBe("image/jpeg");
    await expect(validateImage(Buffer.alloc(MAX_IMAGE_BYTES + 1))).rejects.toMatchObject({ status: 413 });
    await expect(validateImage(Buffer.from("<svg onload='alert(1)'/>"))).rejects.toMatchObject({ status: 422 });
    await expect(validateImage(png.subarray(0, 20))).rejects.toMatchObject({ status: 422 });
  });
  it("экранирует текст/атрибуты и добавляет только явно переданное изображение", () => {
    const html = renderEmail({ ...emptyMaterial, subject: "<script>", body: "<img onerror='x'>" }, true, "data:image/png;base64,AA==");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;img");
    expect(html).toContain('src="data:image/png;base64,AA=="');
  });
  it("кодирует формулы CSV и сохраняет обычные строковые ID", () => {
    expect(csvCell("00027")).toBe('"00027"');
    expect(csvCell("=1+2")).toBe(`"'=1+2"`);
    expect(csvCell('a"b')).toBe('"a""b"');
    const csv = resultsCsv({
      campaign_number: 1, revision: 1, selected_proposal_id: null, common_code: null, next_cursor: null, total: 1,
      results: [{ id: randomUUID(), external_id: "=1+2", segment: "all", game_url: "", direct_code: "-SALE", attempts: [], email: null, sms: null }],
    });
    expect(csv).toContain("direct_code_encoding");
    expect(csv).toContain(`"'-SALE","apostrophe-prefix"`);
  });
  it("фиксирует подтверждённую экономику уже в схеме генерации, не передавая случайный контакт", () => {
    const basis = briefBasis({ ...c, offer: "Скидка 10%", terms: "От 1000 рублей" });
    const schema = generationSchema(basis);
    const valid = { ...good, offer: basis.offer, terms: basis.terms, email: { ...good.email!,
      body: "В магазине действует предложение для покупателей: можно выбрать подходящие товары и познакомиться с условиями акции.\n\nВыберите товары, которые вам нужны, и подготовьте заказ с учётом условий предложения.\n\nПри оформлении заказа проверьте его состав и воспользуйтесь предложением магазина." } };
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, terms: basis.terms + ". Только сегодня" }).success).toBe(false);
    expect(schema.safeParse({ ...valid, offer: "Скидка 20%" }).success).toBe(false);
    const contact = generationSchema({ ...basis, terms: "Контакт example@example.invalid" }).shape.terms;
    expect(contact.safeParse("Контакт example@example.invalid").success).toBe(false);
    expect(contact.safeParse("Контакт [EMAIL СКРЫТ]").success).toBe(true);
  });
});
