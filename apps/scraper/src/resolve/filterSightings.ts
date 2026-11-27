import { and, inArray, isNull } from "drizzle-orm";
import { type Db, sightings } from "@anazvara/database";
import type { ChainTerm } from "./chains.js";
import { classifySighting, DROP_REASONS, type DropReason, type FilterOutcome } from "./filter.js";

export interface FilterDecision {
  sightingId: number;
  /** The stored name; for a Places sighting "Maps place <id>", never its Maps name. */
  name: string | null;
  outcome: FilterOutcome;
}

/** Counts stored on the run (stats_json.filter) and printed by find. */
export interface FilterSummary {
  /** Unmerged sightings looked at. */
  sightings: number;
  dropped: Record<DropReason, number>;
  /** Drops by chain term, e.g. { "zudio (word)": 2 }. */
  byTerm: Record<string, number>;
  /** Names dropped for a brand tag without wikidata: worth a look, the tag is less reliable. */
  bareBrandNames: string[];
  candidates: number;
  /** Candidates without a name (proposed for review). */
  namePending: number;
  /** Of the drops above, those of Places sightings: reason and count only, never a name. */
  placesDropped: Record<DropReason, number>;
  /** Places sightings this run did not fetch, so not checked (see FilterOutcome "deferred"). */
  deferred: number;
}

const zeroDrops = () => Object.fromEntries(DROP_REASONS.map((reason) => [reason, 0])) as Record<DropReason, number>;

export function summarize(decisions: readonly FilterDecision[], placesIds: ReadonlySet<number> = new Set()): FilterSummary {
  const summary: FilterSummary = {
    sightings: decisions.length,
    dropped: zeroDrops(),
    byTerm: {},
    bareBrandNames: [],
    candidates: 0,
    namePending: 0,
    placesDropped: zeroDrops(),
    deferred: 0,
  };
  for (const { sightingId, name, outcome } of decisions) {
    if (outcome.kind === "deferred") {
      summary.deferred += 1;
      continue;
    }
    if (outcome.kind === "candidate") {
      summary.candidates += 1;
      if (outcome.namePending) summary.namePending += 1;
      continue;
    }
    summary.dropped[outcome.reason] += 1;
    if (placesIds.has(sightingId)) summary.placesDropped[outcome.reason] += 1;
    if (outcome.reason === "term") {
      const key = `${outcome.term} (${outcome.matchType})`;
      summary.byTerm[key] = (summary.byTerm[key] ?? 0) + 1;
    }
    if (outcome.reason === "brand (no wikidata)") summary.bareBrandNames.push(name ?? `(unnamed, brand ${outcome.brand})`);
  }
  return summary;
}

/**
 * Classifies every unmerged sighting of the searched places. Nothing is written:
 * sightings stay as they are, and creating businesses from candidates is 2b-2.
 * A Places sighting is classified with its Maps name from `mapsNames` (this
 * run's memory); without one it is deferred.
 */
export function filterSightings(
  db: Db,
  placeKeys: readonly string[],
  terms: readonly ChainTerm[],
  mapsNames: ReadonlyMap<number, string> = new Map(),
): { decisions: FilterDecision[]; summary: FilterSummary } {
  if (placeKeys.length === 0) return { decisions: [], summary: summarize([]) };
  const rows = db
    .select({
      id: sightings.id,
      source: sightings.source,
      externalId: sightings.externalId,
      name: sightings.name,
      website: sightings.website,
      instagram: sightings.instagram,
      phone: sightings.phone,
      rawJson: sightings.rawJson,
    })
    .from(sightings)
    .where(and(isNull(sightings.businessId), inArray(sightings.placeKey, [...placeKeys])))
    .orderBy(sightings.id)
    .all();

  const placesIds = new Set<number>();
  const decisions = rows.map((row): FilterDecision => {
    if (row.source !== "places") return { sightingId: row.id, name: row.name, outcome: classifySighting(row, terms) };
    placesIds.add(row.id);
    const label = `Maps place ${row.externalId}`;
    if (!mapsNames.has(row.id)) return { sightingId: row.id, name: label, outcome: { kind: "deferred", reason: "maps_name_not_in_memory" } };
    return { sightingId: row.id, name: label, outcome: classifySighting({ ...row, name: mapsNames.get(row.id)! }, terms) };
  });
  return { decisions, summary: summarize(decisions, placesIds) };
}
