import { eq } from "drizzle-orm";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getRun, openDb, sightings } from "@anazvara/database";
import { CONFIG_DIR, ConfigError, expandPlace, loadConfig, REPO_ROOT } from "@anazvara/shared";
import {
  budgetRows,
  databasePath,
  discoveryNotes,
  discoveryRows,
  filterDetails,
  filterRows,
  possibleRows,
  resolveRows,
  sampleRows,
  termDropRows,
  describeAreas,
  parseMaxQueries,
  parseNewCount,
  parseSources,
  placeRows,
  providerRows,
  resolvePlace,
  runConfig,
  runFind,
  type CliContext,
} from "../../src/cli/commands.js";
import { UserError } from "../../src/cli/errors.js";
import { BudgetGuard } from "../../src/providers/budget.js";
import type { ProviderFactories } from "../../src/providers/registry.js";
import { fakeProvider } from "../providers/fake.js";
import { ASSAGAO_ELEMENTS, fakeFetch, fixtureFetch, json, testOsm } from "../providers/overpass.js";
import { PAGE_1, TEST_KEY, testPlaces } from "../providers/placesFetch.js";

const { places, app } = loadConfig();

let dir: string;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "stockist-cli-"));
  lines = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function context(overrides: Partial<CliContext> = {}): CliContext {
  return { env: { DATABASE_PATH: join(dir, "test.db") }, out: (line) => lines.push(line), ...overrides };
}

describe("parseNewCount", () => {
  test("accepts a positive whole number", () => {
    expect(parseNewCount("50")).toBe(50);
  });

  test.each(["0", "-3", "2.5", "ten", ""])("rejects %j", (value) => {
    expect(() => parseNewCount(value)).toThrow(UserError);
  });
});

describe("parseMaxQueries", () => {
  test("undefined means no limit; a positive whole number is accepted", () => {
    expect(parseMaxQueries(undefined)).toBeUndefined();
    expect(parseMaxQueries("1")).toBe(1);
  });

  test.each(["0", "-1", "1.5", "all", ""])("rejects %j", (value) => {
    expect(() => parseMaxQueries(value)).toThrow(UserError);
  });
});

describe("parseSources", () => {
  test("undefined means all providers", () => {
    expect(parseSources(undefined)).toBeUndefined();
  });

  test("splits, trims, lowercases and removes duplicates", () => {
    expect(parseSources(" OSM, exa ,osm,")).toEqual(["osm", "exa"]);
  });

  test("an unknown provider lists the valid names", () => {
    expect(() => parseSources("osm,google")).toThrow(
      new UserError('Unknown provider "google" in --sources. Valid names: osm, searxng, places, exa, tavily'),
    );
  });

  test("an empty list is an error", () => {
    expect(() => parseSources(" , ")).toThrow(UserError);
  });
});

describe("resolvePlace", () => {
  test("matches key, name or alias, ignoring case", () => {
    expect(resolvePlace(places, "GOA").key).toBe("goa");
    expect(resolvePlace(places, "bombay").key).toBe("mumbai");
  });

  test("an unknown place lists the known keys", () => {
    expect(() => resolvePlace(places, "Atlantis")).toThrow(
      `Unknown place "Atlantis". Known places: ${places.map((place) => place.key).join(", ")}`,
    );
  });
});

describe("describeAreas", () => {
  test("counts areas by type", () => {
    const india = resolvePlace(places, "india");
    const cities = places.filter((place) => place.type === "city").length;
    expect(describeAreas(expandPlace(places, india))).toBe(`${places.length - 1} (1 region, ${cities} cities)`);
  });

  test("uses the singular for one area", () => {
    const goa = resolvePlace(places, "goa");
    expect(describeAreas([{ name: "Goa", type: "region", place: goa }])).toBe("1 (1 region)");
  });
});

describe("placeRows", () => {
  test("one row per place with neighbourhood count and aliases", () => {
    const goa = resolvePlace(places, "goa");
    expect(placeRows(places)).toContainEqual([
      "goa",
      "Goa",
      "region",
      "India",
      String(goa.neighbourhoods.length),
      "North Goa, South Goa",
    ]);
  });

  test("filters by type and shows a dash for no aliases", () => {
    expect(placeRows(places, "country")).toEqual([["india", "India", "country", "India", "0", "-"]]);
  });
});

