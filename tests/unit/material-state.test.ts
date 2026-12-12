import { describe, expect, it, vi } from "vitest";
import type { MaterialInput } from "../../lib/api-client-react/src/generated/api.schemas";
import { guardedMaterialWrite, insertMaterialVariable, MaterialOverwriteCancelled, reconcileMaterials } from "../../artifacts/campaign-studio/lib/material-state";

const empty: MaterialInput = { subject: "", preheader: "", headline: "", body: "", cta_label: "", cta_url: "", accent: "#24565A" };
describe("конкурентное создание ручного варианта", () => {
  const k = "vip:email", local = { ...empty, subject: "Тема A", body: "Ручной текст A" }, remote = { ...empty, subject: "Тема B", body: "Текст B" };
  it.each([{}, { [k]: null }])("отсутствующий вариант становится конфликтом, отказ сохраняет обе версии %#", previous => {
    const drafts = { [k]: { seed: { ...empty }, fields: { ...local } } };
    const merged = reconcileMaterials(previous, { [k]: remote }, drafts);
    expect(merged.conflicts[k]).toBe(true);
    expect(merged.base[k]).toEqual(remote);
    let server = remote;
    const confirm = vi.fn(() => false), write = vi.fn(() => { server = local; });
    expect(() => guardedMaterialWrite(!!merged.conflicts[k], merged.base[k], merged.base[k], "VIP Email", confirm, write)).toThrow(MaterialOverwriteCancelled);
    expect(confirm).toHaveBeenCalledOnce(); expect(write).not.toHaveBeenCalled();
    expect(server).toEqual(remote);
    expect(drafts[k]).toEqual({ seed: empty, fields: local });
    expect(previous).not.toHaveProperty(k, remote);
  });
  it("явное согласие заменяет только выбранный вариант", () => {
    const write = vi.fn(() => local);
    expect(guardedMaterialWrite(true, remote, remote, "VIP", () => true, write)).toEqual(local);
    expect(write).toHaveBeenCalledOnce();
  });
  it("подтверждает изменение, пришедшее уже во время ожидания очереди", () => {
    const write = vi.fn();
    expect(() => guardedMaterialWrite(false, null, remote, "VIP", () => false, write)).toThrow(MaterialOverwriteCancelled);
    expect(write).not.toHaveBeenCalled();
  });
  it("не конфликтует с неизменным своим вариантом или общим fallback другого сегмента", () => {
    const drafts = { [k]: { fields: local, seed: empty } };
    expect(reconcileMaterials({}, {}, drafts).conflicts).toEqual({});
    expect(reconcileMaterials({ [k]: remote }, { [k]: remote }, drafts).conflicts).toEqual({});
    expect(reconcileMaterials({}, { "all:email": remote }, drafts).conflicts).toEqual({});
  });
});

describe("вставка переменной после смены Email на SMS", () => {
  const emailOnly = ["subject", "preheader", "headline", "cta_label", "cta_url", "accent"] as const;
  it.each(emailOnly)("после фокуса %s меняет только видимый SMS body", rememberedEmailFocus => {
    const sms = { ...empty, body: "SMS текст" };
    const result = insertMaterialVariable(sms, "sms", rememberedEmailFocus, "{{promo_code}}", 4, 9);
    const changed = { ...sms, [result.target]: result.value };
    expect(result).toMatchObject({ target: "body", value: "SMS {{promo_code}}", caret: 18 });
    for (const field of emailOnly) expect(changed[field]).toBe(empty[field]);
    expect(sms.body).toBe("SMS текст");
  });
  it("оставляет фокус Email в разрешённом поле и соблюдает выделение", () => {
    const result = insertMaterialVariable({ ...empty, subject: "Акция!" }, "email", "subject", "{{game_url}}", 0, 5);
    expect(result.target).toBe("subject");
    expect(result.value).toBe("{{game_url}}!");
  });
});
