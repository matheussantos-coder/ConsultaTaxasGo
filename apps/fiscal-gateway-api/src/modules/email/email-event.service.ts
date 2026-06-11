import { Injectable } from "@nestjs/common";
import { EmailEventType, Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

@Injectable()
export class EmailEventService {
  constructor(private readonly prisma: PrismaService) {}

  async createMany(
    emailDispatchId: string,
    source: string,
    events: Array<{
      eventType: keyof typeof EmailEventType;
      payload?: Record<string, unknown>;
      providerMessageId?: string | null;
    }>
  ) {
    const now = new Date();

    if (!events.length) {
      return [];
    }

    await this.prisma.emailEvent.createMany({
      data: events.map((event) => ({
        emailDispatchId,
        providerMessageId: event.providerMessageId ?? null,
        eventType: event.eventType,
        eventAt: now,
        source,
        payload: event.payload as Prisma.InputJsonValue | undefined
      }))
    });

    return this.prisma.emailEvent.findMany({
      where: {
        emailDispatchId
      },
      orderBy: {
        eventAt: "asc"
      }
    });
  }
}
