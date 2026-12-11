import { describe, expect, test } from "vitest";
import { sameShopName } from "../../src/eval/sameShopName.js";

// Naive version only: equal after lower-casing and trimming. Add your own cases here for the challenge.
describe("sameShopName", () => {
  test("ignores case and surrounding spaces", () => {
    expect(sameShopName("Rangeela Goa", " rangeela goa ")).toBe(true);
  });

  test("a different name is different", () => {
    expect(sameShopName("Sacha's Shop", "Mindtrip")).toBe(false);
  });
});
