import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { createRequire } from "node:module";
import { client, testUrl } from "./test-db";
import { cleanupExpiredGuests } from "../../artifacts/api-server/src/campaign/guest-cleanup";

let server: ChildProcess | undefined;
let base = "";
let safeServerLog = "";
const campaignIds: string[] = [];
const accountIds: string[] = [];
const nonce = randomUUID();
const password = "Synthetic-only-83027";
type Reply = { response: Response; data: Record<string, any> }; // HTTP assertions deliberately inspect raw JSON.

class Browser {
  cookies = new Map<string, string>();
  csrf = "";
  async call(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const multipart = body instanceof FormData;
    const response = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(method === "GET" ? {} : { origin: base, "x-csrf-token": this.csrf, ...(multipart ? {} : { "content-type": "application/json" }) }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: multipart ? body as FormData : JSON.stringify(body) }),
    });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";")[0];
      const at = pair.indexOf("=");
      const key = pair.slice(0, at), val = pair.slice(at + 1);
      if (val) this.cookies.set(key, val); else this.cookies.delete(key);
    }
    const data = await response.json();
    if (data.csrf_token) this.csrf = data.csrf_token;
    return { response, data };
  }
  async init() { await this.call("/auth/session"); return this; }
  async register(suffix: string) {
    const r = await this.call("/auth/register", "POST", { identity: `${nonce}-${suffix}`, password });
    expect(r.response.status).toBe(201);
    accountIds.push(r.data.user.id);
    return r;
  }
  async draft() {
    const r = await this.call("/campaigns", "POST", {});
    expect(r.response.status).toBe(201);
    campaignIds.push(r.data.id);
    return r.data;
  }
}

beforeAll(async () => {
  if (!client) return;
  // Build and launch the real Nest HTTP pipeline with ONLY the isolated database.
  execFileSync("node", ["build.mjs"], { cwd: "artifacts/api-server", stdio: "pipe" });
  const port = await new Promise<number>(resolve => {
    const socket = createServer();
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address() as { port: number };
      socket.close(() => resolve(address.port));
    });
  });
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["dist/index.mjs"], {
    cwd: "artifacts/api-server",
    env: { ...process.env, DATABASE_URL: testUrl, OPENAI_API_KEY: "", JWT_SECRET: "isolated-http-test-signing-key-32-characters", PORT: String(port), NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout, server.stderr]) stream?.on("data", chunk => { safeServerLog = (safeServerLog + String(chunk)).slice(-8000); });
  for (let attempt = 0; attempt < 150; attempt++) {
    if (server.exitCode !== null) throw new Error("Isolated API exited before listening");
    try { if ((await fetch(`${base}/api/healthz`)).ok) return; } catch { /* wait for startup */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Isolated HTTP API startup timed out");
}, 30000);

afterAll(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise<void>(resolve => server!.once("exit", () => resolve()));
    server.kill("SIGTERM");
    await exited;
  }
  if (client) {
    await client.campaign.deleteMany({ where: { id: { in: campaignIds } } });
    await client.author_account.deleteMany({ where: { id: { in: accountIds } } });
    await client.$disconnect();
  }
});

