import type { Db } from "@anazvara/database";
import { bboxAreas, type Place, type ProviderName } from "@anazvara/shared";
import { BudgetExceededError } from "../providers/budget.js";
import type { BudgetedProvider, ProviderQuery, Sighting } from "../providers/types.js";
import { saveSightings, type SaveOptions } from "./saveSightings.js";

export interface DiscoverOptions extends SaveOptions {
  /** Send at most this many of each provider's planned queries (the first ones). */
  maxQueries?: number;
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
  const { maxQueries, ...saveOptions } = options;
  const result: DiscoverResult = { stats: [], inserted: [], mapsNames: new Map() };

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

    for (const query of queries) {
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