describe("providerRows", () => {
  test("shows the reason only for inactive providers", () => {
    expect(
      providerRows([
        { name: "osm", active: true, reason: "active" },
        { name: "exa", active: false, reason: "disabled in config/app.json" },
      ]),
    ).toEqual([
      ["osm", "yes", "-"],
      ["exa", "no", "disabled in config/app.json"],
    ]);
  });
});

describe("budgetRows", () => {
  test("shows used/limit for today and the month and the month's cost", () => {
    const db = openDb(":memory:");
    const now = new Date("2026-11-11T10:00:00Z");
    const guard = new BudgetGuard(db, app.providers, () => now);
    guard.reserve("exa", 3);

    expect(budgetRows(guard)).toContainEqual([
      "exa",
      `3/${app.providers.exa.dailyLimit}`,
      `3/${app.providers.exa.monthlyLimit}`,
      (3 * app.providers.exa.costPerCallUsd).toFixed(2),
    ]);
    expect(budgetRows(guard)).toContainEqual(["osm", `0/${app.providers.osm.dailyLimit}`, `0/${app.providers.osm.monthlyLimit}`, "0.00"]);
    db.$client.close();
  });
});

describe("databasePath", () => {
  test("defaults to data/stockists.db at the repo root", () => {
    expect(databasePath({})).toBe(join(REPO_ROOT, "data", "stockists.db"));
    expect(databasePath({ DATABASE_PATH: "  " })).toBe(join(REPO_ROOT, "data", "stockists.db"));
  });

  test("resolves a relative DATABASE_PATH against the repo root", () => {
    expect(databasePath({ DATABASE_PATH: "data/other.db" })).toBe(join(REPO_ROOT, "data", "other.db"));
  });

  test("keeps :memory: as is", () => {
    expect(databasePath({ DATABASE_PATH: ":memory:" })).toBe(":memory:");
  });
});

describe("input errors", () => {
  test("find rejects bad input before creating the database", async () => {
    const ctx = context();
    await expect(runFind(ctx, { location: "atlantis", new: "50" })).rejects.toThrow(UserError);
    await expect(runFind(ctx, { location: "goa", new: "50", sources: "google" })).rejects.toThrow(UserError);
    expect(existsSync(join(dir, "test.db"))).toBe(false);
  });

  test("config shows the Places tier and its price per request", () => {
    runConfig(context());

    expect(lines).toContain(`Places Text Search: tier enterprise, ${app.providers.places.costPerCallUsd} USD per request`);
  });

  test("an invalid config file gives a readable ConfigError", () => {
    const configDir = join(dir, "config");
    cpSync(CONFIG_DIR, configDir, { recursive: true });
    writeFileSync(join(configDir, "app.json"), JSON.stringify({ ...app, fetch: { ...app.fetch, timeoutMs: -1 } }));

    expect(() => runConfig(context({ configDir }))).toThrow(ConfigError);
    expect(() => runConfig(context({ configDir }))).toThrow(/fetch\.timeoutMs/);
  });
});

