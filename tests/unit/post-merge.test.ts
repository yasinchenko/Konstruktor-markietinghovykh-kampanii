import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const dir = mkdtempSync(join(tmpdir(), "campo-post-merge-"));
const log = join(dir, "calls");
writeFileSync(join(dir, "pnpm"), '#!/bin/bash\necho "$*" >> "$CALL_LOG"\n[[ "${FAIL_COMMAND:-}" != "$*" ]]\n', { mode: 0o755 });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function run(env: Record<string, string>) {
  writeFileSync(log, "");
  const result = spawnSync("bash", ["scripts/post-merge.sh"], {
    env: { ...process.env, REPLIT_ENVIRONMENT: "", REPL_ID: "", REPLIT_DEV_DOMAIN: "", NODE_ENV: "", REPLIT_DEPLOYMENT: "", DATABASE_URL: "postgresql://synthetic", PATH: `${dir}:${process.env.PATH}`, CALL_LOG: log, ...env },
    encoding: "utf8",
  });
  return { status: result.status, calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
}
const workspace = { REPL_ID: "synthetic-workspace", REPLIT_DEV_DOMAIN: "workspace.test" };
describe("безопасная подготовка после слияния", () => {
  it.each([
    {}, { REPLIT_ENVIRONMENT: "production" }, { REPLIT_ENVIRONMENT: "development" },
    { REPL_ID: workspace.REPL_ID }, { REPLIT_DEV_DOMAIN: workspace.REPLIT_DEV_DOMAIN },
    { ...workspace, NODE_ENV: "production" },
    { ...workspace, REPLIT_DEPLOYMENT: "1" },
    { ...workspace, REPLIT_DEPLOYMENT: "unknown" },
    { ...workspace, DATABASE_URL: "" },
  ])("не выполняет команды вне development: %j", env => {
    const result = run(env);
    expect(result.status).toBe(1);
    expect(result.calls).toEqual([]);
  });
  it("повторяет только установку, генерацию и SQL migrate deploy", () => {
    for (const platform of ["production", "development"]) {
      expect(run({ ...workspace, REPLIT_ENVIRONMENT: platform })).toEqual({
        status: 0, calls: ["install --frozen-lockfile", "db:generate", "db:migrate:dev"],
      });
    }
  });
  it("останавливается после ошибки, не пытаясь менять БД", () => {
    expect(run({ ...workspace, REPLIT_ENVIRONMENT: "production", FAIL_COMMAND: "db:generate" })).toEqual({
      status: 1, calls: ["install --frozen-lockfile", "db:generate"],
    });
  });
});
