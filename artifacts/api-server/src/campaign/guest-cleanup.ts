import { db, type PrismaClient } from "@workspace/db";

/** A bounded batch; claim/update use the same row lock. Never delete owned campaigns. */
export async function cleanupExpiredGuests(client: PrismaClient = db, now = new Date()): Promise<number> {
  return client.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM campaign
      WHERE owner_id IS NULL AND status = 'draft' AND guest_until <= ${now}
      ORDER BY guest_until, id LIMIT 100 FOR UPDATE SKIP LOCKED`;
    if (!rows.length) return 0;
    const result = await tx.campaign.deleteMany({
      where: {
        id: { in: rows.map(row => row.id) },
        owner_id: null, status: "draft", guest_until: { lte: now },
      },
    });
    return result.count;
  }, { maxWait: 2000, timeout: 10000 });
}
