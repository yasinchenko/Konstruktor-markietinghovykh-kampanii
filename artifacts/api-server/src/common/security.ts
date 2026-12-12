import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { CookieOptions, Request, Response } from "express";
import { problem } from "./problem";

export type Actor = { id: string; identity: string };
export type ApiRequest = Request & { actor: Actor | null };
export const AUTH_COOKIE = "campaign_session";
export const GUEST_COOKIE = "campaign_guest";
const CSRF_COOKIE = "campaign_csrf";

export function signingKey(): string {
  const key = process.env.JWT_SECRET ?? process.env.SESSION_SECRET;
  if (!key || key.length < 32) throw new Error("Set JWT_SECRET or SESSION_SECRET (at least 32 characters)");
  return key;
}

export function cookieOptions(path = "/api"): CookieOptions {
  return { path, httpOnly: true, secure: true, sameSite: "lax" };
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function equalSecret(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function freshSecret(): string {
  return randomBytes(32).toString("base64url");
}

function validCsrf(token: unknown): token is string {
  if (typeof token !== "string" || token.length > 200) return false;
  const [nonce, signature, rest] = token.split(".");
  return !rest && Boolean(nonce && signature) && equalSecret(
    signature, createHmac("sha256", signingKey()).update(`csrf:${nonce}`).digest("hex"),
  );
}

export function issueCsrf(req: Request, res: Response): string {
  const existing: unknown = req.cookies?.[CSRF_COOKIE];
  if (validCsrf(existing)) return existing;
  const nonce = freshSecret();
  const token = `${nonce}.${createHmac("sha256", signingKey()).update(`csrf:${nonce}`).digest("hex")}`;
  res.cookie(CSRF_COOKIE, token, { ...cookieOptions(), maxAge: 7 * 86400_000 });
  return token;
}

export function checkCsrf(req: Request): void {
  const origin = req.get("origin");
  let sameOrigin = false;
  try {
    const parsed = new URL(origin ?? "");
    const forwarded = req.get("x-forwarded-host")?.split(",")[0]?.trim();
    sameOrigin = ["http:", "https:"].includes(parsed.protocol) && parsed.protocol === `${req.protocol}:` &&
      (parsed.host === req.get("host") || parsed.host === forwarded);
  } catch { /* no valid browser origin */ }
  const token = req.get("x-csrf-token");
  const cookie: unknown = req.cookies?.[CSRF_COOKIE];
  if (!sameOrigin || !validCsrf(token) || typeof cookie !== "string" || !equalSecret(cookie, token)) {
    problem(403, "CSRF_FAILED", "Защитная проверка не пройдена. Обновите страницу и повторите действие.");
  }
}

export async function readActor(req: Request): Promise<Actor | null> {
  const token: unknown = req.cookies?.[AUTH_COOKIE];
  if (typeof token !== "string") return null;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(signingKey()), {
      algorithms: ["HS256"], issuer: "campaign-studio", audience: "campaign-author",
    });
    return typeof payload.sub === "string" && typeof payload.identity === "string"
      ? { id: payload.sub, identity: payload.identity } : null;
  } catch { return null; }
}

export async function signIn(res: Response, actor: Actor): Promise<void> {
  const token = await new SignJWT({ identity: actor.identity })
    .setProtectedHeader({ alg: "HS256" }).setSubject(actor.id)
    .setIssuer("campaign-studio").setAudience("campaign-author")
    .setIssuedAt().setExpirationTime("7d")
    .sign(new TextEncoder().encode(signingKey()));
  res.cookie(AUTH_COOKIE, token, { ...cookieOptions(), maxAge: 7 * 86400_000 });
}

export function requireActor(req: ApiRequest): Actor {
  if (!req.actor) problem(401, "LOGIN_REQUIRED", "Войдите в аккаунт, чтобы сохранить проект.");
  return req.actor;
}

// Single-instance MVP rate limit. No identities or passwords are retained.
const buckets = new Map<string, { count: number; until: number }>();
export function rateLimit(key: string, max: number, duration = 15 * 60_000): void {
  const now = Date.now();
  if (buckets.size > 10_000) {
    for (const [id, item] of buckets) if (item.until <= now) buckets.delete(id);
    if (buckets.size > 10_000) problem(429, "RATE_LIMITED", "Слишком много запросов. Повторите позже.");
  }
  const old = buckets.get(key);
  const bucket = old && old.until > now ? old : { count: 0, until: now + duration };
  buckets.set(key, bucket);
  if (++bucket.count > max) problem(429, "RATE_LIMITED", "Слишком много попыток. Повторите позже.");
}
