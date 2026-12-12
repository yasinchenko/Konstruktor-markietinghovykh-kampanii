import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { type NestExpressApplication } from "@nestjs/platform-express";
import { json } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import pinoHttp from "pino-http";
import { db } from "@workspace/db";
import { logger } from "./lib/logger";
import { AppModule } from "./app.module";
import { ProblemFilter } from "./common/problem";
import { checkCsrf, readActor, signingKey, type ApiRequest } from "./common/security";
import type { Response, NextFunction } from "express";

async function main() {
  signingKey();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: false });
  app.set("trust proxy", 1);
  app.setGlobalPrefix("api");
  app.use(helmet());
  app.use(json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(pinoHttp({
    logger,
    serializers: {
      req(req) { return { id: req.id, method: req.method, url: req.url?.split("?")[0]?.replace(/(\/v1\/game\/)[^/]+/g, "$1[token]") }; },
      res(res) { return { statusCode: res.statusCode }; },
    },
  }));
  app.use(async (req: ApiRequest, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      req.actor = await readActor(req);
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) checkCsrf(req);
      next();
    } catch (error) {
      // Middleware errors are outside Nest controller exception filters.
      const fault = error as { getStatus?: () => number; getResponse?: () => unknown };
      res.status(fault.getStatus?.() ?? 500).json(fault.getResponse?.() ?? {
        code: "INTERNAL_ERROR", message: "Не удалось обработать запрос.",
      });
    }
  });
  app.useGlobalFilters(new ProblemFilter());
  app.enableShutdownHooks();
  await db.$connect();
  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1) throw new Error("PORT is required");
  await app.listen(port, "0.0.0.0");
  logger.info({ port }, "Campaign API listening");
}

main().catch(error => {
  logger.error({ errorType: error instanceof Error ? error.name : "Unknown" }, "API startup failed");
  process.exit(1);
});
