import { Controller, Get, Post, Req, Res } from "@nestjs/common";
import type { Response } from "express";
import { db } from "@workspace/db";
import { LoginAccountBody, RegisterAccountBody } from "@workspace/api-zod";
import { hash, verify, argon2id } from "argon2";
import { AUTH_COOKIE, cookieOptions, issueCsrf, rateLimit, signIn, type ApiRequest } from "../common/security";
import { problem } from "../common/problem";

@Controller("v1/auth")
export class AccountController {
  @Get("session")
  session(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    return { user: req.actor, csrf_token: issueCsrf(req, res) };
  }

  @Post("register")
  async register(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    rateLimit(`register:${req.ip}`, 12);
    const parsed = RegisterAccountBody.safeParse(req.body);
    if (!parsed.success) problem(422, "INVALID_CREDENTIALS", "Укажите логин от 3 символов и пароль от 8 до 128 символов.");
    const identity = parsed.data.identity.trim().toLowerCase();
    if (identity.length < 3 || /[\s\x00-\x1f\x7f]/u.test(identity)) {
      problem(422, "INVALID_IDENTITY", "Логин или email не должен содержать пробелы и управляющие символы.", { field: "identity" });
    }
    const password_hash = await hash(parsed.data.password, {
      type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
    });
    if (await db.author_account.findUnique({ where: { identity }, select: { id: true } })) {
      problem(422, "IDENTITY_TAKEN", "Этот логин или email уже занят.", { field: "identity" });
    }
    const user = await db.author_account.create({
      data: { identity, password_hash }, select: { id: true, identity: true },
    });
    await signIn(res, user);
    return { user, csrf_token: issueCsrf(req, res) };
  }

  @Post("login")
  async login(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    res.status(200);
    rateLimit(`login:${req.ip}`, 25);
    const parsed = LoginAccountBody.safeParse(req.body);
    if (!parsed.success) problem(401, "LOGIN_FAILED", "Неверный логин или пароль.");
    const identity = parsed.data.identity.trim().toLowerCase();
    const account = await db.author_account.findUnique({ where: { identity } });
    // Perform an equivalent Argon2 operation even when the identity is unknown.
    const valid = account
      ? await verify(account.password_hash, parsed.data.password)
      : (await hash(parsed.data.password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }), false);
    if (!valid || !account) problem(401, "LOGIN_FAILED", "Неверный логин или пароль.");
    const user = { id: account.id, identity: account.identity };
    await signIn(res, user);
    return { user, csrf_token: issueCsrf(req, res) };
  }

  @Post("logout")
  logout(@Req() req: ApiRequest, @Res({ passthrough: true }) res: Response) {
    res.status(200);
    res.clearCookie(AUTH_COOKIE, cookieOptions());
    return { user: null, csrf_token: issueCsrf(req, res) };
  }
}
