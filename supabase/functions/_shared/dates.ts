// Strict ISO calendar date (YYYY-MM-DD) that exists, e.g. 2031-02-29 is refused.
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export const isIsoDate = (value: string): boolean => {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};
