// Periodic gateway sync (Task 9): runs every 60 seconds when the manifest enables the gateway. When it is
// disabled, or its credential is missing, the task does nothing and logs that once. It logs counts and
// error kinds only, never submissions, names or answers.

export const GATEWAY_SYNC_INTERVAL_MS = 60 * 1000;

export interface GatewaySyncRunCounts {
  readonly pulledSubmissions: number;
  readonly errors: number;
  readonly deadLetters: number;
}

export interface GatewaySyncTaskOptions {
  readonly enabled: boolean;
  readonly run: (now: number) => Promise<GatewaySyncRunCounts>;
  readonly clock: () => number;
  readonly log: (record: unknown) => void;
  readonly intervalMs?: number;
}

export interface GatewaySyncTask {
  /** Runs the sync when it is due; overlapping calls share the run in flight. */
  readonly tick: () => Promise<void>;
}

export const createGatewaySyncTask = (options: GatewaySyncTaskOptions): GatewaySyncTask => {
  const intervalMs = options.intervalMs ?? GATEWAY_SYNC_INTERVAL_MS;
  let nextRunAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | null = null;
  let loggedDisabled = false;

  if (!options.enabled) {
    return {
      tick: async () => {
        if (loggedDisabled) return;
        loggedDisabled = true;
        options.log({ action: "gateway_sync", outcome: "DISABLED" });
      },
    };
  }

  const run = async (now: number): Promise<void> => {
    try {
      const counts = await options.run(now);
      options.log({
        action: "gateway_sync",
        outcome: counts.errors === 0 ? "SUCCEEDED" : "FAILED",
        pulledSubmissions: counts.pulledSubmissions,
        errorCount: counts.errors,
        deadLetterCount: counts.deadLetters,
      });
    } catch {
      // Only the kind: driver and network messages can carry hosts or query text.
      options.log({ action: "gateway_sync", outcome: "FAILED", errorCode: "SYNC_UNEXPECTED" });
    }
  };

  return {
    tick: async () => {
      if (inFlight !== null) return inFlight;
      const now = options.clock();
      if (now < nextRunAt) return;
      // Scheduled before the run, so a failing sync waits for the next interval instead of retrying hot.
      nextRunAt = now + intervalMs;
      inFlight = run(now).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
};
