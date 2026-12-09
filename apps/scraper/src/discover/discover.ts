import { doneQueryTexts, markQueryDone, sightings as sightingsTable, type Db } from "@anazvara/database";
import { bboxAreas, type Place, type ProviderName } from "@anazvara/shared";
import { and, eq } from "drizzle-orm";
import { closestMiss, instagramMatch, whyNotShopSite, type MissReason } from "../enrich/matchShop.js";
import type { SiteRead } from "../enrich/readSite.js";
import { SiteSearchError, type SiteSearch } from "../enrich/siteSearch.js";
import { BudgetExceededError } from "../providers/budget.js";
import type { BudgetedProvider, ProviderQuery, Sighting } from "../providers/types.js";
import { saveSightings, type SaveOptions } from "./saveSightings.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Skips text queries that already finished at the same billing tier (table query_log). */
export interface ResumeOptions {
  /** Billing tier per provider. A provider without a tier is never skipped or logged. */
  tiers: Partial<Record<ProviderName, string>>;
  /** A finished query counts for this long (Places coordinates live 30 days). */
  validForDays: number;
  /** Ignore the log and send every query again. */
  force?: boolean;
}

export interface DiscoverOptions extends SaveOptions {
  /** Send at most this many of each provider's planned queries (the first ones). */
  maxQueries?: number;
  /** Resume a sweep: skip finished queries, record the ones that finish. */
  resume?: ResumeOptions;
  /**
   * Reads one shop site. When set, every Places sighting that came with a website is read right
   * after its query, and what the site says is saved as a "website" sighting before the next query.
   * The address itself is never saved (main spec 7.1).
   */
  readSite?: (url: string, signal?: AbortSignal) => Promise<SiteRead>;
  /**
   * With readSite: a Places shop whose own site could not be used (no website, robots.txt says no,
   * nothing readable) is searched with SearXNG while its Maps name is still in memory. Only a hit
   * that passes matchesShop is kept, and only that URL is stored (source: the search, not Google).
   */
  findSite?: {
    search: SiteSearch;
    sharedDomains: readonly string[];
    minSimilarity: number;
  };
}

/** Stop asking SearXNG after this many failures in a row (it is probably down). */
const MAX_SEARCH_FAILURES = 3;

export interface SiteStats {
  /** Sites read and saved as a website sighting. */
  saved: number;
  /** Sites read again to keep their text, for a website sighting saved before text was kept. */
  refreshed: number;
  /** Sites read that said nothing usable (no name, Instagram or phone). */
  empty: number;
  /** Sites skipped: robots.txt said no. */
  blocked: number;
  /** Sites that could not be fetched. */
  failed: number;
  /** Places already read earlier (this run or before): not read again. */
  alreadyRead: number;
  /** Why sites were blocked or failed, with how many each. Reasons never contain the address. */
  reasons: Record<string, number>;
  /** Shops searched with SearXNG (only with findSite). */
  searched: number;
  /** Searches that found a hit passing matchesShop. */
  matched: number;
  /** Searches that found the shop's Instagram account (only the account name is kept). */
  instagramFound: number;
  /** For searches that found nothing: how close the best hit came (no names, only counts). */
  misses: Record<string, number>;
  /** Searches that failed (SearXNG down, timeout). */
  searchFailed: number;
  /** Set when searching stopped early (budget, or SearXNG failing again and again). */
  searchStop?: string;
}

export interface ProviderStats {
  provider: ProviderName;
  /** Queries this provider was given (after --max-queries). */
  queries: number;
  /** Queries planned for this provider before --max-queries. */
  plannedQueries: number;
  /** Queries that returned results. */
  queriesDone: number;
  /** Calls reserved against the budget, retries included. */
  calls: number;
  found: number;
  inserted: number;
  alreadySeen: number;
  unnamed: number;
  /** Queries skipped because query_log says they finished at this tier (only with resume). */
  queriesSkipped?: number;
  /** What happened to the sites of Places sightings (only with readSite). */
  sites?: SiteStats;
  /** Set when the budget stopped the provider. */
  budgetStop?: string;
  /** Set when the provider failed. */
  error?: string;
}

