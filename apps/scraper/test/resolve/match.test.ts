import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { closestDistanceM, compareSignals, distanceM, editDistance, nameSimilarity } from "../../src/resolve/match.js";
import { EMPTY_SIGNALS, type Signals } from "../../src/resolve/signals.js";

const { resolve } = loadConfig().app;
const signals = (values: Partial<Signals>): Signals => ({ ...EMPTY_SIGNALS, ...values });
// Assagao and a point about 11 m east, 396 m east and 20 km south.
const HERE = { lat: 15.5889, lng: 73.8112 };
const M11 = { lat: 15.5889, lng: 73.8113 };
const M400 = { lat: 15.5889, lng: 73.8149 };
const KM20 = { lat: 15.4089, lng: 73.8112 };

describe("editDistance and nameSimilarity", () => {
  test("edit distance", () => {
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("same", "same")).toBe(0);
  });

  test("similarity ignores spaces and is 1 for equal names", () => {
    expect(nameSimilarity("villa mor", "villamor")).toBe(1);
    expect(nameSimilarity("alfa textiles", "alpha textiles")).toBeGreaterThanOrEqual(resolve.possibleNameSimilarity);
    expect(nameSimilarity("alfa textiles", "alpha textiles")).toBeLessThan(resolve.mergeNameSimilarity);
    expect(nameSimilarity("ak jeans", "bk jeans")).toBeLessThan(resolve.mergeNameSimilarity);
    expect(nameSimilarity("sushant tailor", "gutudas tailor")).toBeLessThan(resolve.possibleNameSimilarity);
    expect(nameSimilarity("", "")).toBe(0);
  });
});

describe("distanceM", () => {
  test("is about right at Goa's latitude", () => {
    expect(distanceM(HERE, M11)).toBeCloseTo(10.7, 0);
    expect(distanceM(HERE, KM20)).toBeCloseTo(20_015, -2);
    expect(closestDistanceM([HERE, KM20], [M400, M11])).toBeCloseTo(10.7, 0);
    expect(closestDistanceM([], [HERE])).toBeUndefined();
  });
});

describe("compareSignals", () => {
  test.each([
    ["domains", { domains: ["rang.example"] }, "website domain rang.example"],
    ["instagram", { instagrams: ["rang"] }, "Instagram handle rang"],
    ["phone", { phones: ["919822000000"] }, "phone 919822000000"],
    ["maps place id", { placeIds: ["ChIJabc"] }, "Maps place id ChIJabc"],
  ])("HIGH on the same %s, whatever the names", (_label, shared, reason) => {
    const a = signals({ names: ["rang"], ...shared });
    const b = signals({ names: ["completely different"], ...shared });
    expect(compareSignals(a, b, resolve)).toEqual({ kind: "match", confidence: "high", reason: `same ${reason}` });
  });

  test("a shared identifier far apart is a possible match (branches), not a merge", () => {
    const a = signals({ instagrams: ["rang"], points: [HERE] });
    const b = signals({ instagrams: ["rang"], points: [KM20] });
    expect(compareSignals(a, b, resolve)).toEqual({ kind: "possible", reason: "same Instagram handle rang, but 20.0 km apart" });
    // Without a location on one side it still merges.
    expect(compareSignals(a, signals({ instagrams: ["rang"] }), resolve)).toMatchObject({ kind: "match", confidence: "high" });
  });

  test("MEDIUM on a near-identical name within the distance, or at the same address", () => {
    const a = signals({ names: ["lighthouse"], points: [HERE] });
    expect(compareSignals(a, signals({ names: ["light house"], points: [M11] }), resolve)).toEqual({
      kind: "match",
      confidence: "medium",
      reason: "similar name, 11 m apart",
    });
    expect(
      compareSignals(
        signals({ names: ["saree centre"], addresses: ["market road mapusa"] }),
        signals({ names: ["saree centre"], addresses: ["market road mapusa"], points: [KM20] }),
        resolve,
      ),
    ).toEqual({ kind: "match", confidence: "medium", reason: "similar name, same address" });
  });

  test("names that differ slightly are only a possible match, even close together", () => {
    const ak = signals({ names: ["ak jeans"], points: [HERE] });
    expect(compareSignals(ak, signals({ names: ["bk jeans"], points: [M11] }), resolve)).toEqual({
      kind: "possible",
      reason: "names differ slightly, 11 m apart",
    });
    const alfa = signals({ names: ["alfa textiles"], points: [HERE] });
    expect(compareSignals(alfa, signals({ names: ["alpha textiles"], points: [M11] }), resolve)).toMatchObject({
      kind: "possible",
    });
  });

  test("a similar name alone is only a possible match", () => {
    const a = signals({ names: ["shop"], points: [HERE] });
    expect(compareSignals(a, signals({ names: ["shop"], points: [M400] }), resolve)).toEqual({
      kind: "possible",
      reason: "similar name, 396 m apart",
    });
    expect(compareSignals(a, signals({ names: ["shop"] }), resolve)).toEqual({
      kind: "possible",
      reason: "similar name, no location on one side",
    });
  });

  test("a different phone or house number vetoes a MEDIUM merge", () => {
    const a = signals({ names: ["alfa textiles"], points: [HERE], houseNumbers: ["179"] });
    expect(compareSignals(a, signals({ names: ["alfa textiles"], points: [M11], houseNumbers: ["110"] }), resolve)).toEqual({
      kind: "possible",
      reason: "similar name, 11 m apart, but a different house number",
    });
    const b = signals({ names: ["rang"], points: [HERE], phones: ["111111111"] });
    expect(compareSignals(b, signals({ names: ["rang"], points: [M11], phones: ["222222222"] }), resolve)).toMatchObject({
      kind: "possible",
      reason: "similar name, 11 m apart, but a different phone",
    });
  });

  test("different names close together are not related", () => {
    const a = signals({ names: ["sushant tailor"], points: [HERE] });
    expect(compareSignals(a, signals({ names: ["gutudas tailor"], points: [M11] }), resolve)).toEqual({ kind: "none" });
  });
});
