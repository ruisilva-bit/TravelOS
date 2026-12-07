// Testing Library waits 1 s by default for findBy*/waitFor. With the whole suite running in parallel a render can
// take longer than that, which made tests fail with "Unable to find role/label" although they were correct.
// A longer limit only delays a real failure; it never makes an assertion weaker.
if (typeof document !== "undefined") {
  const { configure } = await import("@testing-library/react");
  configure({ asyncUtilTimeout: 5_000 });
}
