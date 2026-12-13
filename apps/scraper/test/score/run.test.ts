import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, qualifications, setOverride, startRun, type Db } from "@anazvara/database";
import type { ScoringConfig } from "@anazvara/scoring";
import { saveSightings } from "../../src/discover/saveSightings.js";
import { PROMPT_VERSION, unknownFacts, type Facts } from "../../src/qualify/facts.js";
import type { ChainTerm } from "../../src/resolve/chains.js";
import { checkScores, scoreBusinesses } from "../../src/score/run.js";
import { staleScoreWarning } from "../../src/cli/commands.js";

const scoring: ScoringConfig = {
  weights: { women: 20, multiBrand: 20, independent: 10, aesthetic: 20, price: 15, craftNaturalSustainable: 10, contact: 5 },
  signalCredit: { yes: 1, unknown: 0.5, no: 0 },
  proofRequired: ["multiBrand"],
  highRequires: ["multiBrand"],
  thresholds: { fit: { high: 70, medium: 45 } },
};
const NOW = new Date("2026-12-12T08:00:00.000Z");

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});
afterEach(() => {
  db.$client.close();
});

function addShop(name: string, fields: Partial<typeof businesses.$inferInsert> = {}, facts?: Partial<Facts>, placeKey = "goa"): number {
  const id = db.insert(businesses).values({ name, firstSeenRun: runId, updatedAt: "2026-12-09", ...fields }).returning({ id: businesses.id }).get().id;
  const { ids } = saveSightings(db, runId, [{ source: "osm", externalId: `${placeKey}-${name}`, placeKey, name, raw: {} }]);
  db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(id, ids[0]);
  if (facts !== undefined) {
    db.insert(qualifications)
      .values({
        businessId: id,
        model: "m",
        json: { promptVersion: PROMPT_VERSION, textHash: "h", textSufficient: true, facts: { ...unknownFacts(), ...facts }, downgraded: [] },
        createdAt: "2026-12-09",
      })
      .run();
  }
  return id;
}
const yes = (quote: string) => ({ answer: "yes" as const, quote });
const shop = { sellsFashionOrLifestyle: yes("clothes") };
const row = (id: number) => db.select().from(businesses).where(eq(businesses.id, id)).get()!;