describe("find", () => {
  const osmFrom = (fetchFn: typeof fetch): ProviderFactories => ({ osm: () => testOsm(fetchFn).provider });
  const all = ASSAGAO_ELEMENTS.length;
  const goaNeighbourhoods = places.find((place) => place.key === "goa")!.neighbourhoods.length;
  const named = all - 1;
  const row = (provider: string) => lines.find((line) => line.startsWith(`${provider} `));

  test("saves sightings, then reports them as already seen on a second run", async () => {
    const { fetch, requests } = fixtureFetch();
    const ctx = context({ factories: osmFrom(fetch) });

    await runFind(ctx, { location: "goa", new: "50", sources: "osm" });

    expect(requests).toHaveLength(1);
    expect(lines).toContain("Active providers: osm");
    expect(row("osm")?.split(/\s{2,}/)).toEqual(["osm", "1/1", "1", String(all), String(all), "0", "1", "ok"]);
    expect(lines).toContain(`New named sightings (${named} of ${named}):`);
    expect(lines.some((line) => line.startsWith("No Nasties ") && line.includes("Mapusa-Assagao-Anjuna Road"))).toBe(true);
    expect(lines.some((line) => line.startsWith("Note: --new is not enforced yet (Phase 6)"))).toBe(true);
    expect(lines).toContain("Chain exclusions: 208 terms from chain-exclusions.csv (205 active; 208 new, 0 updated)");
    // The fixture: No Nasties has a bare brand tag, one element has no name and no contact.
    expect(lines).toContain(`Merge step: ${all} unmerged sightings, 159 active chain terms (GLOBAL + IN)`);
    const outcome = (label: string) => lines.find((line) => line.startsWith(label))?.split(/\s{2,}/)[1];
    expect(outcome("dropped: brand:wikidata")).toBe("0");
    expect(outcome("dropped: brand (no wikidata)")).toBe("1");
    expect(outcome("dropped: term")).toBe("0");
    expect(outcome("dropped: unnamed_no_signal")).toBe("1");
    expect(outcome("candidates (0 unnamed, for review)")).toBe(String(all - 2));
    expect(lines).toContain("  brand without wikidata: No Nasties");
    const count = (label: string) => lines.find((line) => line.startsWith(label))?.split(/\s{2,}/)[1];
    expect(lines).toContain(`Resolve: ${all - 2} candidate sightings not yet linked to a business`);
    expect(count("businesses created")).toBe(String(all - 2));
    expect(count("businesses merged")).toBe("0");
    expect(lines.at(-1)).toBe(`Run #1 finished: ${all} sightings, ${all} new, 0 already seen; ${all - 2} new businesses, 0 merges.`);

    lines = [];
    await runFind(ctx, { location: "goa", new: "50", sources: "osm" });

    expect(row("osm")?.split(/\s{2,}/)).toEqual(["osm", "1/1", "1", String(all), "0", String(all), "1", "ok"]);
    expect(lines.some((line) => line.startsWith("New named sightings"))).toBe(false);
    expect(lines).toContain("Resolve: 0 candidate sightings not yet linked to a business");
    expect(count("businesses created")).toBe("0");
    expect(count("sightings linked to an existing business")).toBe("0");
    expect(lines.at(-1)).toBe(`Run #2 finished: ${all} sightings, 0 new, ${all} already seen; 0 new businesses, 0 merges.`);

    const db = openDb(join(dir, "test.db"));
    expect(db.select().from(sightings).all()).toHaveLength(all);
    expect(getRun(db, 2)?.statsJson).toMatchObject({
      sightings: all,
      newSightings: 0,
      alreadySeen: all,
      unnamed: 1,
      providers: [{ provider: "osm", queries: 1, calls: 1, found: all, inserted: 0, alreadySeen: all, unnamed: 1 }],
      // Run 2: the candidates are linked to businesses now; only the 2 dropped sightings are unmerged.
      filter: {
        sightings: 2,
        dropped: { "brand:wikidata": 0, "brand (no wikidata)": 1, term: 0, unnamed_no_signal: 1 },
        bareBrandNames: ["No Nasties"],
        candidates: 0,
        namePending: 0,
      },
      resolve: { considered: 0, businessesCreated: 0, linkedToExisting: 0, merges: 0, possibleMatches: [] },
      newBusinesses: 0,
    });
    expect(new BudgetGuard(db, app.providers).usage("osm").dailyCalls).toBe(2);
    db.$client.close();
  });

  test("--verbose lists each sighting dropped by a chain term", async () => {
    const element = (id: number, name: string) => ({ type: "node", id, lat: 15.6, lon: 73.8, tags: { shop: "clothes", name } });
    const elements = [element(1, "Zara - House of Treasure"), element(2, "Lee;Park Avenue"), element(3, "Zara")];
    const fetchFn = fakeFetch(() => json({ elements })).fetch;

    await runFind(context({ factories: osmFrom(fetchFn) }), { location: "goa", new: "50", sources: "osm", verbose: true });

    const start = lines.indexOf("Dropped by a chain term (2):");
    expect(start).toBeGreaterThan(0);
    expect(lines.slice(start + 3, start + 5).map((line) => line.split(/\s{2,}/))).toEqual([
      ["Lee;Park Avenue", "park avenue", "word"],
      ["Zara", "zara", "exact"],
    ]);

    lines = [];
    await runFind(context({ factories: osmFrom(fetchFn) }), { location: "goa", new: "50", sources: "osm" });
    expect(lines.some((line) => line.startsWith("Dropped by a chain term"))).toBe(false);
  });

  test("with Places on: Maps names are used in memory only, chains are counted, Places-only shops wait", async () => {
    const configDir = join(dir, "config");
    cpSync(CONFIG_DIR, configDir, { recursive: true });
    const withPlaces = structuredClone(app);
    withPlaces.providers.places.enabled = true;
    writeFileSync(join(configDir, "app.json"), JSON.stringify(withPlaces));
    const places = fakeFetch(() => json(PAGE_1));
    const ctx = context({
      configDir,
      env: { DATABASE_PATH: join(dir, "test.db"), GOOGLE_PLACES_API_KEY: TEST_KEY },
      factories: { osm: osmFrom(fixtureFetch().fetch).osm, places: () => testPlaces(places.fetch).provider },
    });

    await runFind(ctx, { location: "goa", new: "50" });

    const queries = goaNeighbourhoods * 6;
    expect(places.requests).toHaveLength(queries);
    expect(row("places")?.split(/\s{2,}/)).toEqual(["places", `${queries}/${queries}`, String(queries), String(queries * 3), "3", String(queries * 3 - 3), "0", "ok"]);
    expect(lines).toContain("  of which Places: term 1");
    const count = (label: string) => lines.find((line) => line.startsWith(label))?.split(/\s{2,}/)[1];
    expect(count("Places sightings waiting for a name (no business)")).toBe("2");

    const db = openDb(join(dir, "test.db"));
    const stored = db.select().from(sightings).where(eq(sightings.source, "places")).all();
    expect(stored).toHaveLength(3);
    expect(stored.every((s) => s.name === null && s.address === null && s.phone === null && s.businessId === null)).toBe(true);
    expect(stored.every((s) => JSON.stringify(s.rawJson) === "{}" && s.coordsExpireAt !== null)).toBe(true);
    const everything = JSON.stringify([db.$client.prepare("select * from sightings").all(), db.$client.prepare("select * from runs").all()]);
    for (const mapsName of ["Kaju Tree Studio", "Saree Centre", "Zudio"]) expect(everything).not.toContain(mapsName);
    expect(lines.join("\n")).not.toContain("Kaju Tree Studio");

    // Coordinates past their expiry are cleared on the next run; without Places, its sightings are deferred.
    db.update(sightings).set({ coordsExpireAt: "2026-01-01T00:00:00.000Z" }).where(eq(sightings.source, "places")).run();
    db.$client.close();
    lines = [];
    await runFind(ctx, { location: "goa", new: "50", sources: "osm" });
    expect(lines).toContain("Cleared expired Places coordinates on 3 sightings");
    expect(count("deferred: Places, not fetched this run")).toBe("3");
    expect(count("Places sightings waiting for a name (no business)")).toBe("0");
    const after = openDb(join(dir, "test.db"));
    expect(after.select().from(sightings).where(eq(sightings.source, "places")).all().every((s) => s.lat === null && s.lng === null)).toBe(true);
    after.$client.close();
  });

  test("--max-queries 1 sends one Places request and says how many were planned", async () => {
    const configDir = join(dir, "config");
    cpSync(CONFIG_DIR, configDir, { recursive: true });
    const withPlaces = structuredClone(app);
    withPlaces.providers.places.enabled = true;
    writeFileSync(join(configDir, "app.json"), JSON.stringify(withPlaces));
    const placesFetch = fakeFetch(() => json(PAGE_1));
    const sitesRead: string[] = [];
    const ctx = context({
      configDir,
      env: { DATABASE_PATH: join(dir, "test.db"), GOOGLE_PLACES_API_KEY: TEST_KEY },
      factories: { places: () => testPlaces(placesFetch.fetch).provider },
      // No network: the shop site answers from here.
      siteReader: (url) => {
        sitesRead.push(url);
        return Promise.resolve({ status: "read", info: { name: "Kaju Tree", nameSource: "title", candidates: [], instagram: null, phone: null, text: "Cashew crafts." } });
      },
    });

    await runFind(ctx, { location: "goa", new: "50", sources: "places", maxQueries: "1" });

    expect(sitesRead).toEqual(["https://kajutree.example/"]);
    expect(lines).toContain("  places sites: 1 read and saved, 0 read again for their text, 0 said nothing usable, 0 blocked by robots.txt, 0 failed, 0 already read");
    expect(placesFetch.requests).toHaveLength(1);
    const body = JSON.parse(placesFetch.requests[0]!.init.body as string) as { textQuery: string };
    expect(body.textQuery).toBe(`multi brand boutique in ${places.find((place) => place.key === "goa")!.neighbourhoods[0]}, Goa`);
    expect(lines).toContain(`  places: --max-queries 1: 1 of ${goaNeighbourhoods * 6} planned queries`);
    expect(row("places")?.split(/\s{2,}/).slice(0, 3)).toEqual(["places", "1/1", "1"]);

    // Same command again: the query is finished at this tier, so Google is not called and the site not read.
    lines.length = 0;
    await runFind(ctx, { location: "goa", new: "50", sources: "places", maxQueries: "1" });
    expect(placesFetch.requests).toHaveLength(1);
    expect(sitesRead).toHaveLength(1);
    expect(lines).toContain("  places: 1 queries skipped (already done at this tier; --redo-queries sends them again)");

    // --redo-queries sends it again (the shop is not read twice: its site is already saved).
    lines.length = 0;
    await runFind(ctx, { location: "goa", new: "50", sources: "places", maxQueries: "1", redoQueries: true });
    expect(placesFetch.requests).toHaveLength(2);
    expect(sitesRead).toHaveLength(1);
  });

  test("an invalid chain-exclusions.csv stops find before a run is recorded", async () => {
    const configDir = join(dir, "config");
    cpSync(CONFIG_DIR, configDir, { recursive: true });
    writeFileSync(join(configDir, "chain-exclusions.csv"), "Term,Match type,Country,Category,Parent company,Active,Notes\nzara,word,GLOBAL,,,maybe,\n");
    const ctx = context({ configDir, factories: { osm: () => fakeProvider("osm", { supports: ["area"] }) } });

    await expect(runFind(ctx, { location: "goa", new: "50", sources: "osm" })).rejects.toThrow(/line 2: active/);
    expect(existsSync(join(dir, "test.db"))).toBe(false);
  });

  test("a failing provider is printed and the run still finishes", async () => {
    const { fetch } = fakeFetch(() => json("bad", 400));
    const ctx = context({ factories: osmFrom(fetch) });

    await runFind(ctx, { location: "goa", new: "50", sources: "osm" });

    expect(row("osm")).toMatch(/failed$/);
    expect(lines).toContain("  osm failed: Overpass returned HTTP 400: bad");
    expect(lines.at(-1)).toBe("Run #1 finished: 0 sightings, 0 new, 0 already seen; 0 new businesses, 0 merges.");
  });

  test("the budget stops a provider cleanly", async () => {
    const configDir = join(dir, "config");
    cpSync(CONFIG_DIR, configDir, { recursive: true });
    const tight = structuredClone(app);
    tight.providers.osm.dailyLimit = 1;
    writeFileSync(join(configDir, "app.json"), JSON.stringify(tight));
    const ctx = context({ configDir, factories: { osm: () => fakeProvider("osm", { supports: ["area"] }) } });

    await runFind(ctx, { location: "india", new: "50", sources: "osm" });

    expect(row("osm")?.split(/\s{2,}/).slice(0, 3)).toEqual(["osm", `1/${places.length - 1}`, "1"]);
    expect(row("osm")).toMatch(/budget limit$/);
    expect(lines).toContain("  osm stopped: osm: daily limit reached (1 of 1 calls used)");
  });
});

