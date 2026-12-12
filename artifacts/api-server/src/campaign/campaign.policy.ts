import { type campaign } from "@workspace/db";
import { digest, equalSecret, type Actor } from "../common/security";
import { problem } from "../common/problem";
import { GetCampaignResponse } from "@workspace/api-zod";

export function assertAccess(row: campaign | null | undefined, actor: Actor | null, guestSecret: unknown, now = Date.now()): asserts row is campaign {
  if (!row) problem(404, "NOT_FOUND", "Кампания не найдена.");
  if (row.owner_id) {
    if (actor?.id !== row.owner_id) problem(404, "NOT_FOUND", "Кампания не найдена.");
    return;
  }
  if (typeof guestSecret !== "string" || !row.guest_hash || !equalSecret(digest(guestSecret), row.guest_hash)) {
    problem(404, "NOT_FOUND", "Кампания не найдена.");
  }
  if (!row.guest_until || row.guest_until.getTime() <= now) {
    problem(401, "GUEST_EXPIRED", "Срок хранения гостевого черновика истёк. Создайте новую кампанию.");
  }
}

export function assertRevision(header: string | undefined, revision: number): void {
  if (!header || !/^(?:"[1-9]\d*"|[1-9]\d*)$/.test(header)) {
    problem(422, "REVISION_REQUIRED", "Для сохранения нужна текущая версия проекта.");
  }
  if (Number(header.replaceAll('"', "")) !== revision) {
    problem(409, "REVISION_CONFLICT", "Проект изменён в другой вкладке. Ваши несохранённые правки остаются в форме.", { revision });
  }
}

export function presentCampaign(row: campaign) {
  const { owner_id, guest_hash: _hash, ...safe } = row;
  return GetCampaignResponse.parse({
    ...safe,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    starts_at: row.starts_at?.toISOString() ?? null,
    ends_at: row.ends_at?.toISOString() ?? null,
    guest_until: row.guest_until?.toISOString() ?? null,
    is_guest: owner_id === null,
  });
}
