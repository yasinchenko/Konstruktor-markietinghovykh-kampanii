import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from "@nestjs/common";
import { Prisma } from "@workspace/db";
import type { Response } from "express";
import { logger } from "../lib/logger";

export function problem(status: number, code: string, message: string, extra: object = {}): never {
  throw new HttpException({ code, message, ...extra }, status);
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (error.getStatus() === 413) {
        const image = host.switchToHttp().getRequest<{ url: string }>().url.includes("/assets");
        response.status(413).json({ code: image ? "IMAGE_TOO_LARGE" : "CSV_TOO_LARGE", message: "Файл должен быть не больше 5 000 000 байт.", field: "file" });
        return;
      }
      response.status(error.getStatus()).json(
        typeof body === "object" && body !== null && "code" in body
          ? body
          : { code: "HTTP_ERROR", message: error.message },
      );
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      response.status(422).json({ code: "ALREADY_EXISTS", message: "Такая запись уже существует." });
      return;
    }
    // Do not log ORM errors or request bodies: they can contain credentials/PII.
    logger.error({ errorType: error instanceof Error ? error.name : "Unknown",
      errorCode: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined,
      location: error instanceof Error ? error.stack?.split("\n").find(line => line.trimStart().startsWith("at "))?.trim() : undefined,
    }, "Request failed");
    response.status(500).json({ code: "INTERNAL_ERROR", message: "Не удалось выполнить запрос. Повторите попытку." });
  }
}
