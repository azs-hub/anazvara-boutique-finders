import { and, inArray, isNull } from "drizzle-orm";
import { type Db, sightings } from "@anazvara/database";
import type { ChainTerm } from "./chains.js";
import { classifySighting, DROP_REASONS, type DropReason, type FilterOutcome } from "./filter.js";

export interface FilterDecision {
  sightingId: number;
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
}

export function summarize(decisions: readonly FilterDecision[]): FilterSummary {
  const summary: FilterSummary = {
    sightings: decisions.length,
    dropped: Object.fromEntries(DROP_REASONS.map((reason) => [reason, 0])) as Record<DropReason, number>,
    byTerm: {},
    bareBrandNames: [],
    candidates: 0,
    namePending: 0,
  };
  for (const { name, outcome } of decisions) {
    if (outcome.kind === "candidate") {
      summary.candidates += 1;
      if (outcome.namePending) summary.namePending += 1;
      continue;
    }
    summary.dropped[outcome.reason] += 1;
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
 */
export function filterSightings(
  db: Db,
  placeKeys: readonly string[],
  terms: readonly ChainTerm[],
): { decisions: FilterDecision[]; summary: FilterSummary } {
  if (placeKeys.length === 0) return { decisions: [], summary: summarize([]) };
  const rows = db
    .select({
      id: sightings.id,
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

  const decisions = rows.map((row) => ({ sightingId: row.id, name: row.name, outcome: classifySighting(row, terms) }));
  return { decisions, summary: summarize(decisions) };
}
