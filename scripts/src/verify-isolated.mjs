import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

// No credentials are printed or persisted. All destructive cleanup is restricted
// to a newly created, randomly named physical test database, never the application.
const root = fileURLToPath(new URL("../../", import.meta.url));
const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is required through the protected runtime environment");
const name = `campoview_verify_${randomUUID().replaceAll("-", "")}`;
const url = new URL(source);
url.pathname = `/${name}`;
url.searchParams.delete("schema");
const isolated = url.toString();
function pgEnvironment(connection) {
  const u = new URL(connection);
  return { ...process.env, PGHOST: u.hostname, PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)), PGSSLMODE: u.searchParams.get("sslmode") ?? "prefer" };
}
const child = (cmd, args, env = process.env) => new Promise((resolve, reject) => {
  const p = spawn(cmd, args, { cwd: root, env, stdio: "inherit" });
  p.on("error", reject);
  p.on("exit", code => code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exited ${code}`)));
});
let made = false;
let restored = false;
const restoreName = `${name}_restore`;
try {
  await child("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${name}"`],
    pgEnvironment(source));
  made = true;
  await child("pnpm", ["--filter", "@workspace/db", "exec", "prisma", "migrate", "deploy"],
    { ...process.env, DATABASE_URL: isolated });
  const mode = process.argv[2] ?? "tests";
  if (mode === "tests") {
    await child("pnpm", ["exec", "vitest", "run", "--no-file-parallelism", ...process.argv.slice(3)],
      { ...process.env, TEST_DATABASE_URL: isolated });
    const sql = (query, connection) => execFileSync("psql", ["-XAt", "-v", "ON_ERROR_STOP=1", "-c", query],
      { cwd: root, env: pgEnvironment(connection), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    sql(`WITH c AS (INSERT INTO campaign(guest_hash,guest_until,title,goal) VALUES ('synthetic-backup-only',now()+interval '1 day','Проверка восстановления','Сохранить конфигурацию') RETURNING id),
      s AS (INSERT INTO segment(campaign_id,key,name) SELECT id,'all','Все' FROM c RETURNING id,campaign_id)
      INSERT INTO material(campaign_id,segment_id,channel,subject,body) SELECT campaign_id,id,'email','Тест','Текст восстановления' FROM s`, isolated);
    const checksumQuery = `SELECT md5(string_agg(data, '' ORDER BY data)) FROM (
      SELECT row_to_json(c)::text data FROM campaign c UNION ALL SELECT row_to_json(m)::text FROM material m
      UNION ALL SELECT row_to_json(s)::text FROM segment s) t`;
    const before = sql(checksumQuery, isolated);
    mkdirSync(path.join(root, "generated-artifacts"), { recursive: true });
    const dump = path.join(root, "generated-artifacts/demo-test-backup.dump");
    const start = performance.now();
    await child("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", dump], pgEnvironment(isolated));
    await child("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE "${restoreName}"`], pgEnvironment(source));
    restored = true;
    const restoreUrl = new URL(isolated); restoreUrl.pathname = `/${restoreName}`;
    // pg_restore -d accepts a URI, unlike assigning that URI to PGDATABASE.
    // Pass only a database name; connection credentials stay in protected PG* env.
    await child("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "-d", restoreName, dump], pgEnvironment(restoreUrl.toString()));
    const after = sql(checksumQuery, restoreUrl.toString());
    if (before !== after) throw new Error("Restored configuration checksum differs");
    writeFileSync(path.join(root, "generated-artifacts/demo-recovery.json"), JSON.stringify({
      date: new Date().toISOString(), method: "pg_dump custom -> separate physical DB -> pg_restore",
      configuration_checksum_matched: true, elapsed_ms: performance.now() - start,
      note: "Only synthetic isolated databases; application database was not restored or cleared.",
    }, null, 2));
  } else if (mode === "evaluate") {
    await child("pnpm", ["--filter", "@workspace/scripts", "exec", "tsx", "src/evaluate-full-cycle.ts"],
      { ...process.env, TEST_DATABASE_URL: isolated });
  } else throw new Error("Expected tests or evaluate");
} finally {
  if (restored) await child("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE "${restoreName}" WITH (FORCE)`], pgEnvironment(source));
  if (made) await child("psql", ["-Xq", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE "${name}" WITH (FORCE)`],
    pgEnvironment(source));
}
