import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { loadConfig, findPlace, type Place } from "@anazvara/shared";
import { markQueryDone, openDb, sightings, startRun, type Db } from "@anazvara/database";
import { discover, queriesFor } from "../../src/discover/discover.js";
import type { SiteRead } from "../../src/enrich/readSite.js";
import type { Provider, ProviderQuery, Sighting } from "../../src/providers/types.js";
import { BudgetExceededError, BudgetGuard, withBudget } from "../../src/providers/budget.js";
import { SiteSearchError, type SearchHit } from "../../src/enrich/siteSearch.js";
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

const RANG_TEXT = "Handwoven sarees and block print dresses by local artisans.";
const rangRead: SiteRead = { status: "read", info: { name: "Rang Studio", nameSource: "title", candidates: [], instagram: "rang.studio", phone: null, text: RANG_TEXT } };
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
    expect(stats[0]?.sites).toEqual({ saved: 1, refreshed: 0, empty: 0, blocked: 0, failed: 0, alreadyRead: 0, reasons: {}, searched: 0, matched: 0, instagramFound: 0, misses: {}, searchFailed: 0 });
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
    expect(stats[0]?.sites).toEqual({ saved: 0, refreshed: 0, empty: 0, blocked: 0, failed: 2, alreadyRead: 1, reasons: { "failed: HTTP 500": 2 }, searched: 0, matched: 0, instagramFound: 0, misses: {}, searchFailed: 0 });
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

    expect(stats[0]?.sites).toEqual({ saved: 0, refreshed: 0, empty: 1, blocked: 1, failed: 0, alreadyRead: 0, reasons: { "blocked: robots.txt disallows": 1 }, searched: 0, matched: 0, instagramFound: 0, misses: {}, searchFailed: 0 });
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

