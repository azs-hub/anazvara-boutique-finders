import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { ConfigError } from "@anazvara/shared";
import { loadChainExclusions, parseChainExclusions, parseCsv } from "../../src/resolve/chainCsv.js";

const FIXTURE = readFileSync(new URL("../fixtures/chain-exclusions.csv", import.meta.url), "utf8");
const HEADER = "Term,Match type,Country,Category,Parent company,Active,Notes";

describe("parseCsv", () => {
  test("handles quoted commas, doubled quotes, CRLF and blank lines", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n\r\nd,,\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["d", "", ""],
    ]);
  });

  test("rejects an unterminated quote", () => {
    expect(() => parseCsv('a,"b')).toThrow(/unterminated/);
  });
});

describe("parseChainExclusions", () => {
  test("lowercases terms and match types, upper-cases countries and reads Active as a boolean", () => {
    expect(parseChainExclusions(FIXTURE)).toEqual([
      { term: "westside", matchType: "word", country: "IN", category: "Department store", parentCompany: "Trent (Tata)", active: true, notes: null },
      {
        term: "lifestyle",
        matchType: "prefix",
        country: "IN",
        category: "Department store",
        parentCompany: "Landmark Group",
        active: true,
        notes: "Prefix only, so 'Coastal Lifestyle Boutique' is kept",
      },
      { term: "mango", matchType: "word", country: "GLOBAL", category: "Fast fashion", parentCompany: null, active: false, notes: 'Also an ordinary word, "Mango Tree" etc.' },
      { term: "kiabi", matchType: "word", country: "FR", category: "Value fashion", parentCompany: null, active: true, notes: null },
    ]);
  });

  test("names the line of every bad row", () => {
    const text = [HEADER, "zara,word,GLOBAL,,,yes,", ",word,IN,,,true,", "next,fuzzy,XX,,,true,"].join("\n");
    const error = (() => {
      try {
        parseChainExclusions(text);
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(error?.message).toMatch(/line 2: active/);
    expect(error?.message).toMatch(/line 3: term is empty/);
    expect(error?.message).toMatch(/line 4: matchType .*; country/);
  });

  test("rejects a duplicate term in the same country and a wrong header", () => {
    expect(() => parseChainExclusions([HEADER, "zara,word,GLOBAL,,,true,", "Zara,exact,global,,,true,"].join("\n"))).toThrow(
      /line 3: "zara" \(GLOBAL\) is listed twice/,
    );
    expect(() => parseChainExclusions("Name,Type\nzara,word")).toThrow(/header must be/);
  });
});

describe("loadChainExclusions", () => {
  test("the real config file has 220 valid terms", () => {
    const terms = loadChainExclusions();
    expect(terms).toHaveLength(220);
    expect(terms.filter((term) => !term.active).map((term) => term.term)).toEqual(["duke", "mango", "adler"]);
  });

  test("zara is exact, zara home and mark and spencer are GLOBAL word terms, lee's note is right", () => {
    const find = (value: string) => loadChainExclusions().find((term) => term.term === value);
    expect(find("zara")).toMatchObject({ matchType: "exact", country: "GLOBAL", active: true });
    expect(find("zara home")).toMatchObject({ matchType: "word", country: "GLOBAL", active: true });
    expect(find("mark and spencer")).toMatchObject({ matchType: "word", country: "GLOBAL", active: true });
    expect(find("lee")?.notes).toBe("Exact: only a shop named exactly Lee. Lee Cooper has its own term.");
  });
});
