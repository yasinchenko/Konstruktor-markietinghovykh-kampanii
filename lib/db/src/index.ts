import { PrismaClient } from "@prisma/client";

const globalDb = globalThis as unknown as { campaignPrisma?: PrismaClient };
export const db = globalDb.campaignPrisma ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalDb.campaignPrisma = db;

export { Prisma, PrismaClient } from "@prisma/client";
export type { campaign, author_account, material } from "@prisma/client";
