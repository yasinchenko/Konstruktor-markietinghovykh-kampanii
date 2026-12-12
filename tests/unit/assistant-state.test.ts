import { describe, expect, it } from "vitest";
import type { AssistantSuggestion, MaterialInput } from "../../lib/api-client-react/src/generated/api.schemas";
import { buildInput, contentOps, stageMaterial, contextKey, describeAssistantError, hasMaterialText, isFresh, overwrites } from "../../artifacts/campaign-studio/lib/assistant-state";

const empty: MaterialInput = { subject: "", preheader: "", headline: "", body: "", cta_label: "", cta_url: "", accent: "#24565A" };
const sug = (rev: number, id = "r1"): AssistantSuggestion => ({ request_id: id, operation: "brief", segment_id: null, channel: null, basis_revision: rev, model: "m", prompt_version: "v1", proposal: { summary: "", material: null, brief: null, findings: [] } });

describe("assistant state", () => {
  it("accent alone is not text", () => {
    expect(hasMaterialText(empty)).toBe(false);
    expect(hasMaterialText({ ...empty, body: "x" })).toBe(true);
  });
  it("shorten only for sms with text", () => {
    expect(contentOps("email", { ...empty, body: "x" }).find((o) => o.op === "shorten")!.ok).toBe(false);
    expect(contentOps("sms", empty).find((o) => o.op === "shorten")!.ok).toBe(false);
    expect(contentOps("sms", { ...empty, body: "x" }).every((o) => o.ok)).toBe(true);
    expect(contentOps("email", empty).filter((o) => o.ok).map((o) => o.op)).toEqual(["generate"]);
  });
  it("shorten/tone/check need a body, not subject or CTA", () => {
    const noBody = { ...empty, subject: "S", cta_label: "Go", cta_url: "https://x.ru" };
    expect(contentOps("email", noBody).filter((o) => o.ok).map((o) => o.op)).toEqual(["generate"]);
    expect(contentOps("sms", { ...empty, body: "   " }).filter((o) => o.ok).map((o) => o.op)).toEqual(["generate"]);
    expect(contentOps("email", { ...empty, body: "b" }).filter((o) => o.ok).map((o) => o.op)).toEqual(["generate", "tone", "check"]);
  });
  it("email insert replaces every field exactly, including empty", () => {
    const cur = { ...empty, subject: "Old claim", cta_label: "Buy", cta_url: "https://x.ru", body: "old", accent: "#111111" };
    const prop = { ...empty, body: "new", accent: "bad" };
    expect(stageMaterial(cur, prop, "email")).toEqual({ ...empty, body: "new", accent: "#111111" });
    expect(stageMaterial(cur, { ...prop, accent: "#222222" }, "email").accent).toBe("#222222");
  });
  it("sms insert takes body only", () => {
    const cur = { ...empty, body: "old" };
    expect(stageMaterial(cur, { ...empty, subject: "x", body: "new" }, "sms")).toEqual({ ...empty, body: "new" });
  });
  it("overwrites counts clearing a nonempty field", () => {
    expect(overwrites({ subject: "x" }, { subject: "" }, ["subject"])).toEqual(["subject"]);
  });
  it("brief input has nulls for target fields", () => {
    expect(buildInput({ id: "a", kind: "brief", op: "check", tone: "formal", segmentId: "s", channel: "sms", material: empty }))
      .toEqual({ request_id: "a", operation: "brief", segment_id: null, channel: null, tone: "formal", material: null });
  });
  it("generate with empty material sends null", () => {
    expect(buildInput({ id: "a", kind: "content", op: "generate", tone: "neutral", segmentId: "s", channel: "email", material: empty }).material).toBeNull();
  });
  it("context key is order independent and freshness needs same key and revision", () => {
    const k = contextKey({ a: 1, b: { y: 2, x: 1 } });
    expect(contextKey({ b: { x: 1, y: 2 }, a: 1 })).toBe(k);
    const r = { suggestion: sug(3), contextKey: k, requestId: "r1" };
    expect(isFresh(r, k, 3)).toBe(true);
    expect(isFresh(r, k, 4)).toBe(false);
    expect(isFresh(r, contextKey({ a: 2 }), 3)).toBe(false);
    expect(isFresh({ ...r, suggestion: sug(3, "other") }, k, 3)).toBe(false);
  });
  it("classifies errors", () => {
    expect(describeAssistantError(409, "AI_PENDING", "", "http").sameIdCheck).toBe(true);
    expect(describeAssistantError(409, "REVISION_CONFLICT", "", "http").sameIdCheck).toBe(false);
    expect(describeAssistantError(0, "", "", "timeout").charged).toBe("maybe");
  });
  it("overwrites lists only nonempty different fields", () => {
    expect(overwrites({ a: "", b: "x", c: "y" }, { a: "1", b: "x", c: "z" }, ["a", "b", "c"])).toEqual(["c"]);
  });
});