describe("filterRows and filterDetails", () => {
  const summary = {
    sightings: 9,
    dropped: { "brand:wikidata": 3, "brand (no wikidata)": 1, term: 3, unnamed_no_signal: 1 },
    byTerm: { "zudio (word)": 1, "westside (word)": 2 },
    bareBrandNames: ["Leo Mell Fashion"],
    candidates: 1,
    namePending: 1,
    placesDropped: { "brand:wikidata": 0, "brand (no wikidata)": 0, term: 2, unnamed_no_signal: 0 },
    deferred: 4,
  };

  test("one row per drop reason, then candidates", () => {
    expect(filterRows(summary)).toEqual([
      ["dropped: brand:wikidata", "3"],
      ["dropped: brand (no wikidata)", "1"],
      ["dropped: term", "3"],
      ["dropped: unnamed_no_signal", "1"],
      ["candidates (1 unnamed, for review)", "1"],
      ["deferred: Places, not fetched this run", "4"],
    ]);
  });

  test("terms most first, then the bare-brand names", () => {
    expect(filterDetails(summary)).toEqual([
      "  by term: westside (word) 2, zudio (word) 1",
      "  brand without wikidata: Leo Mell Fashion",
      "  of which Places: term 2",
    ]);
    expect(
      filterDetails({ ...summary, byTerm: {}, bareBrandNames: [], placesDropped: { ...summary.placesDropped, term: 0 } }),
    ).toEqual([]);
  });
});

