import { describe, expect, it } from "vitest";
import type { campaign } from "../../lib/db/src";
import { GetCampaignResponse, UpdateCampaignBody } from "../../lib/api-zod/src/generated/api";
import { presentCampaign } from "../../artifacts/api-server/src/campaign/campaign.policy";

const row = {
  id: "00000000-0000-4000-8000-000000000001", campaign_number: 123,
  title: "Синтетическая кампания", organization_name: "", goal: "", offer: "", terms: "", emotion: null,
  owner_id: null, guest_hash: "not-a-real-secret", guest_until: null,
  status: "draft", revision: 1, step: 1,
  use_email: false, use_sms: false, use_promo: false, use_game: false,
  starts_at: null, ends_at: null, released_at: null,
  created_at: new Date("2026-01-01"), updated_at: new Date("2026-01-01"),
} as campaign;

describe("постоянный номер кампании", () => {
  it("передаёт номер через представление API, не раскрывая секреты", () => {
    const response = presentCampaign(row);
    expect(response.campaign_number).toBe(123);
    expect(response).not.toHaveProperty("guest_hash");
    expect(response.id).toBe(row.id);
  });
  it("сохраняет номер при редактировании и присвоении владельцу", () => {
    expect(presentCampaign({ ...row, title: "Новое название", revision: 2 }).campaign_number).toBe(123);
    const owned = presentCampaign({ ...row, owner_id: "author", guest_hash: null, revision: 3 });
    expect(owned.campaign_number).toBe(123);
    expect(owned.is_guest).toBe(false);
  });
  it.each([null, undefined, 0, -1, 1.5])("отклоняет некорректный номер в ответе: %s", number => {
    expect(GetCampaignResponse.safeParse({ ...presentCampaign(row), campaign_number: number }).success).toBe(false);
  });
  it("не включает серверный номер в редактируемые поля", () => {
    const result = UpdateCampaignBody.safeParse({ title: "Кампания", campaign_number: 999 });
    // Input is either rejected by a strict schema or stripped before use.
    if (result.success) expect(result.data).not.toHaveProperty("campaign_number");
  });
});
