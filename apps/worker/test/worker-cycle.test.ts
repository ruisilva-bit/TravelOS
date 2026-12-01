import { describe, expect, it } from "vitest";

import { runWorkerCycle } from "../src/worker-cycle.js";

describe("worker cycle", () => {
  it("keeps running trip dates, the job worker and the health files while a slow gateway run is in flight", async () => {
    const calls: string[] = [];
    let gatewayStarts = 0;
    const tasks = {
      quoteExpiry: { tick: async () => void calls.push("quoteExpiry") },
      // A gateway run that never finishes during this test.
      gatewaySync: {
        tick: () => {
          gatewayStarts += 1;
          calls.push("gateway");
          return new Promise<void>(() => undefined);
        },
      },
      tripDates: { tick: async () => void calls.push("tripDates") },
      worker: { tick: async () => void calls.push("worker") },
      publishHealth: async () => void calls.push("health"),
      publishMetrics: async () => void calls.push("metrics"),
    };

    await runWorkerCycle(tasks);
    await runWorkerCycle(tasks);

    expect(gatewayStarts).toBe(2);
    expect(calls.filter((call) => call === "tripDates")).toHaveLength(2);
    expect(calls.filter((call) => call === "health")).toHaveLength(2);
    expect(calls.filter((call) => call === "metrics")).toHaveLength(2);
    expect(calls.filter((call) => call === "worker")).toHaveLength(2);
  });

  it("a gateway tick that rejects does not stop the cycle", async () => {
    const calls: string[] = [];
    await runWorkerCycle({
      quoteExpiry: { tick: async () => undefined },
      gatewaySync: { tick: async () => Promise.reject(new Error("x")) },
      tripDates: { tick: async () => void calls.push("tripDates") },
      worker: { tick: async () => undefined },
      publishHealth: async () => void calls.push("health"),
      publishMetrics: async () => undefined,
    });
    expect(calls).toEqual(["tripDates", "health"]);
  });
});
