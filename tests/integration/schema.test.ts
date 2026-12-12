import { afterAll, describe, expect, it } from "vitest";
import { client } from "./test-db";
import { randomUUID } from "node:crypto";

// Explicit separate test URL only. Never clean or truncate application data.
afterAll(async () => { await client?.$disconnect(); });

describe.skipIf(!client)("ограничения исходной SQL-схемы в отдельной PostgreSQL", () => {
  it("сохраняет SQL CHECK владельца гостя, даже когда Prisma не описывает ограничение", async () => {
    await expect(client!.$transaction(async tx => {
      await tx.campaign.create({ data: { title: "Без владельца и гостевого секрета" } });
    })).rejects.toThrow(/23514.*campaign_check/s);
  });
  it("сохраняет SQL CHECK эмоции, даже при обходе HTTP-валидации", async () => {
    await expect(client!.$transaction(async tx => {
      await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(), emotion: "invalid-emotion" } });
    })).rejects.toThrow(/23514.*campaign_emotion_check/s);
  });
  it("автоматически присваивает разные номера и находит кампанию по номеру", async () => {
    try {
      await client!.$transaction(async tx => {
        const a = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
        const b = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
        expect(a.campaign_number).toBeGreaterThan(0);
        expect(b.campaign_number).not.toBe(a.campaign_number);
        const found = await tx.campaign.findUnique({ where: { campaign_number: a.campaign_number } });
        expect(found?.id).toBe(a.id);
        const changed = await tx.campaign.update({ where: { id: a.id }, data: { title: "Новое название", revision: { increment: 1 } } });
        expect(changed.campaign_number).toBe(a.campaign_number);
        throw new Error("ROLLBACK_TEST");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_TEST") throw error;
    }
  });
  it("не допускает одинаковые номера в разных кампаниях", async () => {
    await expect(client!.$transaction(async tx => {
      const a = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
      await tx.campaign.create({ data: { campaign_number: a.campaign_number, guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
    })).rejects.toMatchObject({ code: "P2002" });
  });
  it("сохраняет строковый ID с ведущими нулями", async () => {
    try {
      await client!.$transaction(async tx => {
        const c = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
        const s = await tx.segment.create({ data: { campaign_id: c.id, key: "all", name: "Все" } });
        const p = await tx.participant.create({ data: { campaign_id: c.id, segment_id: s.id, external_id: "00027", origin: "csv" } });
        expect(p.external_id).toBe("00027");
        throw new Error("ROLLBACK_TEST");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "ROLLBACK_TEST") throw error;
    }
  });

  it("отклоняет повторный ID в кампании", async () => {
    await expect(client!.$transaction(async tx => {
      const c = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
      const s = await tx.segment.create({ data: { campaign_id: c.id, key: "all", name: "Все" } });
      const data = { campaign_id: c.id, segment_id: s.id, external_id: "00027", origin: "csv" };
      await tx.participant.create({ data });
      await tx.participant.create({ data });
    })).rejects.toMatchObject({ code: "P2002" });
  });

  it("отклоняет второе прямое правило", async () => {
    await expect(client!.$transaction(async tx => {
      const c = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
      await tx.promo_rule.create({ data: { campaign_id: c.id, kind: "common", common_value: "FIRST" } });
      await tx.promo_rule.create({ data: { campaign_id: c.id, kind: "common", common_value: "SECOND" } });
    })).rejects.toMatchObject({ code: "P2002" });
  });

  it("не связывает участника с сегментом другой кампании", async () => {
    await expect(client!.$transaction(async tx => {
      const a = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
      const b = await tx.campaign.create({ data: { guest_hash: randomUUID(), guest_until: new Date(Date.now() + 60000) } });
      const s = await tx.segment.create({ data: { campaign_id: a.id, key: "all", name: "Все" } });
      await tx.participant.create({ data: { campaign_id: b.id, segment_id: s.id, external_id: "00027", origin: "csv" } });
    })).rejects.toMatchObject({ code: "P2003" });
  });
});
