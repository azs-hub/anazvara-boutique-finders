import { describe, expect, test } from "vitest";
import { humanize, parseWhy } from "../utils/why.js";

describe("parseWhy", () => {
  test("nothing to show for an empty text", () => {
    expect(parseWhy(null)).toEqual([]);
    expect(parseWhy("  ")).toEqual([]);
  });

  test("takes a real text apart: facts, quotes and what is not proven", () => {
    const text =
      'sellsFashionOrLifestyle: yes "Elevate your style…"; multiBrand: yes "AVYA POTLI BAGS ARNA"; luxuryOrBridal: yes "Bridal Collection"; unknown: independent';
    expect(parseWhy(text)).toEqual([
      { kind: "fact", label: "Sells fashion or lifestyle", answer: "yes", quote: "Elevate your style…", tone: "good" },
      { kind: "fact", label: "Several brands", answer: "yes", quote: "AVYA POTLI BAGS ARNA", tone: "good" },
      { kind: "fact", label: "Luxury or bridal", answer: "yes", quote: "Bridal Collection", tone: "bad" },
      { kind: "unknown", labels: ["Independent"] },
    ]);
  });

  test("a quote that contains a semicolon stays in one piece", () => {
    const [item] = parseWhy('craftOrEthical: yes "Handmade; slow fashion; small batches"');
    expect(item).toMatchObject({ kind: "fact", quote: "Handmade; slow fashion; small batches" });
  });

  test("a quote that contains quotation marks stays in one piece", () => {
    const [item] = parseWhy('multiBrand: yes "Brands like "Jaali" and "Okhai" together"');
    expect(item).toMatchObject({ kind: "fact", quote: 'Brands like "Jaali" and "Okhai" together' });
  });

  test("the chain flag comes first and loses its FLAG prefix", () => {
    const items = parseWhy('FLAG possible chain (score capped at 30, check by hand); chainOrSingleBrand: yes "Our 40 stores"');
    expect(items[0]).toEqual({ kind: "flag", text: "possible chain (score capped at 30, check by hand)" });
    expect(items[1]).toMatchObject({ kind: "fact", label: "Chain or single brand", tone: "bad" });
  });

  test("several unknown criteria", () => {
    expect(parseWhy("unknown: independent, multiBrand")).toEqual([
      { kind: "unknown", labels: ["Independent", "Several brands"] },
    ]);
  });

  test.each([
    "No site text; Instagram available, check by hand",
    "Site text shows no clothing or lifestyle goods; contact available, check by hand",
    'Chain from the chain list ("gocolors")',
    "No usable site text and no way to reach the shop",
  ])("keeps the scraper's own sentences as one note: %s", (text) => {
    expect(parseWhy(text)).toEqual([{ kind: "note", text }]);
  });

  test("a fact this file does not know still shows, with a readable name", () => {
    expect(parseWhy('pricesInRange: yes "Kurtas from 2500"')[0]).toMatchObject({ label: "Prices in range", tone: "good" });
  });

  test("a no answer is kept", () => {
    expect(parseWhy('multiBrand: no "One label only"')[0]).toMatchObject({ answer: "no" });
  });
});

describe("humanize", () => {
  test("writes a camelCase name as words", () => {
    expect(humanize("cottonBlockPrintOrLinen")).toBe("Cotton block print or linen");
    expect(humanize("independent")).toBe("Independent");
  });
});
