import { expect, test } from "bun:test";
import { searchWindows } from "./auto-close-duplicates.ts";

test("searchWindows covers every day once, in order", () => {
  const windows = searchWindows(0, 199, 90);
  expect(windows).toEqual([
    [0, 89],
    [90, 179],
    [180, 199],
  ]);
  const days = windows.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));
  expect(days).toEqual(Array.from({ length: 200 }, (_, i) => i));
});

test("searchWindows yields one window when the range fits", () => {
  expect(searchWindows(10, 10, 90)).toEqual([[10, 10]]);
  expect(searchWindows(10, 99, 90)).toEqual([[10, 99]]);
});