describe.skipIf(!client)("реальный HTTP и отдельная PostgreSQL", () => {
  async function manual(options: { game?: boolean; owner?: boolean; count?: number } = {}) {
    const b = await new Browser().init();
    if (options.owner !== false) {
      // Auth endpoints already have their own real tests. These domain fixtures
      // must not consume the production registration rate limit in one process.
      const account = await client!.author_account.create({ data: { identity: `fixture-${randomUUID()}`, password_hash: "synthetic-not-for-login" } });
      accountIds.push(account.id);
      const { SignJWT } = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url))("jose");
      const token = await new SignJWT({ identity: account.identity }).setProtectedHeader({ alg: "HS256" }).setSubject(account.id)
        .setIssuer("campaign-studio").setAudience("campaign-author").setIssuedAt().setExpirationTime("1h")
        .sign(new TextEncoder().encode("isolated-http-test-signing-key-32-characters"));
      b.cookies.set("campaign_session", token);
    }
    let c = await b.draft();
    const id = c.id, path = `/campaigns/${id}`;
    const patch = await b.call(path, "PATCH", {
      title: "Синтетическая кампания", organization_name: "Чайная лавка", emotion: "care", goal: "Проверка полного сценария", offer: "Тестовое предложение", terms: "Синтетические условия",
      use_email: true, use_game: !!options.game, use_promo: true,
      starts_at: new Date(Date.now() - 60000).toISOString(), ends_at: new Date(Date.now() + 86400000).toISOString(),
    }, { "If-Match": String(c.revision) });
    expect(patch.response.status).toBe(200); c = patch.data;
    const all = (await b.call(`${path}/audience`)).data.segments.find((s: any) => s.key === "all").id;
    const put = await b.call(`${path}/materials/${all}/email`, "PUT", {
      subject: "Тема", preheader: "", headline: "Предложение", body: options.game ? "Ваш прямой код {{promo_code}}. Игра: {{game_url}}" : "Ваш код {{promo_code}}",
      cta_label: "", cta_url: "", accent: "#24565A",
    }, { "If-Match": String(c.revision) });
    expect(put.response.status).toBe(200); c = put.data;
    const mechanics = {
      direct: { kind: options.game ? "individual" : "common", common_value: options.game ? "" : "COMMON2026", prefix: "", suffix_len: 10 },
      wheel: options.game ? { title: "Проверочное колесо", description: "", max_attempts: 2, sectors: [
        { label: "Приз", prize: "Синтетический приз", weight: 10000, color: "#24565A", rule: { kind: "individual", common_value: "", prefix: "WIN-", suffix_len: 10 } },
        { label: "Нулевой сектор", prize: null, weight: 0, color: "#AABBCC", rule: null },
      ] } : null,
    };
    async function act(action: string, extra: object = {}, request_id = randomUUID(), revision?: number) {
      const out = await b.call(`${path}/workspace`, "POST", { action, request_id, ...extra }, { "If-Match": String(revision ?? c.revision) });
      if (out.data.workspace) c = out.data.workspace.campaign;
      return out;
    }
    expect((await act("mechanics", { mechanics })).response.status).toBe(200);
    const volume = await b.call(`${path}/audience/volumes`, "POST", { request_id: randomUUID(), segments: [{ segment_id: all, count: 0 }] }, { "If-Match": String(c.revision) });
    expect(volume.response.status).toBe(200);
    c = (await b.call(path)).data;
    if (options.count) {
      const out = await b.call(`${path}/audience/generate`, "POST", { request_id: randomUUID(), segment_id: all, count: options.count }, { "If-Match": String(c.revision) });
      expect(out.response.status).toBe(200);
      c = (await b.call(path)).data;
    }
    return { b, id, path, all, act, current: () => c };
  }

  function csvFile(text: string | Uint8Array, request_id = randomUUID()) {
    const form = new FormData();
    form.append("request_id", request_id);
    form.append("file", new Blob([typeof text === "string" ? text : new Uint8Array(text)], { type: "text/csv" }), "audience.csv");
    return form;
  }

  const emailFields = { subject: "Общая тема", preheader: "Анонс", headline: "Предложение", body: "Общий текст",
    cta_label: "Подробнее", cta_url: "https://example.com/?a=1&b=2", accent: "#24565A" };
  const smsFields = { subject: "", preheader: "", headline: "", body: "Общее SMS", cta_label: "", cta_url: "", accent: "#24565A" };

  it("материалы: два канала и сегмента, точный fallback all, права, стабильные ID и claim", async () => {
    const b = await new Browser().init(), foreign = await new Browser().init();
    let c = await b.draft();
    const path = `/campaigns/${c.id}`;
    const patch = async (body: object) => {
      const r = await b.call(path, "PATCH", body, { "if-match": String(c.revision) });
      expect(r.response.status).toBe(200); c = r.data;
    };
    await patch({ use_email: true, use_sms: true });
    for (const key of ["vip", "returning"]) {
      const r = await b.call(`${path}/segments`, "POST", { key, name: key, criteria: "" }, { "if-match": String(c.revision) });
      expect(r.response.status).toBe(201); c = r.data;
    }
    let snap = (await b.call(`${path}/materials`)).data;
    const all = snap.segments.find((s: any) => s.key === "all").id;
    const vip = snap.segments.find((s: any) => s.key === "vip").id;
    const returning = snap.segments.find((s: any) => s.key === "returning").id;
    const save = async (seg: string, channel: string, fields: object) => {
      const r = await b.call(`${path}/materials/${seg}/${channel}`, "PUT", fields, { "if-match": String(c.revision) });
      expect(r.response.status).toBe(200); c = r.data;
    };
    expect((await foreign.call(`${path}/materials`)).response.status).toBe(404);
    expect((await foreign.call(`${path}/materials/${all}/email`, "PUT", emailFields, { "if-match": String(c.revision) })).response.status).toBe(404);
    expect((await foreign.call(`${path}/preview`, "POST", { segment_id: all, channel: "email", material: emailFields })).response.status).toBe(404);
    expect((await foreign.call(`${path}/materials/${all}/email`, "DELETE", {}, { "if-match": String(c.revision) })).response.status).toBe(404);
    await save(all, "email", emailFields); await save(all, "sms", smsFields);
    const inherited = await b.call(`${path}/preview`, "POST", { segment_id: vip, channel: "email" });
    expect(inherited.response.status).toBe(200);
    expect(inherited.data).toMatchObject({ source_segment_id: all, subject: "Общая тема", test_only: true });
    await save(vip, "email", { ...emailFields, subject: "VIP тема", body: "VIP письмо" });
    await save(vip, "sms", { ...smsFields, body: "VIP SMS" });
    // Existence, not truthiness, selects a material: an empty own draft must not silently become all.
    await save(returning, "email", { ...emailFields, body: "" });
    const empty = (await b.call(`${path}/preview`, "POST", { segment_id: returning, channel: "email" })).data;
    expect(empty.source_segment_id).toBe(returning);
    expect(empty.warnings.join(" ")).toContain("пуст");
    let r = await b.call(`${path}/materials/${returning}/email`, "DELETE", {}, { "if-match": String(c.revision) });
    expect(r.response.status).toBe(200); c = r.data;
    expect((await b.call(`${path}/preview`, "POST", { segment_id: returning, channel: "email" })).data.source_segment_id).toBe(all);
    await save(returning, "email", { ...emailFields, subject: "Повторная покупка", body: "Второй сегмент" });
    await save(returning, "sms", { ...smsFields, body: "Второй сегмент SMS" });
    snap = (await b.call(`${path}/materials`)).data;
    expect(snap.materials).toHaveLength(6);
    const vipEmail = snap.materials.find((m: any) => m.segment_id === vip && m.channel === "email");
    await save(vip, "email", { ...vipEmail.fields, body: "Ручная правка VIP" });
    const reopened = (await b.call(`${path}/materials`)).data;
    expect(reopened.materials.find((m: any) => m.id === vipEmail.id).fields.body).toBe("Ручная правка VIP");
    expect(reopened.materials.filter((m: any) => m.id !== vipEmail.id)).toEqual(snap.materials.filter((m: any) => m.id !== vipEmail.id));
    const other = await foreign.draft();
    const alien = (await foreign.call(`/campaigns/${other.id}/materials`)).data.segments[0].id;
    expect((await b.call(`${path}/materials/${alien}/email`, "PUT", emailFields, { "if-match": String(c.revision) })).response.status).toBe(404);
    expect((await b.call(`${path}/preview`, "POST", { segment_id: alien, channel: "email" })).response.status).toBe(404);
    await b.register("materials-owner");
    expect((await b.call(`${path}/claim`, "POST")).response.status).toBe(200);
    expect((await b.call(`${path}/materials`)).data.materials).toEqual(reopened.materials);
    expect((await foreign.call(`${path}/materials`)).response.status).toBe(404);
  });

  it("предпросмотр: XSS, переменные, ссылки, строгие поля, без выдач/ссылок/TTL и readonly", async () => {
    const b = await new Browser().init();
    let c = await b.draft();
    const path = `/campaigns/${c.id}`;
    c = (await b.call(path, "PATCH", { use_email: true, use_sms: true, use_game: true, use_promo: true }, { "if-match": String(c.revision) })).data;
    const all = (await b.call(`${path}/materials`)).data.segments[0].id;
    await client!.participant.create({ data: { campaign_id: c.id, segment_id: all, external_id: "00027", origin: "csv", visits: 3 } });
    await client!.promo_rule.create({ data: { campaign_id: c.id, kind: "common", common_value: "ACTUAL-CODE-NOT-FOR-PREVIEW" } });
    const snapshot = async () => ({
      campaign: await client!.campaign.findUnique({ where: { id: c.id } }),
      participants: await client!.participant.findMany({ where: { campaign_id: c.id } }),
      codes: await client!.personal_code.count({ where: { campaign_id: c.id } }),
      spins: await client!.spin.count({ where: { campaign_id: c.id } }),
    });
    const before = await snapshot();
    const fields = { ...emailFields, body: '<img src=x onerror=alert(1)> {{promo_code}} {{game_url}}', cta_url: "{{game_url}}" };
    const body = { channel: "email", segment_id: all, material: fields };
    for (let i = 0; i < 2; i++) {
      const p = await b.call(`${path}/preview`, "POST", body);
      expect(p.response.status).toBe(200);
      expect(p.data.html).toContain("&lt;img");
      expect(p.data.html).not.toMatch(/<img|href=|ACTUAL-CODE/);
      expect(p.data.html).toContain("TEST-PROMO-CODE");
      expect(p.data.html).toContain("https://example.invalid/test-game");
    }
    expect(await snapshot()).toEqual(before);
    const bad = [
      { ...emailFields, cta_url: "javascript:alert(1)" },
      { ...emailFields, body: "{{unknown}}" },
      { ...emailFields, accent: "red;position:fixed" },
      { ...emailFields, subject: "Т".repeat(201) },
      { ...emailFields, body: "Bad\u0000text" },
      { ...emailFields, asset_id: randomUUID() },
      { ...emailFields, html: "<script>window.xss=1</script>" },
    ];
    for (const value of bad) {
      expect((await b.call(`${path}/preview`, "POST", { ...body, material: value })).response.status).toBe(422);
      expect((await b.call(`${path}/materials/${all}/email`, "PUT", value, { "if-match": String(c.revision) })).response.status).toBe(422);
    }
    expect((await b.call(`${path}/preview`, "POST", { ...body, external_id: "00027" })).response.status).toBe(422);
    expect((await b.call(`${path}/preview`, "POST", { channel: "sms", segment_id: all })).data.code).toBe("MATERIAL_MISSING");
    expect(await snapshot()).toEqual(before);
    c = (await b.call(`${path}/materials/${all}/email`, "PUT", fields, { "if-match": String(c.revision) })).data;
    c = (await b.call(path, "PATCH", { use_promo: false, use_game: false, use_sms: false }, { "if-match": String(c.revision) })).data;
    expect((await b.call(`${path}/preview`, "POST", body)).data).toMatchObject({ code: "VARIABLE_MODULE_DISABLED", field: "body" });
    expect((await b.call(`${path}/materials/${all}/sms`, "PUT", smsFields, { "if-match": String(c.revision) })).data.code).toBe("CHANNEL_DISABLED");
    expect((await b.call(`${path}/materials`)).data.materials).toHaveLength(1);
    expect((await b.call(path)).data).toMatchObject({ use_promo: false, use_game: false, use_sms: false, revision: c.revision });
    c = (await b.call(path, "PATCH", { use_promo: true, use_game: true }, { "if-match": String(c.revision) })).data;
    // Released campaigns are owned by definition; construct a valid readonly fixture.
    await b.register("materials-readonly");
    c = (await b.call(`${path}/claim`, "POST")).data;
    await client!.campaign.update({ where: { id: c.id }, data: { status: "released", released_at: new Date() } });
    expect((await b.call(`${path}/materials/${all}/email`, "PUT", fields, { "if-match": String(c.revision) })).data.code).toBe("READ_ONLY");
    expect((await b.call(`${path}/materials/${all}/email`, "DELETE", {}, { "if-match": String(c.revision) })).data.code).toBe("READ_ONLY");
    expect((await b.call(`${path}/preview`, "POST", body)).response.status).toBe(200);
    const guest = await new Browser().init(), expired = await guest.draft();
    const expiredPath = `/campaigns/${expired.id}`;
    const expiredAll = (await guest.call(`${expiredPath}/materials`)).data.segments[0].id;
    await client!.campaign.update({ where: { id: expired.id }, data: { guest_until: new Date(Date.now() - 1000) } });
    expect((await guest.call(`${expiredPath}/materials`)).data.code).toBe("GUEST_EXPIRED");
    expect((await guest.call(`${expiredPath}/preview`, "POST", { ...body, segment_id: expiredAll })).data.code).toBe("GUEST_EXPIRED");
  });

  it("материалы: запись продлевает TTL, конкурирующие версии не затирают другой канал", async () => {
    const b = await new Browser().init();
    let c = await b.draft();
    const path = `/campaigns/${c.id}`;
    c = (await b.call(path, "PATCH", { use_email: true, use_sms: true }, { "if-match": String(c.revision) })).data;
    const all = (await b.call(`${path}/materials`)).data.segments[0].id;
    await client!.campaign.update({ where: { id: c.id }, data: { guest_until: new Date(Date.now() + 60_000) } });
    const results = await Promise.all([
      b.call(`${path}/materials/${all}/email`, "PUT", emailFields, { "if-match": String(c.revision) }),
      b.call(`${path}/materials/${all}/sms`, "PUT", smsFields, { "if-match": String(c.revision) }),
    ]);
    expect(results.map(r => r.response.status).sort()).toEqual([200, 409]);
    const snap = (await b.call(`${path}/materials`)).data;
    expect(snap.materials).toHaveLength(1);
    expect(snap.campaign.revision).toBe(c.revision + 1);
    expect(new Date(snap.campaign.guest_until).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const losingChannel = snap.materials[0].channel === "sms" ? "email" : "sms";
    const fields = losingChannel === "email" ? emailFields : smsFields;
    expect((await b.call(`${path}/materials/${all}/${losingChannel}`, "PUT", fields)).response.status).toBe(422);
    const saved = await b.call(`${path}/materials/${all}/${losingChannel}`, "PUT", fields, { "if-match": String(snap.campaign.revision) });
    expect(saved.response.status).toBe(200);
    const both = (await b.call(`${path}/materials`)).data;
    expect(both.materials).toHaveLength(2);
    expect(both.materials.find((m: any) => m.id === snap.materials[0].id)).toEqual(snap.materials[0]);
  });

  it("аудитория: сегменты, all, используемые материалы и права владельца/гостя", async () => {
    const b = await new Browser().init(), stranger = await new Browser().init();
    const c = await b.draft(), path = `/campaigns/${c.id}`;
    let page = (await b.call(`${path}/audience`)).data;
    expect(page).toMatchObject({ total: 0, page: 1, page_size: 25 });
    const all = page.segments[0];
    expect(all).toMatchObject({ key: "all", in_use: false, count: 0 });
    const body = { key: "VIP-1", name: "Важные", criteria: "Тестовое условие" };
    expect((await stranger.call(`${path}/audience`)).response.status).toBe(404);
    expect((await stranger.call(`${path}/segments`, "POST", body, { "if-match": "1" })).response.status).toBe(404);
    expect((await b.call(`${path}/segments`, "POST", body)).response.status).toBe(422);
    expect((await b.call(`${path}/segments`, "POST", { ...body, key: " bad" }, { "if-match": "1" })).response.status).toBe(422);
    const created = await b.call(`${path}/segments`, "POST", body, { "if-match": "1" });
    expect(created.response.status).toBe(201);
    expect(created.data.revision).toBe(2);
    expect((await b.call(`${path}/segments`, "POST", body, { "if-match": "2" })).response.status).toBe(422);
    page = (await b.call(`${path}/audience`)).data;
    const segment = page.segments.find((s: any) => s.key === body.key);
    expect((await b.call(`${path}/segments/${all.id}`, "DELETE", undefined, { "if-match": "2" })).data.code).toBe("ALL_SEGMENT");
    expect((await b.call(`${path}/segments/${all.id}`, "PATCH", body, { "if-match": "2" })).data.code).toBe("ALL_SEGMENT");
    const renamed = await b.call(`${path}/segments/${segment.id}`, "PATCH", { ...body, name: "Постоянные" }, { "if-match": "2" });
    expect(renamed.data.revision).toBe(3);
    expect((await b.call(`${path}/segments/${segment.id}`, "DELETE", undefined, { "if-match": "2" })).data.code).toBe("REVISION_CONFLICT");
    const material = await client!.material.create({ data: { campaign_id: c.id, segment_id: segment.id, channel: "sms", body: "Синтетика" } });
    expect((await b.call(`${path}/audience`)).data.segments.find((s: any) => s.id === segment.id).in_use).toBe(true);
    expect((await b.call(`${path}/segments/${segment.id}`, "DELETE", undefined, { "if-match": "3" })).data.code).toBe("SEGMENT_IN_USE");
    await client!.material.delete({ where: { id: material.id } });
    expect((await b.call(`${path}/segments/${segment.id}`, "DELETE", undefined, { "if-match": "3" })).data.revision).toBe(4);
    await b.register("audience-owner");
    expect((await b.call(`${path}/claim`, "POST")).data.revision).toBe(5);
    expect((await b.call(`${path}/audience`)).data.campaign).toMatchObject({ campaign_number: c.campaign_number, is_guest: false });
    expect((await stranger.call(`${path}/segments`, "POST", body, { "if-match": "5" })).response.status).toBe(404);
    expect((await b.call(`${path}/segments`, "POST", body, { "if-match": "5" })).response.status).toBe(201);
  });

  it("аудитория: импорт отключён, объёмы обязательны, ID стабильны и повтор не создаёт дубликаты", async () => {
    const b = await new Browser().init(), c = await b.draft(), path = `/campaigns/${c.id}`;
    await b.call(`${path}/segments`, "POST", { key: "vip", name: "VIP", criteria: "" }, { "if-match": "1" });
    expect((await b.call(`${path}/audience/import`, "POST", csvFile("external_id\nsecret-client"), { "if-match": "2" })).response.status).toBe(410);
    const initial = (await b.call(`${path}/audience`)).data;
    const volumes = initial.segments.map((s: any) => ({ segment_id: s.id, count: s.key === "all" ? 2 : 1 }));
    const requestId = randomUUID();
    expect((await b.call(`${path}/audience/volumes`, "POST", { request_id: randomUUID(), segments: volumes.slice(0, 1) }, { "if-match": "2" })).response.status).toBe(422);
    const imported = await b.call(`${path}/audience/volumes`, "POST", { request_id: requestId, segments: volumes }, { "if-match": "2" });
    expect(imported.response.status).toBe(200);
    expect(imported.data).toEqual({ request_id: requestId, added: 3, total: 3, revision: 3 });
    // Lost response retry: obsolete If-Match returns the immutable original receipt.
    expect((await b.call(`${path}/audience/volumes`, "POST", { request_id: requestId, segments: volumes }, { "if-match": "2" })).data).toEqual(imported.data);
    expect((await b.call(`${path}/audience/volumes`, "POST", { request_id: requestId, segments: volumes.map((s: any) => ({ ...s, count: s.count + 1 })) }, { "if-match": "3" })).data.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await b.call(`${path}/audience/volumes`, "POST", { request_id: randomUUID(), segments: volumes.map((s: any) => ({ ...s, count: 0 })) }, { "if-match": "3" })).data.code).toBe("AUDIENCE_WOULD_DELETE");
    const page = (await b.call(`${path}/audience?page=1&page_size=2`)).data;
    expect(page).toMatchObject({ total: 3, filtered_total: 3, page_size: 2, campaign: { revision: 3 } });
    expect(page.participants).toHaveLength(2);
    expect((await b.call(`${path}/audience?page=2&page_size=2`)).data.participants).toHaveLength(1);
    const whole = (await b.call(`${path}/audience`)).data;
    expect(new Set(whole.participants.map((p: any) => p.external_id)).size).toBe(3);
    expect(whole.participants.every((p: any) => /^[a-f0-9-]{36}$/.test(p.external_id) && p.origin === "generated")).toBe(true);
    const vip = whole.segments.find((s: any) => s.key === "vip");
    expect((await b.call(`${path}/audience?segment_id=${vip.id}`)).data.filtered_total).toBe(1);
    expect((await b.call(`${path}/segments/${vip.id}`, "DELETE", undefined, { "if-match": "3" })).data.code).toBe("SEGMENT_IN_USE");
    expect((await b.call(`${path}/audience?page=0`)).response.status).toBe(422);
    expect((await b.call(`${path}/audience?page_size=101`)).response.status).toBe(422);
    expect((await b.call(`${path}/audience?segment_id=${randomUUID()}`)).response.status).toBe(422);
    expect(await client!.audience_operation.count({ where: { campaign_id: c.id } })).toBe(1);
    const foreign = await (await new Browser().init()).draft();
    const foreignSegment = await client!.segment.findFirstOrThrow({ where: { campaign_id: foreign.id } });
    expect((await b.call(`${path}/audience/generate`, "POST", { count: 1, segment_id: foreignSegment.id, request_id: randomUUID() }, { "if-match": "3" })).data.code).toBe("INVALID_SEGMENT");
    const increased = await b.call(`${path}/audience/volumes`, "POST", {
      request_id: randomUUID(), segments: volumes.map((s: any) => ({ ...s, count: s.count + 1 })),
    }, { "if-match": "3" });
    expect(increased.data).toMatchObject({ added: 2, total: 5, revision: 4 });
    const afterIncrease = (await b.call(`${path}/audience`)).data;
    for (const row of whole.participants) expect(afterIncrease.participants).toContainEqual(row);
    expect(afterIncrease.segments.every((s: any) => s.planned_count === s.count)).toBe(true);
  });

  it("аудитория: конкурентный повтор генерации создаёт UUID один раз, receipts изолированы и доступны только владельцу", async () => {
    const b = await new Browser().init(), c = await b.draft(), path = `/campaigns/${c.id}`;
    const all = (await b.call(`${path}/audience`)).data.segments[0];
    const body = { segment_id: all.id, count: 26, request_id: randomUUID() };
    const results = await Promise.all([1, 2].map(() => b.call(`${path}/audience/generate`, "POST", body, { "if-match": "1" })));
    expect(results.map(r => r.response.status)).toEqual([200, 200]);
    expect(results[0].data).toEqual(results[1].data);
    expect(results[0].data).toMatchObject({ added: 26, total: 26, revision: 2 });
    const participants = (await b.call(`${path}/audience?page_size=100`)).data.participants;
    expect(participants).toHaveLength(26);
    expect(new Set(participants.map((p: any) => p.external_id)).size).toBe(26);
    for (const p of participants) expect(p.external_id).toMatch(/^[0-9a-f-]{36}$/);
    const invalid = [0, -1, 1.5, 10001, "3"];
    for (const count of invalid) {
      expect((await b.call(`${path}/audience/generate`, "POST", { ...body, count, request_id: randomUUID() }, { "if-match": "2" })).response.status).toBe(422);
    }
    expect((await b.call(`${path}/audience/generate`, "POST", { ...body, count: 27 }, { "if-match": "2" })).data.code).toBe("IDEMPOTENCY_CONFLICT");
    const outsider = await new Browser().init();
    expect((await outsider.call(`${path}/audience/generate`, "POST", body, { "if-match": "1" })).response.status).toBe(404);
    await b.register("receipt-owner");
    await b.call(`${path}/claim`, "POST");
    expect((await b.call(`${path}/audience/generate`, "POST", body, { "if-match": "1" })).data).toEqual(results[0].data);
    const current = (await b.call(`${path}`)).data;
    expect(current).toMatchObject({ revision: 3, campaign_number: c.campaign_number });
    await client!.campaign.update({ where: { id: c.id }, data: { status: "stopped", released_at: new Date() } });
    expect((await b.call(`${path}/audience/generate`, "POST", { ...body, request_id: randomUUID() }, { "if-match": "3" })).data.code).toBe("READ_ONLY");
    expect((await b.call(`${path}/audience/generate`, "POST", body, { "if-match": "1" })).data).toEqual(results[0].data);
    expect(await client!.audience_operation.count({ where: { campaign_id: c.id } })).toBe(1);
  });

  it("аудитория: конкурирующие генерации соблюдают общий предел 10 000", async () => {
    const b = await new Browser().init(), c = await b.draft(), path = `/campaigns/${c.id}`;
    const all = (await b.call(`${path}/audience`)).data.segments[0];
    await client!.participant.createMany({
      data: Array.from({ length: 9999 }, (_, n) => ({ campaign_id: c.id, segment_id: all.id, external_id: `seed-${n}`, origin: "generated" })),
    });
    const generation = { segment_id: all.id, count: 1, request_id: randomUUID() };
    const secondGeneration = { ...generation, request_id: randomUUID() };
    const results = await Promise.all([
      b.call(`${path}/audience/generate`, "POST", generation, { "if-match": "1" }),
      b.call(`${path}/audience/generate`, "POST", secondGeneration, { "if-match": "1" }),
    ]);
    expect(results.map(r => r.response.status).sort()).toEqual([200, 409]);
    expect(results.find(r => r.response.ok)!.data).toMatchObject({ added: 1, total: 10000, revision: 2 });
    const loser = results[0].response.ok
      ? await b.call(`${path}/audience/generate`, "POST", secondGeneration, { "if-match": "2" })
      : await b.call(`${path}/audience/generate`, "POST", generation, { "if-match": "2" });
    expect(loser.response.status).toBe(422);
    expect(loser.data.code).toBe("AUDIENCE_LIMIT");
    expect((await b.call(`${path}/audience`)).data).toMatchObject({ total: 10000, campaign: { revision: 2 } });
    expect(await client!.audience_operation.count({ where: { campaign_id: c.id } })).toBe(1);
  }, 15000);

  it("одновременные PATCH одной revision дают 200/409, TTL продлён, чужая запись не перезаписана", async () => {
    const guest = await new Browser().init();
    const c = await guest.draft();
    await client!.campaign.update({ where: { id: c.id }, data: { guest_until: new Date(Date.now() + 60000) } });
    const replies = await Promise.all(["Первый", "Второй"].map(title =>
      guest.call(`/campaigns/${c.id}`, "PATCH", { title }, { "if-match": String(c.revision) })));
    expect(replies.map(r => r.response.status).sort()).toEqual([200, 409]);
    const winner = replies.find(r => r.response.ok)!.data;
    const loser = replies.find(r => !r.response.ok)!.data;
    expect(loser).toMatchObject({ code: "REVISION_CONFLICT", revision: c.revision + 1 });
    const { data: saved } = await guest.call(`/campaigns/${c.id}`);
    expect(saved.title).toBe(winner.title);
    expect(saved.revision).toBe(c.revision + 1);
    expect(Date.parse(saved.guest_until)).toBeGreaterThan(Date.now() + 23 * 3600_000);
  });

  it("полный вход/выход, конкурентный и повторный claim сохраняют UUID, номер и дочерние данные", async () => {
    const guest = await new Browser().init();
    const c = await guest.draft();
    expect((await guest.call(`/campaigns/${c.id}`, "PATCH", {
      title: "Настройки", emotion: "joy", use_email: true, step: 2,
    }, { "if-match": "1" })).response.status).toBe(200);
    const segment = await client!.segment.findFirstOrThrow({ where: { campaign_id: c.id } });
    const material = await client!.material.create({ data: { campaign_id: c.id, segment_id: segment.id, channel: "email", body: "Синтетический текст" } });
    const registered = await guest.register("owner");
    expect(registered.response.headers.getSetCookie().some(v => /campaign_session=.*HttpOnly.*Secure/i.test(v))).toBe(true);
    const claims = await Promise.all([guest.call(`/campaigns/${c.id}/claim`, "POST"), guest.call(`/campaigns/${c.id}/claim`, "POST")]);
    for (const r of claims) {
      expect(r.response.status).toBe(200);
      expect(r.data).toMatchObject({ id: c.id, campaign_number: c.campaign_number, revision: 3, title: "Настройки", emotion: "joy", use_email: true, step: 2, is_guest: false });
    }
    expect((await guest.call(`/campaigns/${c.id}/claim`, "POST")).data.revision).toBe(3);
    expect(await client!.segment.findUnique({ where: { id: segment.id } })).toEqual(segment);
    expect(await client!.material.findUnique({ where: { id: material.id } })).toEqual(material);
    expect((await guest.call("/auth/logout", "POST")).data.user).toBeNull();
    expect((await guest.call("/auth/session")).data.user).toBeNull();
    expect((await guest.call(`/campaigns/${c.id}`)).response.status).toBe(404);
    expect((await guest.call("/auth/login", "POST", { identity: `${nonce}-owner`, password: "wrong-password" })).response.status).toBe(401);
    expect((await guest.call("/auth/login", "POST", { identity: "unknown-synthetic", password })).response.status).toBe(401);
    expect((await guest.call("/auth/login", "POST", { identity: ` ${nonce.toUpperCase()}-OWNER `, password })).response.status).toBe(200);
    expect((await guest.call(`/campaigns/${c.id}`)).data.id).toBe(c.id);
    const other = await new Browser().init();
    await other.register("intruder");
    // Even a copied stale guest secret does not override ownership.
    expect((await other.call(`/campaigns/${c.id}/claim`, "POST")).response.status).toBe(404);
    expect((await other.call(`/campaigns/${c.id}`, "PATCH", { title: "Чужое" }, { "if-match": "3" })).response.status).toBe(404);
    expect((await other.call("/campaigns")).data).toEqual([]);
    expect((await guest.call("/campaigns")).data).toEqual(expect.arrayContaining([expect.objectContaining({ id: c.id })]));
  });

  it("два аккаунта с одним гостевым секретом не присваивают кампанию дважды", async () => {
    const a = await new Browser().init(), b = await new Browser().init();
    const c = await a.draft();
    b.cookies.set("campaign_guest", a.cookies.get("campaign_guest")!);
    await a.register("race-a"); await b.register("race-b");
    const r = await Promise.all([a.call(`/campaigns/${c.id}/claim`, "POST"), b.call(`/campaigns/${c.id}/claim`, "POST")]);
    expect(r.map(x => x.response.status).sort()).toEqual([200, 404]);
    expect((await client!.campaign.findUniqueOrThrow({ where: { id: c.id } })).revision).toBe(2);
  });

  it("отклоняет чужой/отсутствующий Origin и отсутствующий/неверный/поддельный CSRF", async () => {
    const browser = await new Browser().init();
    for (const headers of [{ origin: "https://evil.invalid" }, { origin: base.replace("http:", "https:") }, { origin: "" }, { "x-csrf-token": "" }, { "x-csrf-token": "fake.signature" }]) {
      expect((await browser.call("/campaigns", "POST", {}, headers)).response.status).toBe(403);
    }
    browser.cookies.set("campaign_csrf", "forged.signature");
    expect((await browser.call("/campaigns", "POST", {}, { "x-csrf-token": "forged.signature" })).response.status).toBe(403);
  });

  it("чужой cookie, отсутствующая версия, изменение номера и истёкший гость отклоняются", async () => {
    const a = await new Browser().init(), b = await new Browser().init();
    const c = await a.draft();
    const d = await b.draft();
    const cookie = (await b.call(`/campaigns/${d.id}`)).response;
    expect(cookie.status).toBe(200);
    expect((await b.call(`/campaigns/${c.id}`)).response.status).toBe(404);
    expect((await b.call(`/campaigns/${c.id}/claim`, "POST")).response.status).toBe(401);
    expect((await a.call(`/campaigns/${c.id}`, "PATCH", { title: "Нет версии" })).response.status).toBe(422);
    expect((await a.call(`/campaigns/${c.id}`, "PATCH", { campaign_number: 999 }, { "if-match": "1" })).response.status).toBe(422);
    await client!.campaign.update({ where: { id: c.id }, data: { guest_until: new Date(Date.now() - 1000) } });
    expect((await a.call(`/campaigns/${c.id}`)).response.status).toBe(401);
    await a.register("expired");
    expect((await a.call(`/campaigns/${c.id}/claim`, "POST")).response.status).toBe(401);
  });

  it("очистка каскадно удаляет только истёкших гостей, не сохранённые и не свежие кампании", async () => {
    const guest = await new Browser().init();
    const expired = await guest.draft(), fresh = await guest.draft();
    const all = await client!.segment.findFirstOrThrow({ where: { campaign_id: expired.id } });
    await client!.material.create({ data: { campaign_id: expired.id, segment_id: all.id, channel: "sms", body: "Тест" } });
    await client!.campaign.update({ where: { id: expired.id }, data: { guest_until: new Date(Date.now() - 1000) } });
    await guest.register("cleanup");
    const owned = await guest.draft();
    await cleanupExpiredGuests(client!);
    expect(await client!.campaign.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await client!.segment.count({ where: { campaign_id: expired.id } })).toBe(0);
    expect(await client!.material.count({ where: { campaign_id: expired.id } })).toBe(0);
    expect(await client!.campaign.findUnique({ where: { id: fresh.id } })).not.toBeNull();
    expect(await client!.campaign.findUnique({ where: { id: owned.id } })).not.toBeNull();
    expect(await cleanupExpiredGuests(client!)).toBe(0);
  });

  it("очистка пропускает строку, заблокированную claim, и не удаляет её после назначения владельца", async () => {
    const guest = await new Browser().init();
    const c = await guest.draft();
    const account = (await guest.register("locked")).data.user;
    let unlock!: () => void, locked!: () => void;
    const gate = new Promise<void>(r => { unlock = r; });
    const ready = new Promise<void>(r => { locked = r; });
    const claim = client!.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM campaign WHERE id = ${c.id}::uuid FOR UPDATE`;
      locked();
      await gate;
      await tx.campaign.update({ where: { id: c.id }, data: { owner_id: account.id, guest_hash: null, guest_until: null } });
    });
    await ready;
    try {
      // Future cutoff models expiration while an already-authorized claim holds the lock.
      await cleanupExpiredGuests(client!, new Date(Date.now() + 25 * 3600_000));
    } finally { unlock(); }
    await claim;
    await cleanupExpiredGuests(client!, new Date(Date.now() + 25 * 3600_000));
    expect((await client!.campaign.findUniqueOrThrow({ where: { id: c.id } })).owner_id).toBe(account.id);
  });

  it("общий код без аудитории: выпуск, идемпотентность, ограниченный ключ, CSV/ZIP и отзыв", async () => {
    const f = await manual();
    const before = f.current();
    const request = randomUUID();
    const launched = await f.act("release", {}, request);
    expect(launched.response.status).toBe(200);
    expect(launched.data.workspace.campaign.status).toBe("released");
    const revision = f.current().revision;
    expect((await f.act("release", {}, request, before.revision)).response.status).toBe(200);
    expect(f.current().revision).toBe(revision);
    expect(await client!.personal_code.count({ where: { campaign_id: f.id } })).toBe(0);
    const results = await f.b.call(`${f.path}/results`);
    expect(results.data.common_code).toBe("COMMON2026");
    expect(results.data.results).toEqual([]);
    const keyReq = randomUUID();
    const key = await f.act("key", { label: "CRM" }, keyReq);
    const secret = key.data.secret;
    expect(secret).toMatch(/^cvk_/);
    const keyRow = await client!.api_key.findFirstOrThrow({ where: { campaign_id: f.id } });
    expect(keyRow.secret_hash).not.toBe(secret);
    expect(JSON.stringify(key.data.workspace)).not.toContain(secret);
    const again = await f.act("key", { label: "CRM" }, keyReq, revision);
    expect(again.data.secret).toBeNull();
    const outside = await new Browser().init();
    expect((await outside.call(`${f.path}/results`, "GET", undefined, { "x-api-key": secret })).response.status).toBe(200);
    expect((await outside.call(`${f.path}/workspace`, "GET", undefined, { "x-api-key": secret })).response.status).toBe(404);
    const other = await outside.draft();
    expect((await outside.call(`/campaigns/${other.id}/results`, "GET", undefined, { "x-api-key": secret })).response.status).toBe(404);
    const csv = await fetch(`${base}/api/v1${f.path}/export?format=csv`, { headers: { "x-api-key": secret } });
    expect(csv.status).toBe(422); expect((await csv.json()).code).toBe("NO_PERSONAL_DATA");
    const zip = await fetch(`${base}/api/v1${f.path}/export?format=zip`, { headers: { "x-api-key": secret } });
    expect(zip.status).toBe(200); expect(new Uint8Array(await zip.arrayBuffer()).slice(0, 2)).toEqual(new Uint8Array([80, 75]));
    expect((await f.act("revoke", { key_id: keyRow.id })).response.status).toBe(200);
    expect((await outside.call(`${f.path}/results`, "GET", undefined, { "x-api-key": secret })).response.status).toBe(404);
    expect((await f.b.call(f.path, "PATCH", { title: "Нельзя" }, { "If-Match": String(f.current().revision) })).response.status).toBe(409);
  });

  it("игра: конкурентные попытки, атомарная выдача, GET без визита, повтор после остановки, чистая копия", async () => {
    const f = await manual({ game: true, count: 1 });
    expect((await f.act("release")).response.status).toBe(200);
    const p = await client!.participant.findFirstOrThrow({ where: { campaign_id: f.id } });
    expect(p.game_token).not.toBeNull();
    expect(await client!.personal_code.count({ where: { participant_id: p.id, spin_id: null } })).toBe(1);
    const publicClient = await new Browser().init(), game = `/game/${p.game_token}`;
    await publicClient.call(game); await publicClient.call(game);
    expect((await client!.participant.findUniqueOrThrow({ where: { id: p.id } })).visits).toBe(0);
    const visit = { request_id: randomUUID() };
    await publicClient.call(`${game}/visit`, "POST", visit); await publicClient.call(`${game}/visit`, "POST", visit);
    expect((await client!.participant.findUniqueOrThrow({ where: { id: p.id } })).visits).toBe(1);
    const firstRequest = { request_id: randomUUID() };
    const attempts = await Promise.all(Array.from({ length: 5 }, (_, i) => publicClient.call(game, "POST", i === 0 ? firstRequest : { request_id: randomUUID() })));
    expect(attempts.filter(a => a.response.status === 200)).toHaveLength(2);
    expect(await client!.spin.count({ where: { participant_id: p.id } })).toBe(2);
    expect(await client!.personal_code.count({ where: { participant_id: p.id, spin_id: { not: null } } })).toBe(2);
    const first = await client!.spin.findFirstOrThrow({ where: { participant_id: p.id }, orderBy: { number: "asc" } });
    const directBefore = (await f.b.call(`${f.path}/results`)).data.results[0].direct_code;
    const stop = await f.act("stop"); expect(stop.response.status).toBe(200);
    const replay = await publicClient.call(game, "POST", { request_id: first.request_id });
    expect(replay.response.status).toBe(200);
    expect(replay.data.request_result.id).toBe(first.id);
    expect(replay.data.can_play).toBe(false);
    expect((await publicClient.call(game, "POST", { request_id: randomUUID() })).response.status).toBe(409);
    const after = (await f.b.call(`${f.path}/results`)).data.results[0];
    expect(after.direct_code).toBe(directBefore); expect(after.attempts).toHaveLength(2);
    const ownerHeaders = { cookie: [...f.b.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
    const csv = await (await fetch(`${base}/api/v1${f.path}/export?format=csv`, { headers: ownerHeaders })).text();
    for (const exact of [after.external_id, after.game_url, after.direct_code, ...after.attempts.map((a: any) => a.code)]) expect(csv).toContain(exact);
    const zip = new Uint8Array(await (await fetch(`${base}/api/v1${f.path}/export?format=zip`, { headers: ownerHeaders })).arrayBuffer());
    const { unzipSync, strFromU8 } = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url))("fflate");
    const files = unzipSync(zip);
    expect(strFromU8(files["audience.csv"])).toBe(csv);
    const manifest = JSON.parse(strFromU8(files["campaign.json"]));
    expect(manifest.assignments.results[0].attempts).toEqual(after.attempts);
    const copy = (await f.act("duplicate")).data.campaign_copy;
    campaignIds.push(copy.id);
    expect(copy.id).not.toBe(f.id); expect(copy.campaign_number).not.toBe(f.current().campaign_number);
    expect(copy.status).toBe("draft");
    for (const table of ["participant", "spin", "personal_code", "api_key"] as const) {
      expect(await (client![table] as any).count({ where: { campaign_id: copy.id } })).toBe(0);
    }
    expect(await client!.sector.count({ where: { campaign_id: copy.id } })).toBe(2);
  });

  it("ошибка призового кода откатывает попытку, даты используют полуинтервал", async () => {
    const f = await manual({ game: true, count: 1 });
    expect((await f.act("release")).response.status).toBe(200);
    const p = await client!.participant.findFirstOrThrow({ where: { campaign_id: f.id } });
    // A trigger ONLY in the explicitly isolated test DB simulates failure after spin insert.
    await client!.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION reject_synthetic_code() RETURNS trigger AS $$ BEGIN IF NEW.campaign_id = '${f.id}'::uuid AND NEW.spin_id IS NOT NULL THEN RAISE EXCEPTION 'synthetic code failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await client!.$executeRawUnsafe("CREATE TRIGGER reject_synthetic_code BEFORE INSERT ON personal_code FOR EACH ROW EXECUTE FUNCTION reject_synthetic_code()");
    const pub = await new Browser().init(), request = { request_id: randomUUID() };
    try {
      expect((await pub.call(`/game/${p.game_token}`, "POST", request)).response.status).toBe(500);
      expect(await client!.spin.count({ where: { participant_id: p.id } })).toBe(0);
    } finally {
      await client!.$executeRawUnsafe("DROP TRIGGER reject_synthetic_code ON personal_code");
      await client!.$executeRawUnsafe("DROP FUNCTION reject_synthetic_code()");
    }
    expect((await pub.call(`/game/${p.game_token}`, "POST", request)).response.status).toBe(200);
    await client!.campaign.update({ where: { id: f.id }, data: { ends_at: new Date(Date.now() - 1000) } });
    expect((await pub.call(`/game/${p.game_token}`, "POST", { request_id: randomUUID() })).response.status).toBe(409);
    expect((await pub.call(`/game/${p.game_token}`, "POST", request)).response.status).toBe(200);
  });

  it("изображения: подпись файла, предпросмотр, замена, копирование и изоляция", async () => {
    const f = await manual();
    const other = await manual();
    const sharp = createRequire(new URL("../../artifacts/api-server/package.json", import.meta.url))("sharp");
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#24565a" } }).png().toBuffer();
    const upload = async (bytes: Uint8Array, segment = f.all) => {
      const form = new FormData(); form.append("segment_id", segment);
      form.append("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "image.png");
      return f.b.call(`${f.path}/assets`, "POST", form, { "If-Match": String((await f.b.call(f.path)).data.revision) });
    };
    expect((await upload(Buffer.from("<svg/>"))).response.status).toBe(422);
    expect((await upload(Buffer.alloc(5_000_001))).response.status).toBe(413);
    expect((await upload(png, other.all)).response.status).toBe(404);
    expect((await upload(png)).response.status).toBe(201);
    let images = await client!.asset.findMany({ where: { campaign_id: f.id } });
    expect(images).toHaveLength(1);
    const preview = await f.b.call(`${f.path}/preview`, "POST", { channel: "email", segment_id: f.all });
    expect(preview.data.html).toContain("data:image/png;base64");
    expect((await other.b.call(`${f.path}/workspace`)).response.status).toBe(404);
    const read = await fetch(`${base}/api/v1${f.path}/assets/${images[0].id}`, { headers: { cookie: [...other.b.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } });
    expect(read.status).toBe(404);
    expect((await upload(png)).response.status).toBe(201);
    images = await client!.asset.findMany({ where: { campaign_id: f.id } }); expect(images).toHaveLength(1);
    const c = (await f.b.call(f.path)).data;
    const copied = await f.b.call(`${f.path}/workspace`, "POST", { action: "duplicate", request_id: randomUUID() }, { "If-Match": String(c.revision) });
    expect(copied.response.status).toBe(200);
    const copyId = copied.data.campaign_copy.id; campaignIds.push(copyId);
    const copiedImage = await client!.asset.findFirstOrThrow({ where: { campaign_id: copyId } });
    expect(copiedImage.id).not.toBe(images[0].id);
    expect(Buffer.from(copiedImage.data).equals(Buffer.from(images[0].data))).toBe(true);
    expect((await f.b.call(`${f.path}/assets/${images[0].id}`, "DELETE", undefined, { "If-Match": String(c.revision) })).response.status).toBe(200);
    expect(await client!.asset.count({ where: { campaign_id: f.id } })).toBe(0);
    expect(await client!.asset.count({ where: { campaign_id: copyId } })).toBe(1);
  });

  it("ИИ-задача: резерв поиска и двух проходов, нет вызовов без ключа, повтор и чужой доступ", async () => {
    const f = await manual({ owner: false });
    const request_id = randomUUID(), rev = f.current().revision;
    const first = await f.b.call(`${f.path}/workspace`, "POST", { action: "generate", request_id }, { "If-Match": String(rev) });
    expect(first.response.status).toBe(200);
    await new Promise(resolve => setTimeout(resolve, 150));
    const job = await client!.campaign_job.findUniqueOrThrow({ where: { campaign_id_request_id: { campaign_id: f.id, request_id } }, include: { ai_call: true } });
    expect(job.status).toBe("failed"); expect(job.reserved_calls).toBe(3);
    expect(job.ai_call).toHaveLength(3);
    expect(job.ai_call.every(c => c.status === "reserved")).toBe(true);
    expect(await client!.assistant_usage.count({ where: { campaign_id: f.id } })).toBe(3);
    const replay = await f.b.call(`${f.path}/workspace`, "POST", { action: "generate", request_id }, { "If-Match": String(rev) });
    expect(replay.response.status).toBe(200);
    expect(await client!.campaign_job.count({ where: { campaign_id: f.id } })).toBe(1);
    expect((await f.b.call(`${f.path}/workspace`, "POST", { action: "refine", request_id }, { "If-Match": String(rev) })).response.status).toBe(409);
    const outsider = await new Browser().init();
    expect((await outsider.call(`${f.path}/workspace`)).response.status).toBe(404);
    await client!.campaign.update({ where: { id: f.id }, data: { guest_until: new Date(Date.now() - 1000) } });
    await cleanupExpiredGuests(client!);
    expect(await client!.assistant_usage.count({ where: { campaign_id: f.id } })).toBe(3);
    expect(await client!.campaign_job.count({ where: { campaign_id: f.id } })).toBe(1);
  });

  it("редакции: согласование конкретной версии, применение, устаревание и ручной путь без ИИ", async () => {
    const f = await manual(), c = f.current();
    const plan = {
      concept: "Проверяемая редакция", appeal: "Забота", rationale: c.goal, offer: c.offer, terms: c.terms,
      channels: ["sms"], email: null,
      sms: { subject: "", preheader: "", headline: "", body: "Тестовое предложение", cta_label: "", cta_url: "", accent: "#24565A" },
      cascade: [{ id: "s1", channel: "sms", delay_hours: 0, condition: "Запуск", external_event: "" }],
      mechanics: { direct: { kind: "common", common_value: "EDITION", prefix: "", suffix_len: 10 }, wheel: null },
      assumptions: [], questions: [],
    };
    // Synthetic saved model output, not represented as a live AI evaluation.
    const proposal = await client!.campaign_proposal.create({ data: {
      campaign_id: f.id, basis_revision: c.revision, status: "checked", reviewed: true, plan, findings: [],
      brief_snapshot: { organization_name: c.organization_name, goal: c.goal, emotion: c.emotion, offer: c.offer, terms: c.terms,
        starts_at: c.starts_at, ends_at: c.ends_at, use_email: c.use_email, use_sms: c.use_sms, use_game: c.use_game, use_promo: c.use_promo },
    } });
    expect((await f.act("apply", { proposal_id: proposal.id })).response.status).toBe(422);
    expect((await f.act("approve", { proposal_id: proposal.id, acknowledged: false })).response.status).toBe(422);
    expect((await f.act("approve", { proposal_id: proposal.id, acknowledged: true })).response.status).toBe(200);
    const applied = await f.act("apply", { proposal_id: proposal.id });
    expect(applied.response.status).toBe(200);
    expect(applied.data.workspace.selected_proposal_id).toBe(proposal.id);
    expect(applied.data.workspace.campaign.status).toBe("draft");
    expect(applied.data.workspace.campaign.use_sms).toBe(true);
    expect(applied.data.workspace.proposals[0].stale).toBe(false);
    expect(applied.data.workspace.proposals[0].events.map((e: any) => e.action)).toEqual(["approve", "apply"]);
    const outsider = await manual();
    expect((await outsider.act("approve", { proposal_id: proposal.id, acknowledged: true })).response.status).toBe(404);
    const edit = await f.act("edit", { proposal_id: proposal.id, plan: { ...plan, concept: "Ручная версия" } });
    expect(edit.response.status).toBe(200);
    const newer = edit.data.workspace.proposals.find((p: any) => p.id !== proposal.id);
    expect(newer.reviewed).toBe(false);
    expect((await f.act("approve", { proposal_id: newer.id, acknowledged: true })).response.status).toBe(422);
    const updated = await f.b.call(f.path, "PATCH", { goal: "Новая цель" }, { "If-Match": String(f.current().revision) });
    const ws = (await f.b.call(`${f.path}/workspace`)).data;
    expect(ws.proposals.find((p: any) => p.id === proposal.id).stale).toBe(true);
    expect((await f.act("apply", { proposal_id: proposal.id }, randomUUID(), updated.data.revision)).response.status).toBe(409);
    expect((await f.act("manual", {}, randomUUID(), updated.data.revision)).response.status).toBe(200);
    expect((await f.act("release")).response.status).toBe(200);
    expect(await client!.campaign_proposal.count({ where: { campaign_id: f.id } })).toBe(2);
  });

  it("10 000 получателей: генерация по объёму, выпуск, экспорт; граница +1 отклонена", async () => {
    const f = await manual({ game: true });
    const before = process.memoryUsage();
    const start = performance.now();
    const imported = await f.b.call(`${f.path}/audience/volumes`, "POST", { request_id: randomUUID(), segments: [{ segment_id: f.all, count: 10000 }] }, { "If-Match": String(f.current().revision) });
    const importMs = performance.now() - start;
    expect(imported.response.status).toBe(200); expect(imported.data.total).toBe(10000);
    const c = (await f.b.call(f.path)).data;
    const extra = await f.b.call(`${f.path}/audience/generate`, "POST", { request_id: randomUUID(), segment_id: f.all, count: 1 }, { "If-Match": String(c.revision) });
    expect(extra.response.status).toBe(422);
    const releaseStart = performance.now();
    const release = await f.act("release", {}, randomUUID(), c.revision);
    const releaseMs = performance.now() - releaseStart;
    expect(release.response.status).toBe(200);
    expect(await client!.personal_code.count({ where: { campaign_id: f.id, spin_id: null } })).toBe(10000);
    expect(await client!.participant.count({ where: { campaign_id: f.id, game_token: { not: null } } })).toBe(10000);
    const key = await f.act("key", { label: "benchmark" });
    const exportStart = performance.now();
    const exportResult = await fetch(`${base}/api/v1${f.path}/export?format=zip`, { headers: { "x-api-key": key.data.secret } });
    const bytes = new Uint8Array(await exportResult.arrayBuffer()), exportMs = performance.now() - exportStart;
    if (exportResult.status !== 200) console.info("Sanitized server diagnostics:", safeServerLog.slice(-3500));
    expect(exportResult.status).toBe(200); expect(bytes.length).toBeGreaterThan(10000);
    const first = await f.b.call(`${f.path}/results?limit=100`);
    expect(first.data.results).toHaveLength(100); expect(first.data.next_cursor).toBeTruthy();
    const second = await f.b.call(`${f.path}/results?limit=100&cursor=${first.data.next_cursor}`);
    expect(second.data.results).toHaveLength(100);
    expect(new Set([...first.data.results, ...second.data.results].map((r: any) => r.id)).size).toBe(200);
    const lookupId = first.data.results[0].external_id;
    expect((await f.b.call(`${f.path}/results?external_id=${encodeURIComponent(lookupId)}`)).data.results[0].external_id).toBe(lookupId);
    expect((await f.b.call(`${f.path}/results?limit=101`)).response.status).toBe(422);
    const after = process.memoryUsage();
    mkdirSync("generated-artifacts", { recursive: true });
    writeFileSync("generated-artifacts/demo-benchmark.json", JSON.stringify({
      date: new Date().toISOString(), node: process.version, cpu: cpus()[0]?.model, logical_cpus: cpus().length,
      host_memory_bytes: totalmem(), participants: 10000,
      import_ms: importMs, release_ms: releaseMs, export_zip_ms: exportMs, zip_bytes: bytes.length,
      harness_rss_before: before.rss, harness_rss_after: after.rss,
      note: "Single run, local isolated physical PostgreSQL database and real Nest HTTP; RSS belongs to test harness, not server peak.",
    }, null, 2));
  }, 120000);
});
