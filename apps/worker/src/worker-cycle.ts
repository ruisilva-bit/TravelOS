// One pass of the worker loop. The gateway sync is slow by nature (it talks to the internet), so it is started
// but never awaited: the other tasks, the job worker and the health files keep their rhythm while it runs.
// Its own in-flight guard makes sure only one gateway run exists at a time.

export interface WorkerCycleTasks {
  readonly quoteExpiry: { readonly tick: () => Promise<void> };
  readonly gatewaySync: { readonly tick: () => Promise<void> };
  readonly tripDates: { readonly tick: () => Promise<void> };
  readonly worker: { readonly tick: () => Promise<void> };
  readonly publishHealth: () => Promise<void>;
  readonly publishMetrics: () => Promise<void>;
}

export const runWorkerCycle = async (tasks: WorkerCycleTasks): Promise<void> => {
  await tasks.quoteExpiry.tick().catch(() => undefined);
  // Not awaited on purpose. The task logs its own failure kinds.
  void tasks.gatewaySync.tick().catch(() => undefined);
  await tasks.tripDates.tick().catch(() => undefined);
  await tasks.worker.tick().catch(() => undefined);
  await tasks.publishHealth();
  await tasks.publishMetrics();
};
