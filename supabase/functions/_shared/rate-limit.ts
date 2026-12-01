// Website submissions: at most 5 stored submissions per IP hash in any rolling hour.
export const RATE_BUCKET = "submit-form";
export const SUBMISSIONS_PER_WINDOW = 5;
export const RATE_WINDOW_MS = 60 * 60 * 1000;

export const windowStart = (now: Date): Date => new Date(now.getTime() - RATE_WINDOW_MS);

export const isOverSubmissionLimit = (countInWindow: number): boolean =>
  countInWindow >= SUBMISSIONS_PER_WINDOW;
