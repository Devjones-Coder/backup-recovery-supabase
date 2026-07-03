import type { RuntimeSettings } from "../types/app";

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface ParsedClock {
  hour: number;
  minute: number;
}

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

function getZonedParts(date: Date, timeZone: string): ZonedDateParts {
  const parts = getFormatter(timeZone).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second)
  };
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - date.getTime();
}

function zonedTimeToUtc(parts: ZonedDateParts, timeZone: string): Date {
  const utcGuess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const firstOffset = getTimeZoneOffsetMs(new Date(utcGuess), timeZone);
  const firstDate = new Date(utcGuess - firstOffset);
  const secondOffset = getTimeZoneOffsetMs(firstDate, timeZone);

  return new Date(utcGuess - secondOffset);
}

function parseClock(value: string): ParsedClock {
  const [hour, minute] = value.split(":").map(Number);
  return { hour, minute };
}

function toMinutes(clock: ParsedClock): number {
  return clock.hour * 60 + clock.minute;
}

function startOfWindow(date: Date, timeZone: string, clock: ParsedClock, dayOffset = 0): Date {
  const parts = getZonedParts(date, timeZone);
  return zonedTimeToUtc(
    {
      year: parts.year,
      month: parts.month,
      day: parts.day + dayOffset,
      hour: clock.hour,
      minute: clock.minute,
      second: 0
    },
    timeZone
  );
}

export function alignDateToWindow(
  candidate: Date,
  timeZone: string,
  settings: RuntimeSettings
): Date {
  if (!settings.backupWindowStart || !settings.backupWindowEnd) {
    return candidate;
  }

  const start = parseClock(settings.backupWindowStart);
  const end = parseClock(settings.backupWindowEnd);
  const startMinutes = toMinutes(start);
  const endMinutes = toMinutes(end);
  const nowParts = getZonedParts(candidate, timeZone);
  const currentMinutes = nowParts.hour * 60 + nowParts.minute;

  if (startMinutes <= endMinutes) {
    if (currentMinutes < startMinutes) {
      return startOfWindow(candidate, timeZone, start);
    }

    if (currentMinutes > endMinutes) {
      return startOfWindow(candidate, timeZone, start, 1);
    }

    return candidate;
  }

  const insideOvernight = currentMinutes >= startMinutes || currentMinutes <= endMinutes;
  if (insideOvernight) {
    return candidate;
  }

  return startOfWindow(candidate, timeZone, start);
}
