import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, sightings, startRun, type Db } from "@anazvara/database";
import type { ChainTerm } from "../../src/resolve/chains.js";
import { filterSightings } from "../../src/resolve/filterSightings.js";

const TERMS: ChainTerm[] = [{ term: "zudio", matchType: "word", country: "IN", active: true }];

let db: Db;
let runId: number;
let next = 1;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

function add(values: Partial<typeof sightings.$inferInsert> = {}) {
  return db
    .insert(sightings)
    .values({ source: "osm", externalId: `node/${next++}`, placeKey: "goa", runId, rawJson: {}, ...values })
    .returning()
    .get();
}

describe("filterSightings", () => {
  test("counts every reason and keeps every sighting in the table", () => {
    add({ name: "Nike", rawJson: { brand: "Nike", "brand:wikidata": "Q483915" } });
    add({ name: "No Nasties", rawJson: { brand: "No Nasties" } });
    add({ name: "Zudio Mapusa" });
    add({ name: "Zudio" });
    add({ name: null });
    add({ name: null, phone: "+91 98220 00000" });
    add({ name: "Rang" });

    const { decisions, summary } = filterSightings(db, ["goa"], TERMS);

    expect(summary).toEqual({
      sightings: 7,
      dropped: { "brand:wikidata": 1, "brand (no wikidata)": 1, term: 2, unnamed_no_signal: 1 },
      byTerm: { "zudio (word)": 2 },
      bareBrandNames: ["No Nasties"],
      candidates: 2,
      namePending: 1,
      placesDropped: { "brand:wikidata": 0, "brand (no wikidata)": 0, term: 0, unnamed_no_signal: 0 },
      deferred: 0,
    });
    expect(decisions.map((decision) => decision.outcome.kind)).toEqual([
      "drop",
      "drop",
      "drop",
      "drop",
      "drop",
      "candidate",
      "candidate",
    ]);
    expect(db.select().from(sightings).all()).toHaveLength(7);
    expect(db.select().from(businesses).all()).toHaveLength(0);
  });

  test("only unmerged sightings of the given places", () => {
    add({ name: "Rang" });
    add({ name: "Elsewhere", placeKey: "mumbai" });
    const merged = add({ name: "Merged" });
    const business = db
      .insert(businesses)
      .values({ name: "Merged", firstSeenRun: runId, updatedAt: "2026-11-26T00:00:00.000Z" })
      .returning()
      .get();
    db.update(sightings).set({ businessId: business.id }).where(eq(sightings.id, merged.id)).run();

    expect(filterSightings(db, ["goa"], TERMS).decisions.map((decision) => decision.name)).toEqual(["Rang"]);
    expect(filterSightings(db, [], TERMS).summary.sightings).toBe(0);
  });
});
