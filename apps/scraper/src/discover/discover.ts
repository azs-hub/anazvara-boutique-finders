import { doneQueryTexts, markQueryDone, sightings as sightingsTable, type Db } from "@anazvara/database";
import { bboxAreas, type Place, type ProviderName } from "@anazvara/shared";
import { and, eq } from "drizzle-orm";
import type { SiteRead } from "../enrich/readSite.js";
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
}

export interface SiteStats {
  /** Sites read and saved as a website sighting. */
  saved: number;
  /** Sites read that said nothing usable (no name, Instagram or phone). */
  empty: number;
  /** Sites skipped: robots.txt said no. */
  blocked: number;
  /** Sites that could not be fetched. */
  failed: number;
  /** Places already read earlier (this run or before): not read again. */
  alreadyRead: number;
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
export function websiteSighting(placeSighting: Sighting, read: Extract<SiteRead, { status: "read" }>): Sighting | undefined {
  const { name, instagram, phone } = read.info;
  if (name === null && instagram === null && phone === null) return undefined;
  return {
    source: "website",
    externalId: placeSighting.externalId,
    placeKey: placeSighting.placeKey,
    ...(name !== null && { name }),
    ...(instagram !== null && { instagram }),
    ...(phone !== null && { phone }),
  };
}

function alreadyHasWebsiteSighting(db: Db, sighting: Sighting): boolean {
  return (
    db
      .select({ id: sightingsTable.id })
      .from(sightingsTable)
      .where(
        and(
          eq(sightingsTable.source, "website"),
          eq(sightingsTable.externalId, sighting.externalId),
          eq(sightingsTable.placeKey, sighting.placeKey),
        ),
      )
      .get() !== undefined
  );
}

/**
 * Reads the site of each Places sighting of one query, one at a time, and saves what it finds.
 * `tried` holds the place ids attempted in this run, so a shop that shows up in several queries
 * is read once even when its read failed.
 */
async function readSitesOf(
  db: Db,
  runId: number,
  found: readonly Sighting[],
  stats: SiteStats,
  tried: Set<string>,
  readSite: NonNullable<DiscoverOptions["readSite"]>,
  signal: AbortSignal | undefined,
  saveOptions: SaveOptions,
): Promise<void> {
  for (const sighting of found) {
    if (sighting.source !== "places" || sighting.website === undefined) continue;
    if (tried.has(sighting.externalId) || alreadyHasWebsiteSighting(db, sighting)) {
      stats.alreadyRead += 1;
      continue;
    }
    tried.add(sighting.externalId);
    const read = await readSite(sighting.website, signal);
    if (read.status === "blocked") stats.blocked += 1;
    else if (read.status === "failed") stats.failed += 1;
    else {
      const fromSite = websiteSighting(sighting, read);
      if (fromSite === undefined) stats.empty += 1;
      else {
        saveSightings(db, runId, [fromSite], saveOptions);
        stats.saved += 1;
      }
    }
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
  const { maxQueries, resume, readSite, ...saveOptions } = options;
  const result: DiscoverResult = { stats: [], inserted: [], mapsNames: new Map() };
  const triedSites = new Set<string>();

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
    if (readSite !== undefined) stats.sites = { saved: 0, empty: 0, blocked: 0, failed: 0, alreadyRead: 0 };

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
          await readSitesOf(db, runId, found.sightings, stats.sites, triedSites, readSite, signal, saveOptions);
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
