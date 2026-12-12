import { PrismaClient } from "../../lib/db/src";

const url = process.env.TEST_DATABASE_URL;
if (process.env.CI === "true" && !url) {
  throw new Error("CI requires TEST_DATABASE_URL; database checks must not silently skip");
}
if (url && process.env.CI !== "true" && process.env.DATABASE_URL) {
  const target = (value: string) => {
    const u = new URL(value);
    return `${u.hostname}:${u.port || "5432"}${u.pathname}:${u.searchParams.get("host") ?? ""}:${u.searchParams.get("schema") ?? "public"}`;
  };
  if (target(url) === target(process.env.DATABASE_URL)) {
    throw new Error("TEST_DATABASE_URL must point to a separate database, not the application database");
  }
}
export const testUrl = url;
export const client = url ? new PrismaClient({ datasources: { db: { url } } }) : null;
