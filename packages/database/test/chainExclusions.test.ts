import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { listChainExclusions, seedChainExclusions, type NewChainExclusion } from "../src/chainExclusions.js";
import { openDb, type Db } from "../src/client.js";
import { chainExclusions } from "../src/schema.js";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  db.$client.close();
});

const term = (values: Partial<NewChainExclusion> & Pick<NewChainExclusion, "term">): NewChainExclusion => ({
  matchType: "word",
  country: "GLOBAL",
  category: null,
  parentCompany: null,
  active: true,
  notes: null,
  ...values,
});

describe("seedChainExclusions", () => {
  test("inserts new terms, and a rerun updates them instead of adding rows", () => {
    const rows = [term({ term: "zara" }), term({ term: "westside", country: "IN", parentCompany: "Trent" })];
    expect(seedChainExclusions(db, rows)).toEqual({ inserted: 2, updated: 0 });

    const changed = [term({ term: "zara", active: false, notes: "off" }), rows[1]!, term({ term: "zudio", country: "IN" })];
    expect(seedChainExclusions(db, changed)).toEqual({ inserted: 1, updated: 2 });

    const stored = db.select().from(chainExclusions).orderBy(chainExclusions.id).all();
    expect(stored.map(({ term, country, active, notes }) => ({ term, country, active, notes }))).toEqual([
      { term: "zara", country: "GLOBAL", active: false, notes: "off" },
      { term: "westside", country: "IN", active: true, notes: null },
      { term: "zudio", country: "IN", active: true, notes: null },
    ]);
  });

  test("the same term in two countries is two rows", () => {
    seedChainExclusions(db, [term({ term: "next" }), term({ term: "next", country: "DE" })]);
    expect(db.select().from(chainExclusions).all()).toHaveLength(2);
  });

  test("CHECK constraints reject an unknown match type or country", () => {
    const insert = (matchType: string, country: string) =>
      db.$client
        .prepare("insert into chain_exclusions (term, match_type, country) values ('x', ?, ?)")
        .run(matchType, country);
    expect(() => insert("fuzzy", "GLOBAL")).toThrow(/CHECK constraint/);
    expect(() => insert("word", "ES")).toThrow(/CHECK constraint/);
    expect(() => insert("word", "IN")).not.toThrow();
  });
});

describe("listChainExclusions", () => {
  test("returns every term, inactive ones too, in seed order", () => {
    seedChainExclusions(db, [term({ term: "zara" }), term({ term: "mango", active: false }), term({ term: "kiabi", country: "FR" })]);
    expect(listChainExclusions(db).map((row) => [row.term, row.active])).toEqual([
      ["zara", true],
      ["mango", false],
      ["kiabi", true],
    ]);
  });
});
