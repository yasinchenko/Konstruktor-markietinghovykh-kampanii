import { describe, expect, it } from "vitest";
import { EMOTIONS, getCampaignIdea, type IdeaBrief } from "../../artifacts/campaign-studio/lib/campaign-idea";
import { UpdateCampaignBody } from "../../lib/api-zod/src/generated/api";

const base: IdeaBrief = { emotion: null, goal: "", offer: "", terms: "" };

describe("выбор эмоции и идеи кампании", () => {
  it("допускает пустое значение и не показывает идею", () => {
    expect(getCampaignIdea(base)).toBeNull();
    expect(UpdateCampaignBody.safeParse({ emotion: null }).success).toBe(true);
    expect(UpdateCampaignBody.safeParse({ title: "Старая кампания" }).success).toBe(true);
  });
  it("содержит ровно шесть уникальных эмоций в порядке эскиза", () => {
    expect(EMOTIONS.map(item => item.id)).toEqual(["gratitude","joy","surprise","care","curiosity","calm"]);
  });
  it.each(EMOTIONS)("даёт отдельную идею для $label и принимает значение API", ({ id }) => {
    expect(getCampaignIdea({ ...base, emotion: id })?.text.length).toBeGreaterThan(20);
    expect(UpdateCampaignBody.safeParse({ emotion: id }).success).toBe(true);
  });
  it("отклоняет неизвестную эмоцию", () => {
    expect(UpdateCampaignBody.safeParse({ emotion: "anger" }).success).toBe(false);
  });
  it("для готового промокода не требует генерации кодов", () => {
    const idea = getCampaignIdea({ ...base, emotion: "gratitude", goal: "Удержание", offer: "Промокод", terms: "Срок действия указан в предложении" });
    expect(idea?.modules).toEqual(["Email"]);
    expect(idea?.text).toContain("срок действия из брифа");
  });
  it("не выдумывает срок, процент скидки или награду", () => {
    const idea = getCampaignIdea({ ...base, emotion: "gratitude", offer: "Промокод" });
    expect(idea?.text).not.toMatch(/\d|%|бесплатн/i);
    expect(idea?.text).toContain("которых нет в брифе");
  });
  it("для приглашения отличает радость от игрового действия", () => {
    const event = { ...base, goal: "Помочь участнику прийти на мероприятие" };
    expect(getCampaignIdea({ ...event, emotion: "joy" })?.modules).toEqual(["Email"]);
    const surprise = getCampaignIdea({ ...event, emotion: "surprise" });
    expect(surprise?.text).toContain("выбрать ответ");
    expect(surprise?.modules).toContain("Игровая механика · Планируется");
  });
  it("учитывает контекст из условий и не мутирует исходный бриф", () => {
    const brief = Object.freeze({ ...base, emotion: "care" as const, terms: "Приглашение на вебинар" });
    expect(getCampaignIdea(brief)?.text).toContain("встрече");
    expect(brief.emotion).toBe("care");
  });
  it("обновляет идею при смене эмоции и скрывает после очистки", () => {
    const first = getCampaignIdea({ ...base, emotion: "gratitude" });
    const second = getCampaignIdea({ ...base, emotion: "joy" });
    expect(second?.text).not.toBe(first?.text);
    expect(getCampaignIdea({ ...base, emotion: null })).toBeNull();
  });
});
