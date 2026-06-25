export function nowIso(date = new Date()): string {
  return date.toISOString();
}

export function hoursToMs(hours: number): number {
  return hours * 60 * 60 * 1000;
}

export function secondsToMs(seconds: number): number {
  return seconds * 1000;
}
