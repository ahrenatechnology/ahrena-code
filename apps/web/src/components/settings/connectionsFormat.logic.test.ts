import { describe, expect, it } from "vite-plus/test";

import { formatCountdown, formatSpan } from "./connectionsFormat.logic";

describe("formatSpan", () => {
  it.each([
    [0, "less than 1 min"],
    [14, "14 min"],
    [60, "1 h"],
    [590, "9 h 50 min"],
    [60 * 24, "1 d"],
    [60 * 27 + 5, "1 d 3 h"],
  ])("%i minutes reads %s", (minutes, expected) => {
    expect(formatSpan(minutes)).toBe(expected);
  });
});

describe("formatCountdown", () => {
  it.each([
    [582, "9:42"],
    [60, "1:00"],
    [5, "0:05"],
    [-3, "0:00"],
  ])("%i seconds reads %s", (seconds, expected) => {
    expect(formatCountdown(seconds)).toBe(expected);
  });
});
