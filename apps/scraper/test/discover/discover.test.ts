import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadConfig, findPlace, type Place } from "@anazvara/shared";
import { markQueryDone, openDb, sightings, startRun, type Db } from "@anazvara/database";
import { discover, queriesFor } from "../../src/discover/discover.js";
import type { SiteRead } from "../../src/enrich/readSite.js";
import type { Provider, ProviderQuery, Sighting } from "../../src/providers/types.js";
import { BudgetGuard, withBudget } from "../../src/providers/budget.js";
import { fakeProvider } from "../providers/fake.js";

const config = loadConfig();
const place = (key: string): Place => findPlace(config.places, key)!;

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

const guard = (limits = config.app.providers) => new BudgetGuard(db, limits);

describe("queriesFor", () => {
  test("an area provider gets one query per area with a bbox", () => {
    expect(queriesFor({ supports: ["area"] }, config.places, place("goa")).map((query) => query.area.place.key)).toEqual([
      "goa",
    ]);
    expect(queriesFor({ supports: ["area"] }, config.places, place("india"))).toHaveLength(config.places.length - 1);
  });

  test("a text-only provider gets none until Phase 3", () => {
    expect(queriesFor({ supports: ["text"] }, config.places, place("goa"))).toEqual([]);
  });
});

describe("discover", () => {
  test("runs every query, saves the sightings and counts calls", async () => {
    const osm = withBudget(fakeProvider("osm", { supports: ["area"] }), guard());

    const { stats, inserted } = await discover(db, runId, [osm], config.places, place("india"));

    const queries = config.places.length - 1;
    expect(stats).toEqual([
      {
        provider: "osm",
        queries,
        plannedQueries: queries,
        queriesDone: queries,
        calls: queries,
        found: queries,
        inserted: queries,
        alreadySeen: 0,
        unnamed: 0,
      },
    ]);
    expect(inserted).toHaveLength(queries);
    expect(db.select().from(sightings).all()).toHaveLength(queries);
  });

  test("maxQueries sends only the first planned queries", async () => {
    const fake = fakeProvider("osm", { supports: ["area"] });
    const { stats } = await discover(db, runId, [withBudget(fake, guard())], config.places, place("india"), undefined, { maxQueries: 2 });

    expect(fake.calls).toHaveLength(2);
    expect(stats[0]).toMatchObject({ queries: 2, plannedQueries: config.places.length - 1, queriesDone: 2, calls: 2 });
  });

  test("a failing provider is reported and the next one still runs", async () => {
    const broken = withBudget(fakeProvider("osm", { fail: true }), guard());
    const working = withBudget(fakeProvider("searxng", { supports: ["area"] }), guard());

    const { stats } = await discover(db, runId, [broken, working], config.places, place("india"));

    expect(stats[0]).toMatchObject({ provider: "osm", queriesDone: 0, calls: 1, error: "upstream failed" });
    expect(stats[1]).toMatchObject({ provider: "searxng", queriesDone: config.places.length - 1 });
  });

  test("the budget stops a provider cleanly and keeps what it found", async () => {
    const limits = structuredClone(config.app.providers);
    limits.osm.dailyLimit = 2;
    const osm = withBudget(fakeProvider("osm", { supports: ["area"] }), guard(limits));

    const { stats } = await discover(db, runId, [osm], config.places, place("india"));

    expect(stats[0]).toMatchObject({ queriesDone: 2, calls: 2, inserted: 2 });
    expect(stats[0]?.budgetStop).toMatch(/osm: daily limit reached \(2 of 2 calls used\)/);
    expect(stats[0]?.error).toBeUndefined();
    expect(db.select().from(sightings).all()).toHaveLength(2);
  });

  test("an aborted run stops instead of being reported as a provider failure", async () => {
    const osm = withBudget(fakeProvider("osm"), guard());

    await expect(discover(db, runId, [osm], config.places, place("goa"), AbortSignal.abort())).rejects.toThrow();
  });
});

/** A Places-like provider: two text queries, each returning shops that come with a website. */
function placesLike(shopsByQuery: Record<string, string[]>, failOn?: string): Provider & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "places",
    supports: ["text"],
    calls,
    planQueries: (areas) => Object.keys(shopsByQuery).map((text): ProviderQuery => ({ kind: "text", text, area: areas[0]! })),
    search(query) {
      const text = query.kind === "text" ? query.text : "";
      calls.push(text);
      if (text === failOn) return Promise.reject(new Error("upstream failed"));
      const sightings: Sighting[] = shopsByQuery[text]!.map((id) => ({
        source: "places",
        externalId: id,
        placeKey: query.area.place.key,
        name: `Maps name of ${id}`,
        website: `https://${id}.example/`,
      }));
      return Promise.resolve({ sightings, unnamed: 0 });
    },
  };
}

const rangRead: SiteRead = { status: "read", info: { name: "Rang Studio", nameSource: "title", candidates: [], instagram: "rang.studio", phone: null } };
const nothingRead: SiteRead = { status: "read", info: { name: null, nameSource: null, candidates: [], instagram: null, phone: null } };
const budgeted = (provider: Provider) => withBudget(provider, guard());
const tiers = { places: "enterprise" } as const;

