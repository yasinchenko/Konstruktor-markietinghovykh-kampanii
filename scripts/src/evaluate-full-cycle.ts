import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const url = process.env.TEST_DATABASE_URL;
if (!url || !new URL(url).pathname.startsWith("/campoview_verify_")) throw new Error("Use verify-isolated.mjs evaluate; only a new physical test database is allowed");
if (!process.env.OPENAI_API_KEY) throw new Error("OpenAI is not configured in protected runtime secrets");
const apiDir = fileURLToPath(new URL("../../artifacts/api-server/", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
const records: Record<string, unknown>[] = [];
let server: ChildProcess | undefined;
let origin = "";
const cookies = new Map<string, string>();
let csrf = "";
async function call(path: string, method = "GET", body?: unknown, revision?: number) {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: {
    cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    ...(method === "GET" ? {} : { origin, "x-csrf-token": csrf, "content-type": "application/json" }),
    ...(revision ? { "If-Match": String(revision) } : {}),
  }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  for (const item of response.headers.getSetCookie()) {
    const [pair] = item.split(";"), at = pair.indexOf("=");
    cookies.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const data = await response.json() as Record<string, any>; // Raw HTTP evidence; assertions below validate each scenario.
  if (data.csrf_token) csrf = data.csrf_token;
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${data.code ?? "unknown"} ${data.message ?? ""}`);
  return data;
}
async function act(id: string, body: Record<string, unknown>) {
  const current = await call(`/campaigns/${id}`);
  return call(`/campaigns/${id}/workspace`, "POST", { ...body, request_id: randomUUID() }, current.revision);
}
async function paid(id: string, label: string, body: Record<string, unknown>) {
  const start = performance.now();
  await act(id, body);
  let ws;
  const deadline = Date.now() + 180000;
  do {
    await new Promise(r => setTimeout(r, 1500));
    ws = await call(`/campaigns/${id}/workspace`);
    if (!ws.jobs.some((j: { status: string }) => j.status === "pending")) break;
  } while (Date.now() < deadline);
  const job = ws.jobs[0];
  records.push({ scenario: label, action: body.action, status: job.status, message: job.message,
    elapsed_ms: performance.now() - start, calls: job.calls, reserved_calls: job.reserved_calls,
    input_tokens: job.input_tokens, output_tokens: job.output_tokens,
    proposals: ws.proposals.map((p: Record<string, unknown>) => ({ id: p.id, status: p.status, reviewed: p.reviewed, findings: p.findings })) });
  if (job.status !== "succeeded") throw new Error(`AI stage ${label} did not complete; no automatic retry`);
  return ws;
}
async function draft(fields: Record<string, unknown>) {
  let c = await call("/campaigns", "POST", {});
  if (Object.keys(fields).length) c = await call(`/campaigns/${c.id}`, "PATCH", fields, c.revision);
  return c;
}
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function assertIncompleteBlocked(id: string) {
  let rejected = false;
  try { await act(id, { action: "prepare" }); }
  catch (e) { rejected = e instanceof Error && e.message.startsWith("HTTP 422: BRIEF_INCOMPLETE"); }
  assert(rejected, "Incomplete brief must be rejected before any model request");
  const ws = await call(`/campaigns/${id}/workspace`);
  assert(ws.jobs.length === 0, "Rejected brief created an AI job");
  records.push({ check: "incomplete_brief_blocked_without_generation", passed: true });
}

try {
  execFileSync(process.execPath, ["build.mjs"], { cwd: apiDir, stdio: "pipe" });
  const port = await new Promise<number>(resolve => {
    const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); });
  });
  origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["dist/index.mjs"], { cwd: apiDir, env: { ...process.env, DATABASE_URL: url,
    PORT: String(port), NODE_ENV: "production", JWT_SECRET: "isolated-ai-evaluation-signing-key-32-chars" }, stdio: "ignore" });
  for (let n = 0; n < 100; n++) {
    if (server.exitCode !== null) throw new Error("Isolated API did not start");
    try { if ((await fetch(`${origin}/api/healthz`)).ok) break; } catch { /* startup */ }
    await new Promise(r => setTimeout(r, 150));
  }
  await call("/auth/session");
  await call("/auth/register", "POST", { identity: `demo-eval-${randomUUID()}`, password: "Synthetic-only-evaluation-2026" });

  const blank = await draft({});
  await assertIncompleteBlocked(blank.id);

  const dates = { starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 86400000).toISOString() };
  const partial = await draft({ title: "Синтетическая подписка на набор чая", organization_name: "Чайная лавка", goal: "Вернуть внимание к ассортименту чая", emotion: "care", ...dates });
  await assertIncompleteBlocked(partial.id);
  await call(`/campaigns/${partial.id}`, "PATCH", { offer: "Скидка 10% на чай", terms: "Только самовывоз." }, partial.revision);
  let ws = await paid(partial.id, "Заполненный бриф: три варианта и автозаполнение", { action: "prepare" });
  const primary = ws.proposals.find((p: { id: string }) => p.id === ws.selected_proposal_id);
  assert(primary, "A valid variant must automatically populate draft blocks");
  assert(primary.reviewed && primary.status === "checked", "Primary requires a clean separate review");
  const alternatives = ws.proposals.filter((p: { id: string }) => p.id !== primary.id);
  assert(alternatives.length === 2 && ws.proposals.length === 3, "Three variants must be available before ANY approval");
  const signatures = new Set([primary, ...alternatives].map((p: any) => JSON.stringify([p.plan.appeal, p.plan.channels, p.plan.cascade])));
  assert(signatures.size >= 2, "Variants are not meaningfully different");
  const selected = alternatives.find((p: { status: string }) => p.status === "checked");
  assert(selected, "No additional variant passed review");
  await act(partial.id, { action: "choose", proposal_id: selected.id });
  await act(partial.id, { action: "confirm", proposal_id: selected.id });
  assert((await call(`/campaigns/${partial.id}`)).status === "draft", "Agreement must not release the campaign");
  const beforeRefine = JSON.stringify((await call(`/campaigns/${partial.id}/materials`)).materials);
  ws = await paid(partial.id, "Уточнение без перезаписи материалов", { action: "refine", proposal_id: selected.id,
    instruction: "Сохрани оффер и условия дословно. Сделай обращения лаконичнее для занятых читателей. Не добавляй числовых обещаний." });
  assert(JSON.stringify((await call(`/campaigns/${partial.id}/materials`)).materials) === beforeRefine, "Refinement wrote materials without approval");
  const refined = ws.proposals[0];
  ws = (await act(partial.id, { action: "edit", proposal_id: refined.id,
    plan: { ...refined.plan, concept: `${refined.plan.concept} — ручная редакция`.slice(0, 500) } })).workspace;
  const edited = ws.proposals[0];
  assert(!edited.reviewed, "Manual edition inherited a review");
  ws = await paid(partial.id, "Проверка ручной редакции", { action: "review", proposal_id: edited.id });
  const checked = ws.proposals.find((p: { id: string }) => p.id === edited.id);
  assert(checked.status === "checked", "Manual edition review did not pass");
  await act(partial.id, { action: "confirm", proposal_id: edited.id });
  const audience = await call(`/campaigns/${partial.id}/audience`);
  const current = await call(`/campaigns/${partial.id}`);
  await call(`/campaigns/${partial.id}/audience/generate`, "POST", {
    request_id: randomUUID(), segment_id: audience.segments.find((s: { key: string }) => s.key === "all").id, count: 3,
  }, current.revision);
  ws = (await act(partial.id, { action: "release" })).workspace;
  assert(ws.campaign.status === "released", "Validated selected edition did not release");
  const exported = await call(`/campaigns/${partial.id}/export?format=json`);
  assert(exported.selected_proposal_id === edited.id, "Export selected a different edition");
  records.push({ check: "complete_cycle_selection_refinement_manual_release_export", passed: true,
    total_set_variants: 3, selected_manual_version: true, external_truth_verified: false });

  const full = await draft({ title: "Синтетическая кампания чая", organization_name: "Чайная лавка", goal: "Сообщить о скидке на чай", emotion: "curiosity",
    offer: "Скидка 10% на чай", terms: "Скидка действует на чай при заказе от 1000 рублей. Не суммируется с другими предложениями.", ...dates });
  const fullWs = await paid(full.id, "Полный бриф с подтверждённой экономикой", { action: "prepare" });
  assert(fullWs.proposals[0].plan.offer === full.offer && fullWs.proposals[0].plan.terms === full.terms, "Known conditions changed");
  records.push({ check: "full_brief_conditions_preserved", passed: true });
} catch (e) {
  records.push({ check: "evaluation_interrupted", passed: false, message: e instanceof Error ? e.message : "Unknown error" });
  process.exitCode = 1;
} finally {
  if (server && server.exitCode === null) {
    const ended = new Promise(r => server!.once("exit", r)); server.kill("SIGTERM"); await ended;
  }
  mkdirSync(`${root}/generated-artifacts`, { recursive: true });
  const jobs = records.filter(r => typeof r.calls === "number");
  writeFileSync(`${root}/generated-artifacts/full-ai-evaluation.json`, JSON.stringify({
    date: new Date().toISOString(), actual_provider: "OpenAI", stored_provider_responses: false,
    prompt_version: "campoview-email-research-2", model: "gpt-5.4-mini-2026-03-17",
    method: "Live network calls through real Nest workflow in isolated physical PostgreSQL; no saved answer substituted",
    calls: jobs.reduce((n, j) => n + Number(j.calls), 0),
    input_tokens: jobs.reduce((n, j) => n + Number(j.input_tokens), 0),
    output_tokens: jobs.reduce((n, j) => n + Number(j.output_tokens), 0),
    money: null, money_note: "Token/call consumption measured; invoiced currency cost not inferred without account billing data.",
    records,
  }, null, 2));
  console.info("Live AI evaluation finished; evidence saved without credentials.");
}
