export type CadenceFrequency = "DAILY" | "WEEKLY";

export type CadenceScheduleInput = {
  frequency: CadenceFrequency;
  interval: number;
  daysOfWeek: number[];
  sendTime: string;
  timeZone: string;
  startDate: string;
};

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
  };
}

function localDateTimeToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = target;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = localParts(new Date(guess), timeZone);
    const represented = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
    const adjustment = target - represented;
    if (adjustment === 0) break;
    guess += adjustment;
  }
  return new Date(guess);
}

function parseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error("Start date must use YYYY-MM-DD.");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.toISOString().slice(0, 10) !== value) throw new Error("Start date is invalid.");
  return date;
}

function addUtcDays(date: Date, days: number) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

export function nextCadenceRunAt(input: CadenceScheduleInput, after: Date = new Date()) {
  if (!Number.isInteger(input.interval) || input.interval < 1 || input.interval > 30) {
    throw new Error("Repeat interval must be between 1 and 30.");
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.sendTime)) {
    throw new Error("Send time must use 24-hour HH:MM format.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: input.timeZone }).format(after);
  } catch {
    throw new Error("Select a valid IANA time zone.");
  }

  const startDate = parseDate(input.startDate);
  const [hour, minute] = input.sendTime.split(":").map(Number);
  const selectedDays = [...new Set(input.daysOfWeek)];
  if (input.frequency === "WEEKLY" && (!selectedDays.length || selectedDays.some((day) => !Number.isInteger(day) || day < 0 || day > 6))) {
    throw new Error("Select at least one valid weekday for a weekly cadence.");
  }

  const startMonday = addUtcDays(startDate, -((startDate.getUTCDay() + 6) % 7));
  for (let offset = 0; offset <= 3660; offset += 1) {
    const date = addUtcDays(startDate, offset);
    if (input.frequency === "DAILY" && offset % input.interval !== 0) continue;
    if (input.frequency === "WEEKLY") {
      const monday = addUtcDays(date, -((date.getUTCDay() + 6) % 7));
      const weeksSinceStart = Math.round((monday.getTime() - startMonday.getTime()) / 604_800_000);
      if (weeksSinceStart < 0 || weeksSinceStart % input.interval !== 0 || !selectedDays.includes(date.getUTCDay())) continue;
    }

    const candidate = localDateTimeToUtc(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      hour,
      minute,
      input.timeZone,
    );
    if (candidate.getTime() > after.getTime()) return candidate.toISOString();
  }
  throw new Error("Could not calculate the next cadence date. Check the selected schedule.");
}
