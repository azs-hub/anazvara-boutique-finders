import { describe, expect, test } from "vitest";
import { loadChainExclusions } from "../../src/resolve/chainCsv.js";
import {
  applicableTerms,
  findChainMatch,
  matchTerm,
  normalize,
  withoutPossessive,
  type ChainTerm,
} from "../../src/resolve/chains.js";

// The real config/chain-exclusions.csv (read from disk, no network), scoped to India.
const ALL = loadChainExclusions();
const INDIA = applicableTerms(ALL, "IN");
const matchIn = (name: string) => findChainMatch(name, INDIA)?.term;

describe("normalize", () => {
  test.each([
    ["Levi's", "levis"],
    ["Levi’s", "levis"],
    ["H&M", "h and m"],
    ["U.S. Polo Assn.", "u s polo assn"],
    ["  Marks &  Spencer  ", "marks and spencer"],
    ["Hermès", "hermes"],
    ["Galeries Lafayette — Paris", "galeries lafayette paris"],
    ["S.Oliver", "s oliver"],
    ["Westside's", "westsides"],
  ])("%j → %j", (name, expected) => {
    expect(normalize(name)).toBe(expected);
  });
});

describe("withoutPossessive", () => {
  test("drops 's at the end of a word only", () => {
    expect(withoutPossessive("Westside's")).toBe("westside");
    expect(withoutPossessive("Mustafa's Ladies And Kids Wear")).toBe("mustafa ladies and kids wear");
    expect(withoutPossessive("Levi’s")).toBe("levi");
    expect(withoutPossessive("It'sy Bitsy")).toBeUndefined();
    expect(withoutPossessive("Westside")).toBeUndefined();
  });
});

describe("matchTerm", () => {
  const term = (value: string, matchType: ChainTerm["matchType"]) => ({ term: value, matchType });

  test("exact matches the whole name only", () => {
    expect(matchTerm("Lee", term("lee", "exact"))).toBe(true);
    expect(matchTerm("Leela", term("lee", "exact"))).toBe(false);
    expect(matchTerm("Lee Cooper", term("lee", "exact"))).toBe(false);
  });

  test("prefix matches whole words at the start", () => {
    expect(matchTerm("Lifestyle", term("lifestyle", "prefix"))).toBe(true);
    expect(matchTerm("Lifestyle Stores, Mall de Goa", term("lifestyle", "prefix"))).toBe(true);
    expect(matchTerm("Coastal Lifestyle Boutique", term("lifestyle", "prefix"))).toBe(false);
    expect(matchTerm("Lifestyles Boutique", term("lifestyle", "prefix"))).toBe(false);
  });

  test("word matches whole words anywhere", () => {
    expect(matchTerm("Zudio Mapusa", term("zudio", "word"))).toBe(true);
    expect(matchTerm("The Zara Store", term("zara", "word"))).toBe(true);
    expect(matchTerm("Zarana Fashion", term("zara", "word"))).toBe(false);
  });

  test("substring matches inside words", () => {
    expect(matchTerm("Zarana Fashion", term("zara", "substring"))).toBe(true);
  });

  test("the possessive form counts for word and prefix, not exact", () => {
    expect(matchTerm("Westside's", term("westside", "word"))).toBe(true);
    expect(matchTerm("Westside's Panjim", term("westside", "prefix"))).toBe(true);
    expect(matchTerm("Max's", term("max", "exact"))).toBe(false);
  });

  test("terms are normalized too", () => {
    expect(matchTerm("H&M", term("H & M", "word"))).toBe(true);
  });
});

describe("applicableTerms", () => {
  const terms: ChainTerm[] = [
    { term: "zara", matchType: "word", country: "GLOBAL", active: true },
    { term: "mango", matchType: "word", country: "GLOBAL", active: false },
    { term: "westside", matchType: "word", country: "IN", active: true },
    { term: "kiabi", matchType: "word", country: "FR", active: true },
  ];

  test("keeps active GLOBAL terms and the target country's", () => {
    expect(applicableTerms(terms, "IN").map((term) => term.term)).toEqual(["zara", "westside"]);
    expect(applicableTerms(terms, "FR").map((term) => term.term)).toEqual(["zara", "kiabi"]);
    expect(applicableTerms(terms, undefined).map((term) => term.term)).toEqual(["zara"]);
  });
});

describe("findChainMatch with the real terms, in India", () => {
  test.each([
    ["Levi's", "levis"],
    ["H&M", "h and m"],
    ["U.S. Polo Assn.", "u s polo"],
    ["Lee Cooper", "lee cooper"],
    ["Lee", "lee"],
    ["Lifestyle", "lifestyle"],
    ["Zudio", "zudio"],
    ["Westside", "westside"],
    ["Max", "max"],
    ["Max Fashion", "max fashion"],
    ["United Colors of Benetton", "benetton"],
    ["Zara", "zara"],
    ["Zara Home", "zara home"],
    ["Zara Home Mall de Goa", "zara home"],
    ["Mark & Spencer's", "mark and spencer"],
    ["Marks & Spencer", "marks and spencer"],
  ])("%j is dropped by %j", (name, term) => {
    expect(matchIn(name)).toBe(term);
  });

  test.each([
    "Leela",
    "Leela Boutique",
    "Coastal Lifestyle Boutique",
    // Exact terms must not hit longer names.
    "Max Mara Studio",
    "Maximus Fashion",
    "Trends Boutique Panjim",
    "W Studio",
    "Next Door Boutique",
    "Only You Fashion",
    "Sosa's",
    // zara is exact: a local shop that only starts with the word is kept.
    "Zara - House of Treasure",
    "Zara Boutique",
    "Mango Tree Fashion", // mango is inactive
    "Kiabi", // FR only
  ])("%j is kept", (name) => {
    expect(matchIn(name)).toBeUndefined();
  });

  test("exact terms still drop the bare name", () => {
    for (const name of ["Trends", "W", "Next", "Only"]) expect(matchIn(name)).toBe(name.toLowerCase());
  });

  test("a trailing possessive is matched by word and prefix terms", () => {
    expect(matchIn("Westside's")).toBe("westside");
    expect(matchIn("Westside’s Mall de Goa")).toBe("westside");
    expect(matchIn("Lifestyle's")).toBe("lifestyle");
    expect(matchIn("Levi's")).toBe("levis");
  });

  test("but not by exact terms", () => {
    for (const name of ["Max's", "W's", "Next's", "Only's", "Lee's"]) expect(matchIn(name)).toBeUndefined();
  });

  test("other possessive names in the Goa data stay unmatched", () => {
    for (const name of ["Leo's silk emporium", "Sam's corner", "B9 men's store", "Wyna's Collection", "Neeman's Panaji"]) {
      expect(matchIn(name)).toBeUndefined();
    }
  });
});
