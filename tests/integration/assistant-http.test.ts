import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { client, testUrl } from "./test-db";
import { emptyMaterial } from "../../artifacts/api-server/src/content/material";

let server: ChildProcess | undefined, base = "";
const ids: string[] = [], accounts: string[] = [];
class Browser {
  cookies = new Map<string, string>(); csrf = "";
  async call(path: string, method = "GET", body?: unknown, revision?: number) {
    const r = await fetch(base + "/api/v1" + path, { method, headers: {
      cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      ...(method === "GET" ? {} : { origin: base, "content-type": "application/json", "x-csrf-token": this.csrf }),
      ...(revision ? { "If-Match": String(revision) } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const cookie of r.headers.getSetCookie()) {
      const pair = cookie.split(";")[0], at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    const data = await r.json();
    if (data.csrf_token) this.csrf = data.csrf_token;
    return { status: r.status, data };
  }
  async init() { await this.call("/auth/session"); return this; }
  async draft() { const r = await this.call("/campaigns", "POST", {}); ids.push(r.data.id); return r.data; }
}
beforeAll(async () => {
  if (!client) return;
  execFileSync("node", ["build.mjs"], { cwd: "artifacts/api-server", stdio: "pipe" });
  const port = await new Promise<number>(resolve => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["--import", new URL("../fixtures/mock-openai.mjs", import.meta.url).href, "dist/index.mjs"], {
    cwd: "artifacts/api-server", env: { ...process.env, DATABASE_URL: testUrl, JWT_SECRET: "isolated-assistant-test-signing-key-32-characters", OPENAI_API_KEY: "synthetic-http-key", PORT: String(port), NODE_ENV: "production" }, stdio: "ignore",
  });
  for (let n = 0; n < 150; n++) {
    if (server.exitCode !== null) throw new Error("Isolated assistant API exited");
    try { if ((await fetch(base + "/api/healthz")).ok) return; } catch { /* startup */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error("Assistant API startup timed out");
}, 30000);
afterAll(async () => {
  if (server && server.exitCode === null) { const exited = new Promise<void>(r => server!.once("exit", () => r())); server.kill("SIGTERM"); await exited; }
  if (client) {
    await client.campaign.deleteMany({ where: { id: { in: ids } } });
    await client.assistant_usage.deleteMany({ where: { campaign_id: { in: ids } } });
    await client.author_account.deleteMany({ where: { id: { in: accounts } } }); await client.$disconnect();
  }
});
describe.skipIf(!client)("ИИ через настоящий HTTP и изолированный провайдер", () => {
  const make = (segment_id: string, patch = {}) => ({ request_id: randomUUID(), operation: "generate", segment_id, channel: "sms", tone: "neutral", material: null, ...patch });
  async function campaign(b: Browser) {
    const c = await b.draft();
    const r = await b.call(`/campaigns/${c.id}`, "PATCH", {
      title: "Синтетическая кампания", organization_name: "Чайная лавка", emotion: "care",
      starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 86400000).toISOString(),
      use_sms: true, use_email: true, goal: "Вернуть покупателей", offer: "Скидка 10% на чай", terms: "Только самовывоз.",
    }, c.revision);
    expect(r.status).toBe(200);
    const snap = await b.call(`/campaigns/${c.id}/materials`);
    return { c: r.data, segment: snap.data.segments[0].id };
  }
  it("не запускает ни одного помощника при отсутствии любого обязательного поля брифа", async () => {
    const b = await new Browser().init(), { c, segment } = await campaign(b);
    const fields = ["title", "organization_name", "goal", "emotion", "offer", "terms", "starts_at", "ends_at"] as const;
    const full = Object.fromEntries(fields.map(field => [field, c[field]]));
    let current = c;
    for (const field of fields) {
      const changed = await b.call(`/campaigns/${c.id}`, "PATCH", {
        ...full, [field]: ["emotion", "starts_at", "ends_at"].includes(field) ? null : "   ",
      }, current.revision);
      expect(changed.status).toBe(200); current = changed.data;
      for (const action of ["prepare", "generate", "refine", "alternatives", "review"]) {
        const rejected = await b.call(`/campaigns/${c.id}/workspace`, "POST",
          { action, request_id: randomUUID() }, current.revision);
        expect(rejected.status).toBe(422);
        expect(rejected.data).toMatchObject({ code: "BRIEF_INCOMPLETE", field });
      }
      const text = await b.call(`/campaigns/${c.id}/assistant`, "POST", make(segment), current.revision);
      expect(text.status).toBe(422);
      expect(text.data).toMatchObject({ code: "BRIEF_INCOMPLETE", field });
    }
    expect(await client!.campaign_job.count({ where: { campaign_id: c.id } })).toBe(0);
    expect(await client!.assistant_request.count({ where: { campaign_id: c.id } })).toBe(0);
    expect(await client!.assistant_usage.count({ where: { campaign_id: c.id } })).toBe(0);
    expect((await client!.campaign.findUniqueOrThrow({ where: { id: c.id } })).revision).toBe(current.revision);
  });
  it("не изменяет бриф/материалы/TTL, изолирует права, повторяет результат без оплаты и отклоняет другое тело", async () => {
    const b = await new Browser().init(), other = await new Browser().init();
    const { c, segment } = await campaign(b), body = make(segment), path = `/campaigns/${c.id}/assistant`;
    await client!.participant.create({ data: { campaign_id: c.id, segment_id: segment, external_id: "PRIVATE-PARTICIPANT-00027", origin: "csv" } });
    const before = await client!.campaign.findUniqueOrThrow({ where: { id: c.id } });
    const r = await b.call(path, "POST", body, c.revision);
    expect(r.status).toBe(200); expect(r.data.proposal.material.body).toContain(c.terms);
    expect(r.data.proposal.summary).toBe("Синтетический ответ 1");
    expect(await client!.campaign.findUnique({ where: { id: c.id } })).toEqual(before);
    expect(await client!.material.count({ where: { campaign_id: c.id } })).toBe(0);
    const later = await b.call(`/campaigns/${c.id}`, "PATCH", { title: "Новая версия" }, c.revision);
    expect((await b.call(path, "POST", body, c.revision)).data).toEqual(r.data);
    expect((await b.call(path, "POST", { ...body, tone: "friendly" }, later.data.revision)).status).toBe(409);
    expect((await other.call(path, "POST", body, c.revision)).status).toBe(404);
    expect((await b.call(path, "POST", make(segment), c.revision)).status).toBe(409);
    const second = await b.call(path, "POST", make(segment), later.data.revision);
    expect(second.data.proposal.summary).toBe("Синтетический ответ 2");
    expect(await client!.assistant_request.count({ where: { campaign_id: c.id } })).toBe(2);
  });
  it("два одновременных одинаковых запроса делают один вызов, а ошибка провайдера тоже сохраняется", async () => {
    const b = await new Browser().init(), { c, segment } = await campaign(b), path = `/campaigns/${c.id}/assistant`, body = make(segment);
    const replies = await Promise.all([b.call(path, "POST", body, c.revision), b.call(path, "POST", body, c.revision)]);
    expect(replies.map(r => r.status).every(s => s === 200 || s === 409)).toBe(true);
    const replay = await b.call(path, "POST", body, c.revision);
    expect(replay.status).toBe(200); expect(replay.data.proposal.summary).toBe("Синтетический ответ 3");
    const fail = make(segment, { material: { ...emptyMaterial, body: "FORCE_MODEL_QUOTA" } });
    const error = await b.call(path, "POST", fail, c.revision);
    expect(error.status).toBe(503); expect(error.data.code).toBe("AI_QUOTA");
    expect(JSON.stringify(error.data)).not.toContain("DO-NOT-EXPOSE");
    expect(await b.call(path, "POST", fail, c.revision)).toEqual(error);
    const next = await b.call(path, "POST", make(segment), c.revision);
    expect(next.data.proposal.summary).toBe("Синтетический ответ 5");
    expect((await b.call(path, "POST", make(segment, { material: { ...emptyMaterial, body: "{{external_id}}" } }), c.revision)).status).toBe(422);
    expect((await b.call(path, "POST", { ...make(segment), participants: ["PRIVATE"] }, c.revision)).status).toBe(422);
    expect((await b.call(path, "POST", make(randomUUID()), c.revision)).status).toBe(404);
    expect(await client!.assistant_request.count({ where: { campaign_id: c.id } })).toBe(3);
  });
  it("история и параллельные задачи не ограничивают ассистента; прерванный request_id не повторяется", async () => {
    const b = await new Browser().init();
    const user = await b.call("/auth/register", "POST", { identity: "synthetic-assistant-" + randomUUID(), password: "Synthetic-only-Strong-83027" });
    accounts.push(user.data.user.id);
    const { c, segment } = await campaign(b), path = `/campaigns/${c.id}/assistant`;
    const quota = createHash("sha256").update(user.data.user.id).digest("hex");
    async function seed(count: number, status: string, quota_key = "synthetic-other") {
      const rows = Array.from({ length: count }, () => ({ campaign_id: c.id, request_id: randomUUID(), fingerprint: "f", quota_key, status,
        ...(status === "pending" ? {} : { result: { status: 503, code: "AI_UNAVAILABLE", message: "Synthetic" } }) }));
      await client!.assistant_request.createMany({ data: rows });
      await client!.assistant_usage.createMany({ data: rows.map(({ campaign_id, request_id, quota_key }) => ({ campaign_id, request_id, quota_key })) });
      return rows.map(r => r.request_id);
    }
    async function clear(requests: string[]) {
      await client!.assistant_request.deleteMany({ where: { campaign_id: c.id, request_id: { in: requests } } });
      await client!.assistant_usage.deleteMany({ where: { campaign_id: c.id, request_id: { in: requests } } });
    }
    let rows = await seed(2, "pending");
    expect((await b.call(path, "POST", make(segment), c.revision)).status).toBe(200); await clear(rows);
    rows = await seed(10, "failed");
    expect((await b.call(path, "POST", make(segment), c.revision)).status).toBe(200); await clear(rows);
    rows = await seed(20, "failed", quota);
    expect((await b.call(path, "POST", make(segment), c.revision)).status).toBe(200); await clear(rows);
    rows = await seed(50, "failed");
    expect((await b.call(path, "POST", make(segment), c.revision)).status).toBe(200); await clear(rows);
    const pending = make(segment), fingerprint = createHash("sha256").update(JSON.stringify(pending)).digest("hex");
    await client!.assistant_request.create({ data: { campaign_id: c.id, request_id: pending.request_id, fingerprint, quota_key: quota, status: "pending", created_at: new Date(Date.now() - 100_000) } });
    const interrupted = await b.call(path, "POST", pending, c.revision);
    expect(interrupted.data.code).toBe("AI_INTERRUPTED");
    expect(await b.call(path, "POST", pending, c.revision)).toEqual(interrupted);
    expect(await client!.assistant_request.count({ where: { campaign_id: c.id } })).toBe(5);
  });
  it("бриф готовит три целых варианта, заполняет блоки, переключает их и согласует без выпуска", async () => {
    const b = await new Browser().init(), { c } = await campaign(b);
    const path = `/campaigns/${c.id}/workspace`;
    const prepare = { action: "prepare", request_id: randomUUID() };
    expect((await b.call(path, "POST", prepare, c.revision)).status).toBe(200);
    let workspace: any;
    for (let i = 0; i < 100; i++) {
      workspace = (await b.call(path)).data;
      if (workspace.jobs[0]?.status !== "pending") break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    expect(workspace.jobs[0]?.status, JSON.stringify(workspace.jobs)).toBe("succeeded");
    expect(workspace.proposals).toHaveLength(3);
    expect(workspace.jobs[0].calls).toBe(3);
    const first = workspace.proposals.find((p: any) => p.plan.concept === "Концепция 1");
    const second = workspace.proposals.find((p: any) => p.plan.concept === "Концепция 2");
    expect(workspace.selected_proposal_id).toBe(first.id);
    expect(first.status).toBe("checked");
    expect(second.parent_id).toBe(first.id);
    expect(workspace.campaign).toMatchObject({ status: "draft", use_email: true, use_sms: true, use_promo: true, use_game: false });
    expect(workspace.mechanics.direct.common_value).toBe("OFFER1");
    expect(await client!.participant.count({ where: { campaign_id: c.id } })).toBe(0);
    expect(await client!.segment.count({ where: { campaign_id: c.id, key: "variant_1" } })).toBe(1);
    expect(workspace.validation.some((f: any) => f.field === "proposal" && f.severity === "error")).toBe(true);
    expect((await b.call(path, "POST", prepare, c.revision)).status).toBe(200);
    expect(await client!.campaign_proposal.count({ where: { campaign_id: c.id } })).toBe(3);
    const chosen = await b.call(path, "POST", { action: "choose", request_id: randomUUID(), proposal_id: second.id }, workspace.campaign.revision);
    expect(chosen.status, JSON.stringify(chosen.data)).toBe(200);
    workspace = chosen.data.workspace;
    expect(workspace.selected_proposal_id).toBe(second.id);
    expect(workspace.mechanics.direct.common_value).toBe("OFFER2");
    expect(await client!.segment.count({ where: { campaign_id: c.id, key: "variant_1" } })).toBe(0);
    expect(await client!.segment.count({ where: { campaign_id: c.id, key: "variant_2" } })).toBe(1);
    expect(await client!.material.count({ where: { campaign_id: c.id, channel: "email", subject: "Письмо 2" } })).toBe(2);
    // A later manual improvement of the preview must survive confirmation.
    await client!.material.updateMany({ where: { campaign_id: c.id, channel: "email" }, data: { body: "Ручная правка" } });
    const confirmed = await b.call(path, "POST", { action: "confirm", request_id: randomUUID(), proposal_id: second.id }, workspace.campaign.revision);
    expect(confirmed.status, JSON.stringify(confirmed.data)).toBe(200);
    workspace = (await b.call(path)).data;
    expect(workspace.campaign.status).toBe("draft");
    expect(workspace.proposals.find((p: any) => p.id === second.id).status).toBe("approved");
    expect(await client!.material.count({ where: { campaign_id: c.id, channel: "email", body: "Ручная правка" } })).toBe(2);
    expect(workspace.campaign.offer).toBe(c.offer);
  });
  it("журнал сохраняется после гостевого проекта, но не блокирует новые кампании", async () => {
    const b = await new Browser().init(), { c, segment } = await campaign(b);
    expect((await b.call(`/campaigns/${c.id}/assistant`, "POST", make(segment), c.revision)).status).toBe(200);
    expect(await client!.assistant_usage.count({ where: { campaign_id: c.id } })).toBe(1);
    await client!.campaign.delete({ where: { id: c.id } });
    expect(await client!.assistant_request.count({ where: { campaign_id: c.id } })).toBe(0);
    expect(await client!.assistant_usage.count({ where: { campaign_id: c.id } })).toBe(1);
    await client!.assistant_usage.createMany({ data: Array.from({ length: 49 }, () => ({
      campaign_id: c.id, request_id: randomUUID(), quota_key: "synthetic-deleted-campaign",
    })) });
    const fresh = await campaign(b);
    expect((await b.call(`/campaigns/${fresh.c.id}/assistant`, "POST", make(fresh.segment), fresh.c.revision)).status).toBe(200);
  });
  it("хранит бренд организации и отклоняет CampoView из обоих помощников без перезаписи материалов", async () => {
    const b = await new Browser().init(), { c, segment } = await campaign(b);
    expect((await b.call(`/campaigns/${c.id}`)).data.organization_name).toBe("Чайная лавка");
    const changed = await b.call(`/campaigns/${c.id}`, "PATCH", { organization_name: "FORCE_PLATFORM_BRAND" }, c.revision);
    expect(changed.status).toBe(200);
    const manual = await client!.material.create({ data: { campaign_id: c.id, segment_id: segment, channel: "email",
      subject: "Мой текст", body: "Не заменять этот текст" } });
    const legacy = await b.call(`/campaigns/${c.id}/assistant`, "POST", make(segment), changed.data.revision);
    expect(legacy.status).toBe(503);
    expect(legacy.data.code).toBe("AI_PLATFORM_BRAND");
    const prepared = await b.call(`/campaigns/${c.id}/workspace`, "POST",
      { action: "prepare", request_id: randomUUID() }, changed.data.revision);
    expect(prepared.status).toBe(200);
    let workspace = prepared.data.workspace;
    for (let n = 0; n < 100 && workspace.jobs[0]?.status === "pending"; n++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      workspace = (await b.call(`/campaigns/${c.id}/workspace`)).data;
    }
    expect(workspace.jobs[0].status).toBe("failed");
    expect(workspace.proposals).toHaveLength(0);
    expect(workspace.selected_proposal_id).toBeNull();
    expect(await client!.material.findUnique({ where: { id: manual.id } })).toEqual(manual);
  });
  it("помощник Email возвращает три абзаца длиной 200–500 символов без перезаписи материалов", async () => {
    const b = await new Browser().init(), { c, segment } = await campaign(b);
    const result = await b.call(`/campaigns/${c.id}/assistant`, "POST", make(segment, { channel: "email" }), c.revision);
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    const text = result.data.proposal.material.body;
    expect(text.length).toBeGreaterThanOrEqual(200);
    expect(text.length).toBeLessThanOrEqual(500);
    expect(text.split(/\n\s*\n/).filter((p: string) => p.trim()).length).toBeGreaterThanOrEqual(3);
    expect(result.data.proposal.findings.some((f: any) => f.field === "organization_research")).toBe(true);
    expect(await client!.material.count({ where: { campaign_id: c.id } })).toBe(0);
  });
});
