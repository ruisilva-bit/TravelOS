// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSuggestSearch } from "../src/catalog/use-suggest-search.js";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useSuggestSearch", () => {
  it("keeps only the answer to the latest text when responses arrive out of order", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<string[]>>>();
    const fetcher = vi.fn((text: string) => {
      const entry = deferred<string[]>();
      pending.set(text, entry);
      return entry.promise;
    });
    const { result } = renderHook(() => useSuggestSearch(fetcher));
    act(() => result.current.onInput("ho"));
    await act(async () => void vi.advanceTimersByTime(200));
    act(() => result.current.onInput("hot"));
    await act(async () => void vi.advanceTimersByTime(200));
    expect(fetcher).toHaveBeenCalledTimes(2);
    await act(async () => pending.get("hot")?.resolve(["Hotel"]));
    await act(async () => pending.get("ho")?.resolve(["Hora"])); // the older answer arrives last
    expect(result.current.items).toEqual(["Hotel"]);
  });

  it("asks nothing under 2 characters and clears the list", async () => {
    const fetcher = vi.fn(async () => ["x"]);
    const { result } = renderHook(() => useSuggestSearch(fetcher));
    act(() => result.current.onInput("h"));
    await act(async () => void vi.advanceTimersByTime(500));
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current.items).toEqual([]);
  });
});