describe("discover: finding the site of a shop whose own site is unusable", () => {
  const sharedDomains = ["instagram.com", "justdial.com"];
  /** A Places-like provider whose shops come with a name and, optionally, a website. */
  function shops(list: { id: string; name: string; website?: string }[]): Provider {
    return {
      name: "places",
      supports: ["text"],
      planQueries: (areas) => [{ kind: "text", text: "q", area: areas[0]! }],
      search: (query) =>
        Promise.resolve({
          sightings: list.map(({ id, name, website }) => ({
            source: "places" as const,
            externalId: id,
            placeKey: query.area.place.key,
            name,
            ...(website !== undefined && { website }),
          })),
          unnamed: 0,
        }),
    };
  }
  const hitFor = (url: string, title: string, snippet = ""): SearchHit => ({ url, title, snippet });
  const options = (search: (query: string) => Promise<SearchHit[]>, readSite: (url: string) => Promise<SiteRead>) => ({
    readSite,
    findSite: { search, sharedDomains, minSimilarity: 0.9 },
  });

  test("a shop without a website is searched by name and area; the found site is read and its address kept", async () => {
    const queries: string[] = [];
    const read: string[] = [];
    const search = (query: string) => {
      queries.push(query);
      return Promise.resolve([
        hitFor("https://www.instagram.com/rang.studio/", "Rang Studio, Goa"),
        hitFor("https://rangstudio.example/", "Rang Studio | Sarees, Goa"),
      ]);
    };
    const readSite = (url: string) => {
      read.push(url);
      return Promise.resolve(rangRead);
    };

    const { stats } = await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio" }]))], config.places, place("goa"), undefined, options(search, readSite));

    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/^Rang Studio /);
    expect(read).toEqual(["https://rangstudio.example/"]);
    expect(stats[0]?.sites).toMatchObject({ saved: 1, searched: 1, matched: 1, searchFailed: 0 });
    const website = db.select().from(sightings).all().find((row) => row.source === "website")!;
    expect(website).toMatchObject({ externalId: "p1", name: "Rang Studio", website: "https://rangstudio.example/", sourceUrl: "https://rangstudio.example/" });
    expect(JSON.stringify(db.select().from(sightings).all().filter((row) => row.source === "places"))).not.toContain("Rang Studio");
  });

  test("a shop whose Google site disallows us is searched too, and Google's address is not kept", async () => {
    const blocked: SiteRead = { status: "blocked", reason: "disallowed by robots.txt" };
    const readSite = (url: string) => Promise.resolve(url.includes("google-gave") ? blocked : rangRead);
    const search = () => Promise.resolve([hitFor("https://rangstudio.example/", "Rang Studio, Goa")]);

    const { stats } = await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio", website: "https://google-gave.example/" }]))], config.places, place("goa"), undefined, options(search, readSite));

    expect(stats[0]?.sites).toMatchObject({ saved: 1, blocked: 1, searched: 1, matched: 1 });
    const rows = JSON.stringify(db.select().from(sightings).all());
    expect(rows).not.toContain("google-gave");
    expect(rows).toContain("rangstudio.example");
  });

  test("a shop whose Google site was read is not searched", async () => {
    let searches = 0;
    const search = () => {
      searches += 1;
      return Promise.resolve([]);
    };

    await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio", website: "https://a.example/" }]))], config.places, place("goa"), undefined, options(search, () => Promise.resolve(rangRead)));

    expect(searches).toBe(0);
  });

  test("hits that are not surely the shop are ignored", async () => {
    const search = () => Promise.resolve([hitFor("https://othershop.example/", "Other Shop, Goa"), hitFor("https://www.justdial.com/Rang", "Rang Studio, Goa")]);
    let reads = 0;

    const { stats } = await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio" }]))], config.places, place("goa"), undefined, options(search, () => {
      reads += 1;
      return Promise.resolve(rangRead);
    }));

    expect(reads).toBe(0);
    expect(stats[0]?.sites).toMatchObject({ saved: 0, searched: 1, matched: 0 });
  });

  test("three failed searches in a row stop the searching, the rest of the run goes on", async () => {
    let searches = 0;
    const search = () => {
      searches += 1;
      return Promise.reject(new SiteSearchError("SearXNG request failed: TypeError"));
    };
    const list = ["a", "b", "c", "d", "e"].map((id) => ({ id, name: `Shop ${id}` }));

    const { stats } = await discover(db, runId, [budgeted(shops(list))], config.places, place("goa"), undefined, options(search, () => Promise.resolve(rangRead)));

    expect(searches).toBe(3);
    expect(stats[0]?.sites).toMatchObject({ searched: 3, searchFailed: 3 });
    expect(stats[0]?.sites?.searchStop).toMatch(/after 3 failed searches in a row/);
    expect(stats[0]?.error).toBeUndefined();
  });

  test("the SearXNG budget stops the searching cleanly", async () => {
    const search = () => Promise.reject(new BudgetExceededError("searxng", "daily", 1000, 1000));
    const { stats } = await discover(db, runId, [budgeted(shops([{ id: "a", name: "Shop a" }, { id: "b", name: "Shop b" }]))], config.places, place("goa"), undefined, options(search, () => Promise.resolve(rangRead)));

    expect(stats[0]?.sites).toMatchObject({ searched: 1 });
    expect(stats[0]?.sites?.searchStop).toMatch(/searxng: daily limit reached/);
  });

  test("a shop that lives on Instagram gets its account name, never Google's spelling", async () => {
    const search = () =>
      Promise.resolve([
        hitFor("https://www.instagram.com/rang.studio/", "Rang Studio (@rang.studio) • Instagram", "Sarees in Goa."),
        hitFor("https://www.instagram.com/p/abc/", "A post"),
      ]);
    let reads = 0;
    const readSite = () => {
      reads += 1;
      return Promise.resolve(rangRead);
    };

    const { stats } = await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio" }]))], config.places, place("goa"), undefined, options(search, readSite));

    expect(reads).toBe(0);
    expect(stats[0]?.sites).toMatchObject({ searched: 1, matched: 0, instagramFound: 1 });
    const website = db.select().from(sightings).all().find((row) => row.source === "website")!;
    expect(website).toMatchObject({ externalId: "p1", instagram: "rang.studio", name: "Rang Studio", website: null, sourceUrl: "https://www.instagram.com/rang.studio/" });
  });

  test("an Instagram account matched only by its handle is saved without any name", async () => {
    const search = () => Promise.resolve([hitFor("https://www.instagram.com/rangstudio/", "Sarees & more (@rangstudio) • Instagram", "Goa")]);

    await discover(db, runId, [budgeted(shops([{ id: "p1", name: "Rang Studio" }]))], config.places, place("goa"), undefined, options(search, () => Promise.resolve(rangRead)));

    const website = db.select().from(sightings).all().find((row) => row.source === "website")!;
    expect(website).toMatchObject({ instagram: "rangstudio", name: null });
  });

  test("a search that finds nothing says how close it came, with counts only", async () => {
    const answers: SearchHit[][] = [
      [],
      [hitFor("https://www.justdial.com/x", "Rang Studio, Goa")],
      [hitFor("https://other.example/", "Other Shop, Goa")],
      [hitFor("https://rangstudio.example/", "Rang Studio | Sarees")],
    ];
    const search = () => Promise.resolve(answers.shift()!);
    const list = ["a", "b", "c", "d"].map((id) => ({ id, name: "Rang Studio" }));

    const { stats } = await discover(db, runId, [budgeted(shops(list))], config.places, place("goa"), undefined, options(search, () => Promise.resolve(rangRead)));

    expect(stats[0]?.sites?.misses).toEqual({ "no results": 1, "shared site": 1, "name differs": 1, "city missing": 1 });
  });

  test("the page text is kept in the website sighting, and only there", async () => {
    await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, { readSite: () => Promise.resolve(rangRead) });

    const rows = db.select().from(sightings).all();
    expect(rows.find((row) => row.source === "website")?.rawJson).toEqual({ text: RANG_TEXT });
    expect(rows.find((row) => row.source === "places")?.rawJson).toEqual({});
  });

  test("a website sighting saved before text was kept is read again and only gets its text", async () => {
    const oldRead: SiteRead = { status: "read", info: { name: "Rang Studio", nameSource: "title", candidates: [], instagram: "rang.studio", phone: null } };
    await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, { readSite: () => Promise.resolve(oldRead) });
    expect(db.select().from(sightings).all().find((row) => row.source === "website")?.rawJson).toEqual({});

    const { stats } = await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, { readSite: () => Promise.resolve(rangRead) });

    expect(stats[0]?.sites).toMatchObject({ saved: 0, refreshed: 1, alreadyRead: 0 });
    const websites = db.select().from(sightings).all().filter((row) => row.source === "website");
    expect(websites).toHaveLength(1);
    expect(websites[0]).toMatchObject({ name: "Rang Studio", instagram: "rang.studio", rawJson: { text: RANG_TEXT } });

    const third = await discover(db, runId, [budgeted(placesLike({ a: ["p1"] }))], config.places, place("goa"), undefined, { readSite: () => Promise.resolve(rangRead) });
    expect(third.stats[0]?.sites).toMatchObject({ refreshed: 0, alreadyRead: 1 });
  });
});

