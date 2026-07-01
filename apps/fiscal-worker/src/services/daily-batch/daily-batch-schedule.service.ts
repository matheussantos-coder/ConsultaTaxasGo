import { Injectable } from "@nestjs/common";

export interface DailyBatchScheduleConfig {
  enabled: boolean;
  cron: string;
  timezone: string;
}

export interface DailyBatchScheduleWindow {
  localDate: string;
  scheduledFor: Date;
  due: boolean;
}

@Injectable()
export class DailyBatchScheduleService {
  readConfig(): DailyBatchScheduleConfig {
    return {
      enabled: (process.env.DAILY_BATCH_ENABLED ?? "false").toLowerCase() === "true",
      cron: process.env.DAILY_BATCH_CRON?.trim() || "0 9 * * *",
      timezone: process.env.DAILY_BATCH_TIMEZONE?.trim() || "America/Sao_Paulo"
    };
  }

  getCurrentWindow(now = new Date(), config = this.readConfig()): DailyBatchScheduleWindow {
    const { minute, hour } = parseMinuteHourCron(config.cron);
    const local = getLocalParts(now, config.timezone);
    const scheduledFor = zonedTimeToUtc({
      timezone: config.timezone,
      year: local.year,
      month: local.month,
      day: local.day,
      hour,
      minute
    });

    return {
      localDate: `${local.year}-${pad(local.month)}-${pad(local.day)}`,
      scheduledFor,
      due: now.getTime() >= scheduledFor.getTime()
    };
  }
}

export function parseMinuteHourCron(cron: string) {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error("DAILY_BATCH_CRON must have five fields");
  }

  const [minuteRaw, hourRaw] = parts;
  if (!/^\d+$/.test(minuteRaw) || !/^\d+$/.test(hourRaw)) {
    throw new Error("DAILY_BATCH_CRON supports explicit minute and hour values");
  }

  const minute = Number(minuteRaw);
  const hour = Number(hourRaw);
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) {
    throw new Error("DAILY_BATCH_CRON minute/hour out of range");
  }

  return { minute, hour };
}

export function getLocalParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);

  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second")
  };
}

export function zonedTimeToUtc(input: {
  timezone: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}) {
  let utc = new Date(Date.UTC(input.year, input.month - 1, input.day, input.hour, input.minute, 0, 0));

  for (let iteration = 0; iteration < 3; iteration += 1) {
    const local = getLocalParts(utc, input.timezone);
    const desired = Date.UTC(input.year, input.month - 1, input.day, input.hour, input.minute, 0, 0);
    const actual = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0, 0);
    const diffMs = desired - actual;
    if (diffMs === 0) {
      return utc;
    }

    utc = new Date(utc.getTime() + diffMs);
  }

  return utc;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}
