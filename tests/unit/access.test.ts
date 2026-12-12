import { describe, expect, it } from "vitest";
import type { campaign } from "../../lib/db/src";
import { assertAccess } from "../../artifacts/api-server/src/campaign/campaign.policy";
import { digest } from "../../artifacts/api-server/src/common/security";

const actor = { id: "author-a", identity: "test-author" };
const guest = {
  owner_id: null, guest_hash: digest("synthetic-test-secret"),
  guest_until: new Date("2030-01-02T00:00:00Z"),
} as campaign;
const now = Date.parse("2030-01-01T00:00:00Z");

describe("изоляция черновиков", () => {
  it("гость с правильным секретом получает доступ", () => {
    expect(() => assertAccess(guest, null, "synthetic-test-secret", now)).not.toThrow();
  });
  it("вход не присваивает гостевую кампанию автоматически", () => {
    expect(() => assertAccess(guest, actor, "synthetic-test-secret", now)).not.toThrow();
    expect(guest.owner_id).toBeNull();
  });
  it("владелец получает доступ без гостевого cookie", () => {
    expect(() => assertAccess({ ...guest, owner_id: actor.id }, actor, undefined, now)).not.toThrow();
  });
  it.each([undefined, "wrong-secret"])("чужой гостевой секрет отклоняется: %s", secret => {
    expect(() => assertAccess(guest, null, secret, now)).toThrow();
  });
  it("гостевой секрет не открывает сохранённый проект другому пользователю", () => {
    expect(() => assertAccess({ ...guest, owner_id: "author-b" }, actor, "synthetic-test-secret", now)).toThrow();
  });
  it("истёкший черновик недоступен даже до фоновой очистки", () => {
    expect(() => assertAccess(guest, null, "synthetic-test-secret", Date.parse("2030-01-03T00:00:00Z"))).toThrow();
  });
});
