import { describe, expect, test } from "vitest";
import { isDue, todayText } from "../utils/followUp.js";

describe("isDue", () => {
  const today = "2026-12-13";

  test("no follow-up is never due", () => {
    expect(isDue(null, today)).toBe(false);
    expect(isDue("", today)).toBe(false);
  });

  test("a past day is due", () => {
    expect(isDue("2026-12-12", today)).toBe(true);
    expect(isDue("2025-01-01", today)).toBe(true);
  });

  test("today is due", () => {
    expect(isDue("2026-12-13", today)).toBe(true);
  });

  test("a future day is not due", () => {
    expect(isDue("2026-12-14", today)).toBe(false);
    expect(isDue("2027-01-01", today)).toBe(false);
  });

  test("works across month and year ends", () => {
    expect(isDue("2026-11-30", "2026-12-01")).toBe(true);
    expect(isDue("2027-01-01", "2026-12-31")).toBe(false);
  });
});

describe("todayText", () => {
  test("writes a local date as YYYY-MM-DD", () => {
    expect(todayText(new Date(2026, 11, 3, 23, 59))).toBe("2026-12-03");
    expect(todayText(new Date(2027, 0, 1, 0, 1))).toBe("2027-01-01");
  });
});
