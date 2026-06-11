import { Injectable, OnModuleDestroy } from "@nestjs/common";
import IORedis from "ioredis";

@Injectable()
export class DistributedLockService implements OnModuleDestroy {
  private readonly connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
    maxRetriesPerRequest: null
  });

  async acquire(key: string, token: string, leaseMs: number) {
    const result = await this.connection.set(key, token, "PX", leaseMs, "NX");
    return result === "OK";
  }

  async renew(key: string, token: string, leaseMs: number) {
    const result = await this.connection.eval(
      `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("pexpire", KEYS[1], ARGV[2])
        end
        return 0
      `,
      1,
      key,
      token,
      String(leaseMs)
    );

    return Number(result) === 1;
  }

  async release(key: string, token: string) {
    const result = await this.connection.eval(
      `
        if redis.call("get", KEYS[1]) == ARGV[1] then
          return redis.call("del", KEYS[1])
        end
        return 0
      `,
      1,
      key,
      token
    );

    return Number(result) === 1;
  }

  async onModuleDestroy() {
    await this.connection.quit();
  }
}
