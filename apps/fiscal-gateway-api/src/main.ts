import { ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { Logger } from "nestjs-pino";
import { AppModule } from "./modules/app.module";

function parseCorsOrigins() {
  const configuredOrigins = [
    ...(process.env.CORS_ORIGINS?.split(",") ?? []),
    process.env.FRONTEND_ORIGIN ?? ""
  ]
    .map((origin) => origin.trim())
    .filter(Boolean);

  const staticOrigins = new Set([
    "http://localhost:3000",
    "http://localhost:3001",
    "http://localhost:3010",
    "http://localhost:3011",
    "http://localhost:3012",
    "http://localhost:3013",
    "http://localhost:3014",
    "http://localhost:3015",
    "http://localhost:3100",
    "http://localhost:4178",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:3001",
    "http://127.0.0.1:3010",
    "http://127.0.0.1:3011",
    "http://127.0.0.1:3012",
    "http://127.0.0.1:3013",
    "http://127.0.0.1:3014",
    "http://127.0.0.1:3015",
    "http://127.0.0.1:4178",
    ...configuredOrigins
  ]);

  return (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => {
    if (!origin) {
      callback(null, true);
      return;
    }

    if (staticOrigins.has(origin) || /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/i.test(origin)) {
      callback(null, true);
      return;
    }

    callback(new Error(`Origin not allowed by CORS: ${origin}`), false);
  };
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableCors({
    origin: parseCorsOrigins(),
    credentials: false,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["content-type", "authorization", "x-correlation-id", "x-internal-api-token"]
  });
  app.setGlobalPrefix("api/v1", { exclude: ["health", "ready", "metrics"] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(process.env.API_PORT ?? 3001, "0.0.0.0");
}

void bootstrap();
