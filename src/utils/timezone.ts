function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatTimestampForFilename(date: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });

  const parts = formatter.formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));

  return [
    map.year,
    pad(Number(map.month)),
    pad(Number(map.day))
  ].join("-") +
    "-" +
    [pad(Number(map.hour)), pad(Number(map.minute)), pad(Number(map.second))].join("-");
}