export interface DiscoverResult {
  stats: ProviderStats[];
  /** New sightings from every provider, in the order they were found. */
  inserted: Sighting[];
  /**
   * Maps names of the Places sightings seen in this run, by sightings row id.
   * Memory only: the name is never stored (main spec 7.1), so the chain check
   * and name matching of a Places sighting happen in the run that fetched it.
   */
  mapsNames: Map<number, string>;
}

/**
 * The queries a provider gets for a place. Area queries use every area with a
 * bbox. Text queries come from the market's vocabulary in Phase 3; until then
 * a text-only provider gets none.
 */
export function queriesFor(
  provider: Pick<BudgetedProvider, "supports" | "planQueries">,
  places: readonly Place[],
  place: Place,
): ProviderQuery[] {
  const areas = bboxAreas(places, place);
  if (provider.planQueries) return provider.planQueries(areas);
  if (!provider.supports.includes("area")) return [];
  return areas.map((area) => ({ kind: "area", area }));
}

/** The text a query is logged under, or undefined for queries that are not logged (area queries). */
function logText(query: ProviderQuery): string | undefined {
  return query.kind === "text" ? query.text : undefined;
}

/** What a shop's own site says, as a sighting joined to its Places sighting by place id. */
export function websiteSighting(
  placeSighting: Sighting,
  read: Extract<SiteRead, { status: "read" }>,
  /** The site's address, only when a search found it (never the address Google gave). */
  foundUrl?: string,
): Sighting | undefined {
  const { name, instagram, phone, text } = read.info;
  if (name === null && instagram === null && phone === null) return undefined;
  return {
    source: "website",
    externalId: placeSighting.externalId,
    placeKey: placeSighting.placeKey,
    ...(text !== undefined && text !== "" && { raw: { text } }),
    ...(foundUrl !== undefined && { url: foundUrl, website: foundUrl }),
    ...(name !== null && { name }),
    ...(instagram !== null && { instagram }),
    ...(phone !== null && { phone }),
  };
}

/** A shop's Instagram account found by a search: a sighting joined to its Places sighting by place id. */
export function instagramSighting(placeSighting: Sighting, found: { handle: string; name?: string }, profileUrl: string): Sighting {
  return {
    source: "website",
    externalId: placeSighting.externalId,
    placeKey: placeSighting.placeKey,
    url: profileUrl,
    instagram: found.handle,
    ...(found.name !== undefined && { name: found.name }),
    raw: { foundBy: "search", kind: "instagram" },
  };
}

/** The stored website sighting of a place, with its raw JSON, or undefined. */
function websiteRow(db: Db, sighting: Sighting): { id: number; raw: Record<string, unknown> } | undefined {
  const row = db
    .select({ id: sightingsTable.id, raw: sightingsTable.rawJson })
    .from(sightingsTable)
    .where(
      and(
        eq(sightingsTable.source, "website"),
        eq(sightingsTable.externalId, sighting.externalId),
        eq(sightingsTable.placeKey, sighting.placeKey),
      ),
    )
    .get();
  if (row === undefined) return undefined;
  return { id: row.id, raw: typeof row.raw === "object" && row.raw !== null ? (row.raw as Record<string, unknown>) : {} };
}

/**
 * Whether a place needs no more reading: its site was read with its text kept, or what we know is
 * an Instagram account (there is no text to keep). A row from before text was kept is read again.
 */
function finishedRead(db: Db, sighting: Sighting): boolean {
  const row = websiteRow(db, sighting);
  return row !== undefined && (typeof row.raw.text === "string" || row.raw.kind === "instagram");
}

interface SiteWork {
  db: Db;
  runId: number;
  stats: SiteStats;
  /** Place ids attempted in this run, so a shop that shows up in several queries is read once. */
  tried: Set<string>;
  readSite: NonNullable<DiscoverOptions["readSite"]>;
  findSite?: DiscoverOptions["findSite"];
  /** State of the search across the whole run. */
  search: { stopped: boolean; failures: number };
  signal: AbortSignal | undefined;
  saveOptions: SaveOptions;
}