describe("resolveRows and possibleRows", () => {
  test("one row per count, and one per possible match", () => {
    const possibleMatches = [{ a: "Shop", b: "Shop", reason: "similar name, 398 m apart" }];
    expect(
      resolveRows({
        considered: 9,
        businessesCreated: 5,
        linkedToExisting: 2,
        joins: { high: 1, medium: 3 },
        merges: 1,
        possibleMatches,
        waitingForName: 0,
        namePending: 4,
      }),
    ).toEqual([
      ["businesses created", "5"],
      ["sightings linked to an existing business", "2"],
      ["joins (high / medium)", "1 / 3"],
      ["businesses merged", "1"],
      ["possible match, not merged", "1"],
      ["Places sightings waiting for a name (no business)", "0"],
      ["unnamed, proposed for review (not created)", "4"],
    ]);
    expect(possibleRows(possibleMatches)).toEqual([["Shop", "Shop", "similar name, 398 m apart"]]);
  });
});

describe("termDropRows", () => {
  test("lists term drops only, sorted by term then name", () => {
    const drop = (name: string | null, term: string, matchType: "word" | "exact") => ({
      sightingId: 1,
      name,
      outcome: { kind: "drop" as const, reason: "term" as const, term, matchType },
    });
    expect(
      termDropRows([
        drop("Zudio Mapusa", "zudio", "word"),
        { sightingId: 2, name: "Rang", outcome: { kind: "candidate", namePending: false } },
        { sightingId: 3, name: "Nike", outcome: { kind: "drop", reason: "brand:wikidata", brand: "Nike", wikidata: "Q1" } },
        drop("Max", "max", "exact"),
        drop("Zudio", "zudio", "word"),
      ]),
    ).toEqual([
      ["Max", "max", "exact"],
      ["Zudio", "zudio", "word"],
      ["Zudio Mapusa", "zudio", "word"],
    ]);
  });
});