describe("scoreBusinesses", () => {
  test("saves score, fit, reason, flags, date and decision for a scored shop", () => {
    const id = addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("many designers"), womenswearOrLifestyle: yes("women") });
    const summary = scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });

    // women 20 + multi-brand 20 + independent 5 + aesthetic 10 + price 7.5 + craft 5 + contact 5 = 72.5
    expect(row(id)).toMatchObject({ score: 72.5, fit: "high", flags: [], scoredAt: NOW.toISOString(), systemDecision: "lead" });
    expect(row(id).fitReason).toMatch(/multiBrand: yes "many designers"/);
    expect(summary).toMatchObject({ shops: 1, lead: 1, high: 1 });
  });

  test("a shop with no usable text is to check: no score, decision review", () => {
    const id = addShop("InstaOnly", { instagram: "insta" });
    const summary = scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });
    expect(row(id)).toMatchObject({ score: null, fit: null, systemDecision: "review", flags: null });
    expect(row(id).fitReason).toMatch(/No site text/);
    expect(summary).toMatchObject({ review: 1, lead: 0 });
  });

  test("a shop with no way to reach it, and a chain from the chain list, are excluded", () => {
    const nobody = addShop("Nobody");
    const chain = addShop("Meena Bazaar", { instagram: "mbz" }, { ...shop, multiBrand: yes("labels") });
    const chainTerms: ChainTerm[] = [{ term: "meena bazaar", matchType: "word", country: "IN", active: true }];
    const summary = scoreBusinesses(db, { placeKey: "goa", scoring, chainTerms, now: NOW });

    expect(row(nobody)).toMatchObject({ score: null, systemDecision: "excluded" });
    expect(row(chain)).toMatchObject({ score: null, fit: null, systemDecision: "excluded" });
    expect(row(chain).fitReason).toMatch(/meena bazaar/);
    expect(summary.excluded).toBe(2);
  });

  test("a flagged chain answer keeps the shop, capped at 30, with its flag saved", () => {
    const id = addShop("Maybe Chain", { instagram: "mc" }, { ...shop, chainOrSingleBrand: yes("franchise") });
    scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });
    expect(row(id)).toMatchObject({ score: 30, fit: "low", flags: ["chain"], systemDecision: "lead" });
  });

  test("scores only the shops of the place and never a do-not-contact shop", () => {
    const here = addShop("Here", { instagram: "h" }, shop);
    const elsewhere = addShop("Elsewhere", { instagram: "e" }, shop, "mumbai");
    const blocked = addShop("Blocked", { instagram: "b", doNotContact: true }, shop);
    scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });
    expect(row(here).scoredAt).not.toBeNull();
    expect(row(elsewhere).scoredAt).toBeNull();
    expect(row(blocked).scoredAt).toBeNull();
  });

  test("rerunning with new weights changes the saved score (no model call needed)", () => {
    const id = addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });
    const before = row(id).score;
    scoreBusinesses(db, { placeKey: "goa", scoring: { ...scoring, weights: { ...scoring.weights, multiBrand: 0 } }, now: NOW });
    expect(row(id).score).toBeLessThan(before!);
  });

  test("leaves a field the user locked as it was", () => {
    const id = addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    setOverride(db, id, "fit", "high");
    db.update(businesses).set({ fit: "high" }).where(eq(businesses.id, id)).run();
    scoreBusinesses(db, { placeKey: "goa", scoring, now: NOW });
    expect(row(id).fit).toBe("high");
    expect(row(id).score).not.toBeNull();
  });
});

describe("checkScores", () => {
  const base = { placeKey: "goa", scoring };

  test("shops never scored are counted, and nothing is written", () => {
    const id = addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    expect(checkScores(db, base)).toEqual({ shops: 1, neverScored: 1, outOfDate: 0 });
    expect(row(id).scoredAt).toBeNull();
  });

  test("is clean right after score, and out of date after a weight changes", () => {
    addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    scoreBusinesses(db, { ...base, now: NOW });
    expect(checkScores(db, base)).toEqual({ shops: 1, neverScored: 0, outOfDate: 0 });

    const lighter = { ...scoring, weights: { ...scoring.weights, multiBrand: 0 } };
    expect(checkScores(db, { placeKey: "goa", scoring: lighter })).toEqual({ shops: 1, neverScored: 0, outOfDate: 1 });
  });

  test("notices a chain term added after the last score", () => {
    addShop("Meena Bazaar", { instagram: "mbz" }, { ...shop, multiBrand: yes("labels") });
    scoreBusinesses(db, { ...base, now: NOW });
    const chainTerms: ChainTerm[] = [{ term: "meena bazaar", matchType: "word", country: "IN", active: true }];
    expect(checkScores(db, { ...base, chainTerms }).outOfDate).toBe(1);
  });

  test("does not compare a column the user locked", () => {
    const id = addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    scoreBusinesses(db, { ...base, now: NOW });
    setOverride(db, id, "score", 10);
    db.update(businesses).set({ score: 10 }).where(eq(businesses.id, id)).run();
    expect(checkScores(db, base).outOfDate).toBe(0);
  });
});

describe("staleScoreWarning", () => {
  test("says nothing when the database is up to date", () => {
    expect(staleScoreWarning({ shops: 5, neverScored: 0, outOfDate: 0 }, "goa")).toEqual([]);
  });

  test("tells the person which command to run", () => {
    expect(staleScoreWarning({ shops: 5, neverScored: 1, outOfDate: 2 }, "goa")).toEqual([
      "Warning: of 5 shops, 2 are out of date and 1 were never scored in the database (this CSV is up to date, the database is not). Run: pnpm cli score --location goa",
    ]);
  });
});
