import { describe, expect, it, vi } from "vitest";

import { createTripDatesTask, localDateAndMinute } from "../src/trip-dates-task.js";

const at = (iso: string): number => Date.parse(iso);

describe("Lisbon calendar for the trip-dates task", () => {
  it("reads the Lisbon date and minute, including summer time", () => {
    expect(localDateAndMinute(at("2026-11-30T00:05:00Z"))).toEqual({
      date: "2026-11-30",
      minute: 5,
    });
    // 23:30 UTC on 1 July is 00:30 on 2 July in Lisbon (UTC+1).
    expect(localDateAndMinute(at("2026-07-01T23:30:00Z"))).toEqual({
      date: "2026-07-02",
      minute: 30,
    });
  });
});

describe("trip-dates task", () => {
  it("runs at start, then once a day at 00:10 Lisbon time and not before", async () => {
    let now = at("2026-11-30T10:00:00Z");
    const port = {
      runTripDates: vi.fn(async () => ({ started: 0, ended: 0 })),
      runFollowUpTags: vi.fn(async () => 0),
    };
    const task = createTripDatesTask({ port, clock: () => now, log: vi.fn() });

    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledWith("2026-11-30");

    // Same Lisbon day: nothing more.
    now = at("2026-11-30T22:59:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);

    // Next day at 00:05 Lisbon: still too early.
    now = at("2026-12-01T00:05:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);

    // Next day at 00:10 Lisbon: due.
    now = at("2026-12-01T00:10:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(2);
    expect(port.runTripDates).toHaveBeenLastCalledWith("2026-12-01");
    expect(port.runFollowUpTags).toHaveBeenLastCalledWith("2026-12-01");
  });

  it("logs counts only, and a failure logs the kind without the driver message", async () => {
    const log = vi.fn();
    const ok = createTripDatesTask({
      port: {
        runTripDates: async () => ({ started: 2, ended: 1 }),
        runFollowUpTags: async () => 3,
      },
      clock: () => at("2026-11-30T10:00:00Z"),
      log,
    });
    await ok.tick();
    expect(log).toHaveBeenLastCalledWith({
      action: "trip_dates",
      outcome: "SUCCEEDED",
      startedCount: 2,
      endedCount: 1,
      followUpCount: 3,
    });

    const failing = vi.fn();
    const broken = createTripDatesTask({
      port: {
        runTripDates: async () => {
          throw new Error("select * from sales.lead where email = 'x@example.test'");
        },
        runFollowUpTags: async () => 0,
      },
      clock: () => at("2026-11-30T10:00:00Z"),
      log: failing,
    });
    await broken.tick();
    expect(failing).toHaveBeenLastCalledWith({
      action: "trip_dates",
      outcome: "FAILED",
      errorCode: "DATABASE_UNAVAILABLE",
    });
    expect(JSON.stringify(failing.mock.calls)).not.toContain("example.test");
  });
});
