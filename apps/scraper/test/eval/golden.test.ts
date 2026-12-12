import { describe, expect, test } from "vitest";
import type { PriorityRow } from "../../src/export/priorityCsv.js";
import { goldenLines, goldenReport, lookAlikeLines, lookAlikeReport, parseGolden, parseLookAlikes, type Reference } from "../../src/eval/golden.js";

const row = (name: string, tier: PriorityRow["tier"], mapsPlaceId: string): PriorityRow => ({
  tier,
  score: null,
  name,
  city: "Goa",
  instagram: "",
  email: "",
  phone: "",
  website: "",
  why: "",
  mapsUrl: "",
  mapsPlaceId,
  hasInstagram: false,
  noGoods: false,
});

const ref = (name: string, placeId: string, place = "goa"): Reference => ({ name, place, placeId });

describe("parseGolden", () => {
  test("reads the reference stockists of every market", () => {
    const references = parseGolden({
      india: { referenceStockists: [{ name: "Rangeela Goa", place: "goa", locality: "Assagao", placeId: "p1" }], lookAlikesNo: [] },
      france: { referenceStockists: [{ name: "Maison", place: "paris", placeId: "p2" }] },
    });
    expect(references.map((reference) => reference.name)).toEqual(["Rangeela Goa", "Maison"]);
  });

  test("rejects a reference without a place id", () => {
    expect(() => parseGolden({ india: { referenceStockists: [{ name: "X", place: "goa" }] } })).toThrow();
  });
});

describe("goldenReport", () => {
  const rows = [row("Rangeela Goa", "A", "p1"), row("Mindtrip", "To check", "p4"), row("Other", "B", "p9")];

  test("finds references by place id and reports rank and tier", () => {
    const report = goldenReport([ref("Rangeela Goa", "p1"), ref("Villa Mor", "p2")], rows, "goa");
    expect(report.foundCount).toBe(1);
    expect(report.results[0]).toMatchObject({ found: true, rank: 1, tier: "A", listedAs: "Rangeela Goa", nameDiffers: false });
    expect(report.results[1]).toEqual({ reference: ref("Villa Mor", "p2"), found: false });
  });

  test("counts a reference found under another name, and says so", () => {
    const report = goldenReport([ref("Sacha's Shop", "p4")], rows, "goa");
    expect(report.foundCount).toBe(1);
    expect(report.results[0]).toMatchObject({ found: true, rank: 2, tier: "To check", listedAs: "Mindtrip", nameDiffers: true });
  });

  test("ignores references of another place", () => {
    const report = goldenReport([ref("Maison", "p1", "paris")], rows, "goa");
    expect(report.results).toEqual([]);
    expect(report.foundCount).toBe(0);
  });

  test("a row with no place id never matches", () => {
    const report = goldenReport([ref("Villa Mor", "p2")], [row("Villa Mor", "B", "")], "goa");
    expect(report.foundCount).toBe(0);
  });
});

describe("goldenLines", () => {
  test("prints the count, then one line per reference", () => {
    const rows = [row("Rangeela Goa", "A", "p1"), row("Mindtrip", "To check", "p4")];
    const lines = goldenLines(goldenReport([ref("Rangeela Goa", "p1"), ref("Sacha's Shop", "p4"), ref("Villa Mor", "p2")], rows, "goa"), "goa");
    expect(lines).toEqual([
      "Golden set (goa): 2 of 3 found in the priority list",
      "  found    Rangeela Goa  rank 1, A",
      '  found    Sacha\'s Shop  rank 2, To check  <- listed as "Mindtrip"',
      "  MISSING  Villa Mor",
    ]);
  });
});

describe("look-alikes", () => {
  const rows = [row("Rangeela Goa", "A", "p1"), row("Quiet", "C", "p2"), row("Checked", "To check", "p3"), row("Mid", "B", "p4")];

  test("reads the look-alikes of every market, none when the key is missing", () => {
    const found = parseLookAlikes({
      india: { referenceStockists: [], lookAlikesNo: [{ name: "Rangeela Goa", place: "goa", placeId: "p1" }] },
      france: { referenceStockists: [] },
    });
    expect(found.map((reference) => reference.name)).toEqual(["Rangeela Goa"]);
  });

  test("a look-alike in tier A or B is wrong; tier C, to check or absent is fine", () => {
    const report = lookAlikeReport([ref("Rangeela Goa", "p1"), ref("Quiet", "p2"), ref("Checked", "p3"), ref("Mid", "p4"), ref("Gone", "p9")], rows, "goa");
    expect(report.results.map((result) => result.passes)).toEqual([false, true, true, false, true]);
    expect(report.wrongCount).toBe(2);
  });

  test("prints a count and one line each, nothing when there is none", () => {
    expect(lookAlikeLines(lookAlikeReport([], rows, "goa"), "goa")).toEqual([]);
    expect(lookAlikeLines(lookAlikeReport([ref("Rangeela Goa", "p1"), ref("Gone", "p9")], rows, "goa"), "goa")).toEqual([
      "Look-alikes (goa): 1 of 2 wrongly in tier A or B",
      "  WRONG    Rangeela Goa  rank 1, A",
      "  ok       Gone  not in the list",
    ]);
  });
});
