import { describe, expect, it } from "vitest";
import { nextCadenceRunAt } from "@/lib/campaigns/cadence";

describe("nextCadenceRunAt", () => {
  it("schedules a daily cadence at the requested local time", () => {
    const next = nextCadenceRunAt({
      frequency: "DAILY",
      interval: 1,
      daysOfWeek: [],
      sendTime: "09:00",
      timeZone: "Asia/Kolkata",
      startDate: "2026-12-21",
    }, new Date("2026-12-21T02:00:00.000Z"));

    expect(next).toBe("2026-12-21T03:30:00.000Z");
  });

  it("uses the selected weekdays for a weekly cadence", () => {
    const next = nextCadenceRunAt({
      frequency: "WEEKLY",
      interval: 1,
      daysOfWeek: [1, 3],
      sendTime: "09:00",
      timeZone: "Asia/Kolkata",
      startDate: "2026-12-21",
    }, new Date("2026-12-21T05:00:00.000Z"));

    expect(next).toBe("2026-12-23T03:30:00.000Z");
  });

  it("respects a two-week interval", () => {
    const next = nextCadenceRunAt({
      frequency: "WEEKLY",
      interval: 2,
      daysOfWeek: [1],
      sendTime: "09:00",
      timeZone: "Asia/Kolkata",
      startDate: "2026-12-21",
    }, new Date("2026-12-22T00:00:00.000Z"));

    expect(next).toBe("2027-01-04T03:30:00.000Z");
  });

  it("rejects weekly schedules without selected weekdays", () => {
    expect(() => nextCadenceRunAt({
      frequency: "WEEKLY",
      interval: 1,
      daysOfWeek: [],
      sendTime: "09:00",
      timeZone: "Asia/Kolkata",
      startDate: "2026-12-21",
    }, new Date("2026-12-20T00:00:00.000Z"))).toThrow(/weekday/i);
  });
});
