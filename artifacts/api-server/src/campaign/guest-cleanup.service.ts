import { Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { cleanupExpiredGuests } from "./guest-cleanup";
import { logger } from "../lib/logger";

@Injectable()
export class GuestCleanupService implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  onApplicationBootstrap() {
    this.timer = setInterval(() => { void this.sweep(); }, 60_000);
    this.timer.unref();
  }

  async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      const count = await cleanupExpiredGuests();
      if (count) logger.info({ count }, "Expired guest drafts removed");
    } catch (error) {
      logger.error({ errorType: error instanceof Error ? error.name : "Unknown" }, "Guest cleanup failed; retry next minute");
    } finally {
      this.running = false;
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
