// Daily trip-date sweep: runs once at start and then every day at 00:10 Europe/Lisbon. It moves the
// cards of trips that have started (catching up after an outage) or have ended, and tags quotes that
// wait too long for the customer. It logs counts and failure kinds only, never names, customers or
// quote numbers.

export const TRIP_DATES_TIME_ZONE = "Europe/Lisbon";
export const TRIP_DATES_MINUTE_OF_DAY = 10;
/** A run that fails, or that failed for some Leads, is retried after this delay rather than on every tick. */
export const TRIP_DATES_RETRY_MS = 15 * 60 * 1000;

export interface TripDatesPort {
  readonly runTripDates: (
    today: string,
  ) => Promise<{ readonly started: number; readonly ended: number; readonly failed: number }>;
  readonly runFollowUpTags: (today: string) => Promise<number>;
}

export interface TripDatesTaskOptions {
  readonly port: TripDatesPort;
  readonly clock: () => number;
  readonly log: (record: unknown) => void;
  readonly timeZone?: string;
}

export interface TripDatesTask {
  /** Runs the sweep when it is due; overlapping calls share the run in flight. */
  readonly tick: () => Promise<void>;
}

/** The Lisbon calendar date (yyyy-mm-dd) and minute of the day for an instant. */
export const localDateAndMinute = (
  epochMs: number,
  timeZone: string = TRIP_DATES_TIME_ZONE,
): { readonly date: string; readonly minute: number } => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    minute: Number(value("hour")) * 60 + Number(value("minute")),
  };
};

export const createTripDatesTask = (options: TripDatesTaskOptions): TripDatesTask => {
  const timeZone = options.timeZone ?? TRIP_DATES_TIME_ZONE;
  // The Lisbon date whose sweep completed. Only a fully successful run sets it.
  let doneDate: string | null = null;
  // Earliest instant of the next attempt after a failed or partly failed run.
  let retryAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | null = null;

  const run = async (today: string): Promise<void> => {
    let succeeded = true;
    try {
      const trips = await options.port.runTripDates(today);
      if (trips.failed > 0) succeeded = false;
      options.log({
        action: "trip_dates",
        outcome: trips.failed > 0 ? "PARTIAL" : "SUCCEEDED",
        startedCount: trips.started,
        endedCount: trips.ended,
        failedCount: trips.failed,
      });
    } catch {
      succeeded = false;
      options.log({ action: "trip_dates", outcome: "FAILED", errorCode: "DATABASE_UNAVAILABLE" });
    }
    // Follow-up tagging runs even when some trip moves failed.
    try {
      const followUps = await options.port.runFollowUpTags(today);
      options.log({ action: "follow_up_tags", outcome: "SUCCEEDED", followUpCount: followUps });
    } catch {
      succeeded = false;
      options.log({
        action: "follow_up_tags",
        outcome: "FAILED",
        errorCode: "DATABASE_UNAVAILABLE",
      });
    }
    if (succeeded) {
      doneDate = today;
    } else {
      retryAt = options.clock() + TRIP_DATES_RETRY_MS;
    }
  };

  return {
    tick: async () => {
      if (inFlight !== null) return inFlight;
      const now = options.clock();
      const { date, minute } = localDateAndMinute(now, timeZone);
      if (doneDate === date) return;
      // After a completed day the next sweep waits for 00:10 Lisbon time. A worker with no completed run
      // yet sweeps at once: that is the start-up sweep.
      if (doneDate !== null && minute < TRIP_DATES_MINUTE_OF_DAY) return;
      if (now < retryAt) return;
      inFlight = run(date).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
};