/** Counts one site read and saves what it says. Returns true when something was saved. */
function takeRead(work: SiteWork, placeSighting: Sighting, read: SiteRead, foundUrl?: string): boolean {
  const { stats } = work;
  if (read.status !== "read") {
    if (read.status === "blocked") stats.blocked += 1;
    else stats.failed += 1;
    const reason = `${foundUrl !== undefined ? "found by search, " : ""}${read.status}: ${read.reason}`;
    stats.reasons[reason] = (stats.reasons[reason] ?? 0) + 1;
    return false;
  }
  const fromSite = websiteSighting(placeSighting, read, foundUrl);
  if (fromSite === undefined) {
    stats.empty += 1;
    return false;
  }
  // A website sighting from before text was kept only gets its text (the rest was kept as first read).
  const earlier = websiteRow(work.db, placeSighting);
  if (earlier !== undefined) {
    if (fromSite.raw !== undefined) {
      work.db
        .update(sightingsTable)
        .set({ rawJson: { ...earlier.raw, ...(fromSite.raw as Record<string, unknown>) } })
        .where(eq(sightingsTable.id, earlier.id))
        .run();
    }
    stats.refreshed += 1;
    return true;
  }
  saveSightings(work.db, work.runId, [fromSite], work.saveOptions);
  stats.saved += 1;
  return true;
}

/** Looks for the shop's own site with SearXNG and reads the first hit that is surely it. */
async function viaSearch(work: SiteWork, sighting: Sighting, cities: readonly string[]): Promise<boolean> {
  const { findSite, stats, search } = work;
  if (findSite === undefined || sighting.name === undefined || search.stopped || cities.length === 0) return false;
  stats.searched += 1;
  let hits;
  try {
    hits = await findSite.search(`${sighting.name} ${cities[0]}`, work.signal);
    search.failures = 0;
  } catch (error) {
    if (work.signal?.aborted) throw error;
    if (error instanceof BudgetExceededError) {
      search.stopped = true;
      stats.searchStop = error.message;
    } else if (error instanceof SiteSearchError) {
      stats.searchFailed += 1;
      search.failures += 1;
      if (search.failures >= MAX_SEARCH_FAILURES) {
        search.stopped = true;
        stats.searchStop = `stopped after ${MAX_SEARCH_FAILURES} failed searches in a row: ${error.message}`;
      }
    } else throw error;
    return false;
  }
  const shopFor = (city: string) => ({ name: sighting.name!, city });
  let saved = false;
  const misses: MissReason[] = [];
  for (const hit of hits) {
    const verdicts = cities.map((city) => whyNotShopSite(shopFor(city), hit, findSite.sharedDomains, findSite.minSimilarity));
    if (verdicts.includes(undefined)) {
      stats.matched += 1;
      saved = takeRead(work, sighting, await work.readSite(hit.url, work.signal), hit.url);
      break;
    }
    misses.push(...(verdicts as MissReason[]));
  }
  // No usable site: a shop on Instagram only still gets its account name.
  if (!saved) {
    for (const hit of hits) {
      const found = cities.map((city) => instagramMatch(shopFor(city), hit, findSite.minSimilarity)).find((match) => match !== undefined);
      if (found === undefined) continue;
      saveSightings(work.db, work.runId, [instagramSighting(sighting, found, hit.url)], work.saveOptions);
      stats.instagramFound += 1;
      saved = true;
      break;
    }
  }
  if (!saved) {
    const miss = hits.length === 0 ? "no results" : (closestMiss(misses) ?? "site found but not readable");
    stats.misses[miss] = (stats.misses[miss] ?? 0) + 1;
  }
  return saved;
}

/**
 * Reads the site of each Places sighting of one query, one at a time, and saves what it finds.
 * Google's own website is tried first; if it gives nothing and a search is set up, SearXNG looks
 * for the shop by its Maps name (memory only) and city.
 */
async function readSitesOf(work: SiteWork, found: readonly Sighting[], cities: readonly string[]): Promise<void> {
  for (const sighting of found) {
    if (sighting.source !== "places") continue;
    const canSearch = work.findSite !== undefined && sighting.name !== undefined;
    if (sighting.website === undefined && !canSearch) continue;
    if (work.tried.has(sighting.externalId) || finishedRead(work.db, sighting)) {
      work.stats.alreadyRead += 1;
      continue;
    }
    work.tried.add(sighting.externalId);
    let saved = false;
    if (sighting.website !== undefined) saved = takeRead(work, sighting, await work.readSite(sighting.website, work.signal));
    if (!saved) await viaSearch(work, sighting, cities);
  }
}

