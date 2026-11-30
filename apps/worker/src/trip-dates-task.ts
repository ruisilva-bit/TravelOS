// Daily trip-date sweep: runs once at start and then every day at 00:10 Europe/Lisbon. It moves the
// cards of trips that start today or have ended, and tags quotes that wait too long for the customer.
// It logs counts only, never names, customers or quote numbers.

export const TRIP_DATES_TIME_ZONE = "Europe/Lisbon";
export const TRIP_DATES_MINUTE_OF_DAY = 10;

export interface TripDatesPort {
  readonly runTripDates: (
    today: string,
  ) => Promise<{ readonly started: number; readonly ended: number }>;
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
  // The first tick is always due, so a freshly started worker sweeps at once.
  let lastRunDate: string | null = null;
  let inFlight: Promise<void> | null = null;

  const run = async (today: string): Promise<void> => {
    try {
      const trips = await options.port.runTripDates(today);
      const followUps = await options.port.runFollowUpTags(today);
      options.log({
        action: "trip_dates",
        outcome: "SUCCEEDED",
        startedCount: trips.started,
        endedCount: trips.ended,
        followUpCount: followUps,
      });
    } catch {
      // The failure kind only: driver messages can carry query text, so they are not logged.
      options.log({ action: "trip_dates", outcome: "FAILED", errorCode: "DATABASE_UNAVAILABLE" });
    }
  };

  return {
    tick: async () => {
      if (inFlight !== null) return inFlight;
      const { date, minute } = localDateAndMinute(options.clock(), timeZone);
      const due =
        lastRunDate === null || (lastRunDate !== date && minute >= TRIP_DATES_MINUTE_OF_DAY);
      if (!due) return;
      // Recorded before the run, so a failed sweep waits for the next day instead of retrying hot.
      lastRunDate = date;
      inFlight = run(date).finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
};
