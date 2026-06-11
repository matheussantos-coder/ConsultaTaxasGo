import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { WorkerIdentity } from "@fiscal/shared";

@Injectable()
export class WorkerIdentityService {
  private readonly identity: WorkerIdentity = {
    workerId: process.env.WORKER_ID ?? `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
    service: process.env.SERVICE_NAME_WORKER ?? "fiscal-worker"
  };

  get workerId() {
    return this.identity.workerId;
  }

  get service() {
    return this.identity.service;
  }

  getIdentity() {
    return this.identity;
  }
}