/**
 * Runs each provider over its queries, one at a time, and saves what it finds.
 * A provider that fails or hits its budget stops; the others still run.
 */
export async function discover(
  db: Db,
  runId: number,
  providers: readonly BudgetedProvider[],
  places: readonly Place[],
  place: Place,
  signal?: AbortSignal,
  options: DiscoverOptions = {},
): Promise<DiscoverResult> {
  const { maxQueries, resume, readSite, findSite, ...saveOptions } = options;
  const result: DiscoverResult = { stats: [], inserted: [], mapsNames: new Map() };
  const triedSites = new Set<string>();
  const search = { stopped: false, failures: 0 };

  for (const provider of providers) {
    const planned = queriesFor(provider, places, place);
    const queries = maxQueries === undefined ? planned : planned.slice(0, maxQueries);
    const stats: ProviderStats = {
      provider: provider.name,
      queries: queries.length,
      plannedQueries: planned.length,
      queriesDone: 0,
      calls: 0,
      found: 0,
      inserted: 0,
      alreadySeen: 0,
      unnamed: 0,
    };
    result.stats.push(stats);

    const tier = resume?.tiers[provider.name];
    const logged = tier !== undefined ? resume : undefined;
    const finished = new Map<string, Set<string>>();
    const isFinished = (query: ProviderQuery, text: string): boolean => {
      if (logged === undefined || logged.force === true || tier === undefined) return false;
      const key = query.area.place.key;
      if (!finished.has(key)) {
        const since = new Date((saveOptions.now ?? new Date()).getTime() - logged.validForDays * DAY_MS);
        finished.set(key, doneQueryTexts(db, { provider: provider.name, placeKey: key, tier }, since));
      }
      return finished.get(key)!.has(text);
    };
    if (logged !== undefined) stats.queriesSkipped = 0;
    if (readSite !== undefined) stats.sites = { saved: 0, refreshed: 0, empty: 0, blocked: 0, failed: 0, alreadyRead: 0, reasons: {}, searched: 0, matched: 0, instagramFound: 0, misses: {}, searchFailed: 0 };

    for (const query of queries) {
      const text = logText(query);
      if (text !== undefined && isFinished(query, text)) {
        stats.queriesSkipped = (stats.queriesSkipped ?? 0) + 1;
        continue;
      }
      try {
        const found = await provider.search(query, {
          runId,
          signal,
          onReserve: (calls) => (stats.calls += calls),
        });
        const saved = saveSightings(db, runId, found.sightings, saveOptions);
        found.sightings.forEach((sighting, index) => {
          if (sighting.source === "places" && sighting.name !== undefined) result.mapsNames.set(saved.ids[index]!, sighting.name);
        });
        // Read the shops' sites before the query counts as finished: a crash then repeats one query.
        if (readSite !== undefined && stats.sites !== undefined) {
          const cities = [...new Set([query.area.name, query.area.place.name])];
          await readSitesOf(
            { db, runId, stats: stats.sites, tried: triedSites, readSite, findSite, search, signal, saveOptions },
            found.sightings,
            cities,
          );
        }
        if (text !== undefined && tier !== undefined && logged !== undefined) {
          markQueryDone(db, { provider: provider.name, placeKey: query.area.place.key, queryText: text, tier }, runId, saveOptions.now);
        }
        stats.queriesDone += 1;
        stats.found += found.sightings.length;
        stats.unnamed += found.unnamed;
        stats.inserted += saved.inserted;
        stats.alreadySeen += saved.alreadySeen;
        result.inserted.push(...saved.insertedSightings);
      } catch (error) {
        // Ctrl-C (or a cancelled job) stops the whole run, not just this provider.
        if (signal?.aborted) throw error;
        if (error instanceof BudgetExceededError) stats.budgetStop = error.message;
        else stats.error = error instanceof Error ? error.message : String(error);
        break;
      }
    }
  }
  return result;
}
