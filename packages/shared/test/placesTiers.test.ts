import { describe, expect, test } from "vitest";
import { fieldMaskTier } from "../src/placesTiers.js";

describe("fieldMaskTier", () => {
  test("the highest tier among the fields is billed", () => {
    expect(fieldMaskTier(["places.id", "nextPageToken"])).toEqual({ tier: "idsOnly" });
    expect(fieldMaskTier(["places.id", "places.displayName", "places.location", "nextPageToken"])).toEqual({ tier: "pro" });
    expect(fieldMaskTier(["places.id", "places.displayName", "places.websiteUri"])).toEqual({ tier: "enterprise" });
  });

  test("the order of the fields does not matter", () => {
    expect(fieldMaskTier(["places.websiteUri", "places.id"])).toEqual(fieldMaskTier(["places.id", "places.websiteUri"]));
  });

  test("an unknown field is reported, never guessed", () => {
    expect(fieldMaskTier(["places.id", "places.reviews", "places.photos"])).toEqual({ unknownFields: ["places.reviews", "places.photos"] });
  });

  test("an empty mask is the free tier", () => {
    expect(fieldMaskTier([])).toEqual({ tier: "idsOnly" });
  });
});
