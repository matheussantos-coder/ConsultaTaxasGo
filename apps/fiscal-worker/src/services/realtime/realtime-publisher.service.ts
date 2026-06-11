import { Injectable, OnModuleDestroy } from "@nestjs/common";
import IORedis from "ioredis";
import {
  CONSULTATION_REALTIME_CHANNEL,
  ConsultationRealtimeEvent
} from "@fiscal/shared";

@Injectable()
export class RealtimePublisherService implements OnModuleDestroy {
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });

  async publish(event: ConsultationRealtimeEvent) {
    await this.connection.publish(CONSULTATION_REALTIME_CHANNEL, JSON.stringify(event));
  }

  async onModuleDestroy() {
    await this.connection.quit();
  }
}
