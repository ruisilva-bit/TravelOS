import { describe, expect, it, vi } from "vitest";

import {
  TRIP_DATES_RETRY_MS,
  createTripDatesTask,
  localDateAndMinute,
} from "../src/trip-dates-task.js";

const at = (iso: string): number => Date.parse(iso);

const okPort = () => ({
  runTripDates: vi.fn(async () => ({ started: 0, ended: 0, failed: 0 })),
  runFollowUpTags: vi.fn(async () => 0),
});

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

describe("trip-dates task scheduling", () => {
  it("runs at start, then once a day at 00:10 Lisbon time and not before", async () => {
    let now = at("2026-11-30T10:00:00Z");
    const port = okPort();
    const task = createTripDatesTask({ port, clock: () => now, log: vi.fn() });

    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledWith("2026-11-30");

    now = at("2026-11-30T22:59:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);

    now = at("2026-12-01T00:05:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);

    now = at("2026-12-01T00:10:00Z");
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(2);
    expect(port.runTripDates).toHaveBeenLastCalledWith("2026-12-01");
    expect(port.runFollowUpTags).toHaveBeenLastCalledWith("2026-12-01");
  });

  it("a worker that is down on the start day still sweeps the next day, and the trip is caught up", async () => {
    let now = at("2026-11-30T10:00:00Z");
    const failing = {
      runTripDates: vi.fn(async () => {
        throw new Error("connection refused");
      }),
      runFollowUpTags: vi.fn(async () => 0),
    };
    const task = createTripDatesTask({ port: failing, clock: () => now, log: vi.fn() });
    await task.tick();

    // The failed start-day run is not marked done, so the next day at 00:10 the sweep runs again.
    now = at("2026-12-01T00:10:00Z");
    await task.tick();
    expect(failing.runTripDates).toHaveBeenCalledTimes(2);
    expect(failing.runTripDates).toHaveBeenLastCalledWith("2026-12-01");
  });

  it("a failed run is retried after the retry delay, not on every tick", async () => {
    let now = at("2026-11-30T10:00:00Z");
    const port = {
      runTripDates: vi.fn(async () => {
        throw new Error("down");
      }),
      runFollowUpTags: vi.fn(async () => 0),
    };
    const task = createTripDatesTask({ port, clock: () => now, log: vi.fn() });
    await task.tick();
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);

    now += TRIP_DATES_RETRY_MS;
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(2);
  });

  it("a run where some Leads failed is not complete: it is retried, and follow-up tags still run", async () => {
    let now = at("2026-11-30T10:00:00Z");
    const port = {
      runTripDates: vi.fn(async () => ({ started: 1, ended: 0, failed: 1 })),
      runFollowUpTags: vi.fn(async () => 2),
    };
    const log = vi.fn();
    const task = createTripDatesTask({ port, clock: () => now, log });
    await task.tick();
    expect(port.runFollowUpTags).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "trip_dates", outcome: "PARTIAL", failedCount: 1 }),
    );

    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(1);
    now += TRIP_DATES_RETRY_MS;
    await task.tick();
    expect(port.runTripDates).toHaveBeenCalledTimes(2);
  });

  it("logs counts only, and a failure logs the kind without the driver message", async () => {
    const log = vi.fn();
    const ok = createTripDatesTask({
      port: {
        runTripDates: async () => ({ started: 2, ended: 1, failed: 0 }),
        runFollowUpTags: async () => 3,
      },
      clock: () => at("2026-11-30T10:00:00Z"),
      log,
    });
    await ok.tick();
    expect(log).toHaveBeenCalledWith({
      action: "trip_dates",
      outcome: "SUCCEEDED",
      startedCount: 2,
      endedCount: 1,
      failedCount: 0,
    });
    expect(log).toHaveBeenLastCalledWith({
      action: "follow_up_tags",
      outcome: "SUCCEEDED",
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
    expect(failing).toHaveBeenCalledWith({
      action: "trip_dates",
      outcome: "FAILED",
      errorCode: "DATABASE_UNAVAILABLE",
    });
    expect(JSON.stringify(failing.mock.calls)).not.toContain("example.test");
  });
});