describe("discoveryNotes", () => {
  const base = { queries: 2, plannedQueries: 2, queriesDone: 2, calls: 2, found: 5, inserted: 3, alreadySeen: 2, unnamed: 0 };

  test("says nothing when nothing was skipped or read", () => {
    expect(discoveryNotes([{ provider: "osm", ...base }])).toEqual([]);
    expect(discoveryNotes([{ provider: "places", ...base, queriesSkipped: 0, sites: { saved: 0, refreshed: 0, empty: 0, blocked: 0, failed: 0, alreadyRead: 0, reasons: {}, searched: 0, matched: 0, instagramFound: 0, misses: {}, searchFailed: 0 } }])).toEqual([]);
  });

  test("counts skipped queries and site outcomes", () => {
    const sites = { saved: 3, refreshed: 0, empty: 1, blocked: 2, failed: 4, alreadyRead: 5, reasons: { "blocked: robots.txt disallows": 2, "failed: HTTP 500": 4 }, searched: 6, matched: 2, instagramFound: 3, misses: { "name differs": 1 }, searchFailed: 1, searchStop: "stopped after 3 failed searches in a row" };
    expect(discoveryNotes([{ provider: "places", ...base, queriesSkipped: 7, sites }])).toEqual([
      "  places: 7 queries skipped (already done at this tier; --redo-queries sends them again)",
      "  places sites: 3 read and saved, 0 read again for their text, 1 said nothing usable, 2 blocked by robots.txt, 4 failed, 5 already read",
      "  places search: 6 shops searched, 2 sites found, 3 Instagram accounts found, 1 searches failed",
      "    nothing found because: name differs x1",
      "  places search stopped: stopped after 3 failed searches in a row",
      "    why not read: failed: HTTP 500 x4; blocked: robots.txt disallows x2",
    ]);
  });
});

describe("discoveryRows and sampleRows", () => {
  test("format provider counts and status", () => {
    const base = { queries: 2, plannedQueries: 2, queriesDone: 1, calls: 2, found: 5, inserted: 3, alreadySeen: 2, unnamed: 1 };
    expect(discoveryRows([{ provider: "osm", ...base, error: "x" }])).toEqual([
      ["osm", "1/2", "2", "5", "3", "2", "1", "failed"],
    ]);
  });

  test("sample shows name and address of named sightings only, at most the sample size", () => {
    const sighting = { source: "osm" as const, externalId: "node/1", placeKey: "goa" };
    const named = (name: string) => ({ ...sighting, name });
    expect(sampleRows([named("Rang"), sighting, named("Sosa"), named("Alchemy")], 2)).toEqual([
      ["Rang", "-"],
      ["Sosa", "-"],
    ]);
  });
});
