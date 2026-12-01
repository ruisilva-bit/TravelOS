import { describe, expect, it } from "vitest";

import { createGatewaySyncTask } from "../src/gateway-sync-task.js";

const counts = { pulledSubmissions: 1, errors: 0, deadLetters: 0 };

describe("gateway sync task", () => {
  it("does nothing and logs the disabled state once when the gateway is disabled", async () => {
    const logged: unknown[] = [];
    let runs = 0;
    const task = createGatewaySyncTask({
      enabled: false,
      run: async () => {
        runs += 1;
        return counts;
      },
      clock: () => 0,
      log: (record) => logged.push(record),
    });

    await task.tick();
    await task.tick();
    expect(runs).toBe(0);
    expect(logged).toEqual([{ action: "gateway_sync", outcome: "DISABLED" }]);
  });

  it("runs at start and then every 60 seconds, logging counts only", async () => {
    const logged: unknown[] = [];
    let now = 1_000;
    let runs = 0;
    const task = createGatewaySyncTask({
      enabled: true,
      run: async () => {
        runs += 1;
        return counts;
      },
      clock: () => now,
      log: (record) => logged.push(record),
    });

    await task.tick();
    now += 59_000;
    await task.tick();
    expect(runs).toBe(1);
    now += 1_000;
    await task.tick();
    expect(runs).toBe(2);
    expect(logged[0]).toEqual({
      action: "gateway_sync",
      outcome: "SUCCEEDED",
      pulledSubmissions: 1,
      pulledEvents: 0,
      refusedEvents: 0,
      pushed: 0,
      errorCount: 0,
      deadLetterCount: 0,
      purged: false,
    });
  });

  it("asks for the remote purge on the first run and then about once an hour", async () => {
    let now = 0;
    const purgeFlags: boolean[] = [];
    const task = createGatewaySyncTask({
      enabled: true,
      run: async (_now, options) => {
        purgeFlags.push(options.purge);
        return { ...counts, purged: options.purge };
      },
      clock: () => now,
      log: () => undefined,
    });

    await task.tick();
    now += 60_000;
    await task.tick();
    now += 59 * 60_000;
    await task.tick();
    expect(purgeFlags).toEqual([true, false, true]);
  });

  it("retries the purge on the next run when it did not happen", async () => {
    let now = 0;
    const purgeFlags: boolean[] = [];
    const task = createGatewaySyncTask({
      enabled: true,
      run: async (_now, options) => {
        purgeFlags.push(options.purge);
        return counts;
      },
      clock: () => now,
      log: () => undefined,
    });

    await task.tick();
    now += 60_000;
    await task.tick();
    expect(purgeFlags).toEqual([true, true]);
  });

  it("logs only the error kind when the run throws", async () => {
    const logged: unknown[] = [];
    const task = createGatewaySyncTask({
      enabled: true,
      run: async () => {
        throw new Error("connect failed for host db-secret-host with word hunter2");
      },
      clock: () => 0,
      log: (record) => logged.push(record),
    });

    await task.tick();
    expect(logged).toEqual([
      { action: "gateway_sync", outcome: "FAILED", errorCode: "SYNC_UNEXPECTED" },
    ]);
    expect(JSON.stringify(logged)).not.toContain("hunter2");
  });
});