describe("discover: resuming a sweep", () => {
  test("a run cut after the first query repeats only the second", async () => {
    const shops = { "concept store": ["p1"], "boutique": ["p2"] };
    const first = placesLike(shops, "boutique");
    await discover(db, runId, [budgeted(first)], config.places, place("goa"), undefined, { resume: { tiers, validForDays: 30 } });
    expect(first.calls).toEqual(["concept store", "boutique"]);

    const second = placesLike(shops);
    const { stats } = await discover(db, runId, [budgeted(second)], config.places, place("goa"), undefined, {
      resume: { tiers, validForDays: 30 },
    });

    expect(second.calls).toEqual(["boutique"]);
    expect(stats[0]).toMatchObject({ queriesSkipped: 1, queriesDone: 1 });
  });

  test("a query finished at another tier is sent again", async () => {
    const shops = { "concept store": ["p1"] };
    await discover(db, runId, [budgeted(placesLike(shops))], config.places, place("goa"), undefined, { resume: { tiers: { places: "pro" }, validForDays: 30 } });

    const again = placesLike(shops);
    await discover(db, runId, [budgeted(again)], config.places, place("goa"), undefined, { resume: { tiers, validForDays: 30 } });

    expect(again.calls).toEqual(["concept store"]);
  });

  test("a query finished longer ago than the validity is sent again, and force sends everything", async () => {
    const shops = { "concept store": ["p1"] };
    markQueryDone(db, { provider: "places", placeKey: "goa", queryText: "concept store", tier: "enterprise" }, runId, new Date("2026-10-01T00:00:00Z"));
    const now = new Date("2026-12-08T00:00:00Z");

    const old = placesLike(shops);
    await discover(db, runId, [budgeted(old)], config.places, place("goa"), undefined, { now, resume: { tiers, validForDays: 30 } });
    expect(old.calls).toEqual(["concept store"]);

    const forced = placesLike(shops);
    await discover(db, runId, [budgeted(forced)], config.places, place("goa"), undefined, { now, resume: { tiers, validForDays: 30, force: true } });
    expect(forced.calls).toEqual(["concept store"]);
  });

  test("without resume nothing is skipped or logged", async () => {
    const shops = { "concept store": ["p1"] };
    await discover(db, runId, [budgeted(placesLike(shops))], config.places, place("goa"));
    const again = placesLike(shops);
    const { stats } = await discover(db, runId, [budgeted(again)], config.places, place("goa"));

    expect(again.calls).toEqual(["concept store"]);
    expect(stats[0]?.queriesSkipped).toBeUndefined();
  });
});

describe("discover: reading the sites of Places sightings", () => {
  test("saves what the site says as a website sighting with the place id, and never the address", async () => {
    const read: string[] = [];
    const readSite = (url: string) => {
      read.push(url);
      return Promise.resolve(rangRead);
    };

    const { stats } = await discover(db, runId, [budgeted(placesLike({ "concept store": ["p1"] }))], config.places, place("goa"), undefined, { readSite });

    expect(read).toEqual(["https://p1.example/"]);
    expect(stats[0]?.sites).toEqual({ saved: 1, empty: 0, blocked: 0, failed: 0, alreadyRead: 0 });
    const rows = db.select().from(sightings).all();
    const website = rows.find((row) => row.source === "website")!;
    expect(website).toMatchObject({ externalId: "p1", placeKey: "goa", name: "Rang Studio", instagram: "rang.studio", website: null, sourceUrl: null });
    const places = rows.find((row) => row.source === "places")!;
    expect(places).toMatchObject({ name: null, website: null });
    expect(JSON.stringify(rows)).not.toContain("p1.example");
  });

  test("a shop that shows up in two queries is read once, even when its read failed", async () => {
    const read: string[] = [];
    const readSite = (url: string): Promise<SiteRead> => {
      read.push(url);
      return Promise.resolve({ status: "failed", reason: "HTTP 500" });
    };

    const { stats } = await discover(db, runId, [budgeted(placesLike({ a: ["p1"], b: ["p1", "p2"] }))], config.places, place("goa"), undefined, { readSite });

    expect(read).toEqual(["https://p1.example/", "https://p2.example/"]);
    expect(stats[0]?.sites).toEqual({ saved: 0, empty: 0, blocked: 0, failed: 2, alreadyRead: 1 });
  });

  test("a shop read in an earlier run is not read again", async () => {
    const readSite = () => Promise.resolve(rangRead);
    await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, { readSite });

    const read: string[] = [];
    const { stats } = await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, {
      readSite: (url) => {
        read.push(url);
        return Promise.resolve(rangRead);
      },
    });

    expect(read).toEqual([]);
    expect(stats[0]?.sites).toMatchObject({ saved: 0, alreadyRead: 1 });
  });

  test("blocked sites and empty pages are counted and saved as nothing", async () => {
    const answers: SiteRead[] = [{ status: "blocked", reason: "robots.txt disallows" }, nothingRead];
    const { stats } = await discover(db, runId, [budgeted(placesLike({ a: ["p1", "p2"] }))], config.places, place("goa"), undefined, {
      readSite: () => Promise.resolve(answers.shift()!),
    });

    expect(stats[0]?.sites).toEqual({ saved: 0, empty: 1, blocked: 1, failed: 0, alreadyRead: 0 });
    expect(db.select().from(sightings).all().filter((row) => row.source === "website")).toHaveLength(0);
  });

  test("the query is logged only after its sites were read", async () => {
    const aborter = new AbortController();
    const readSite = () => {
      aborter.abort();
      return Promise.reject(new Error("stopped"));
    };

    await expect(
      discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), aborter.signal, { readSite, resume: { tiers, validForDays: 30 } }),
    ).rejects.toThrow();

    const again = placesLike({ a: ["p1"] });
    await discover(db, runId, [budgeted(again)], config.places, place("goa"), undefined, { resume: { tiers, validForDays: 30 } });
    expect(again.calls).toEqual(["a"]);
  });
});
