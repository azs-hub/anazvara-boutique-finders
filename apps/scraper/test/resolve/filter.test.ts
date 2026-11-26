import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { loadChainExclusions } from "../../src/resolve/chainCsv.js";
import { applicableTerms } from "../../src/resolve/chains.js";
import { classifySighting, type FilterInput, type FilterOutcome } from "../../src/resolve/filter.js";

type Fixture = FilterInput & { id: string };
const FIXTURES = JSON.parse(
  readFileSync(new URL("../fixtures/filter-sightings.json", import.meta.url), "utf8"),
) as Fixture[];
const INDIA = applicableTerms(loadChainExclusions(), "IN");

const outcome = (id: string): FilterOutcome => {
  const fixture = FIXTURES.find((candidate) => candidate.id === id);
  if (fixture === undefined) throw new Error(`no fixture ${id}`);
  return classifySighting(fixture, INDIA);
};

describe("classifySighting", () => {
  test("a. brand:wikidata drops, with or without brand", () => {
    expect(outcome("nike")).toEqual({ kind: "drop", reason: "brand:wikidata", brand: "Nike", wikidata: "Q483915" });
    expect(outcome("wikidata-only")).toMatchObject({ kind: "drop", reason: "brand:wikidata", wikidata: "Q1" });
  });

  test("b. brand without wikidata drops", () => {
    expect(outcome("bare-brand")).toEqual({ kind: "drop", reason: "brand (no wikidata)", brand: "Leo Mell" });
  });

  test("c. an active chain term drops, with the term and match type", () => {
    expect(outcome("term-word")).toEqual({ kind: "drop", reason: "term", term: "westside", matchType: "word" });
    expect(outcome("term-prefix")).toEqual({ kind: "drop", reason: "term", term: "lifestyle", matchType: "prefix" });
  });

  test("named shops that match nothing are candidates", () => {
    expect(outcome("kept-prefix")).toEqual({ kind: "candidate", namePending: false });
    expect(outcome("kept-exact")).toEqual({ kind: "candidate", namePending: false });
  });

  test("d. unnamed with a brand tag drops, even with a contact", () => {
    expect(outcome("unnamed-brand")).toMatchObject({ kind: "drop", reason: "brand (no wikidata)", brand: "Zudio" });
    expect(outcome("unnamed-brand-en")).toMatchObject({ kind: "drop", reason: "brand (no wikidata)", brand: "Zudio" });
  });

  test("d. unnamed with no website, Instagram, phone or email is not a prospect", () => {
    expect(outcome("unnamed-bare")).toEqual({ kind: "drop", reason: "unnamed_no_signal" });
    // Blank values are not signals, and a blank name is no name.
    expect(outcome("unnamed-blank-signal")).toEqual({ kind: "drop", reason: "unnamed_no_signal" });
  });

  test("d. unnamed with a contact signal is a candidate with its name pending, for review", () => {
    const pending = { kind: "candidate", namePending: true, systemDecision: "review" };
    expect(outcome("unnamed-phone")).toEqual(pending);
    expect(outcome("unnamed-email")).toEqual(pending);
  });

  test("the order is a, b, c: a brand tag wins over a term", () => {
    const zudio = { name: "Zudio", website: null, instagram: null, phone: null };
    expect(classifySighting({ ...zudio, rawJson: { brand: "Zudio", "brand:wikidata": "Q123375926" } }, INDIA)).toMatchObject({
      reason: "brand:wikidata",
    });
    expect(classifySighting({ ...zudio, rawJson: {} }, INDIA)).toMatchObject({ reason: "term", term: "zudio" });
  });

  test("raw_json that is not an object is read as no tags", () => {
    expect(classifySighting({ name: "Rang", website: null, instagram: null, phone: null, rawJson: null }, INDIA)).toEqual({
      kind: "candidate",
      namePending: false,
    });
  });

  test("only terms passed in count: inactive or other-country terms are scoped out before", () => {
    const kiabi = { name: "Kiabi", website: null, instagram: null, phone: null, rawJson: {} };
    expect(classifySighting(kiabi, INDIA).kind).toBe("candidate");
    expect(classifySighting(kiabi, applicableTerms(loadChainExclusions(), "FR"))).toMatchObject({ term: "kiabi" });
  });
});
