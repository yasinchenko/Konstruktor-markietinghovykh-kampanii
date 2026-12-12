import { Controller, Get, Module } from "@nestjs/common";
import { AccountController } from "./account/account.controller";
import { CampaignController } from "./campaign/campaign.controller";
import { GuestCleanupService } from "./campaign/guest-cleanup.service";
import { AudienceController } from "./audience/audience.controller";
import { ContentController } from "./content/content.controller";
import { AssistantController } from "./assistant/assistant.controller";
import { WorkspaceController } from "./workspace/workspace.controller";
import { AssetsController } from "./workspace/assets.controller";
import { GameController } from "./workspace/game.controller";

@Controller()
class HealthController {
  @Get("healthz")
  health() { return { status: "ok" }; }
}

@Module({ controllers: [HealthController, AccountController, CampaignController, AudienceController, ContentController, AssistantController, WorkspaceController, AssetsController, GameController], providers: [GuestCleanupService] })
export class AppModule {}
