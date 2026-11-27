import type { MatchType, SystemDecision } from "@anazvara/database";
import { findChainMatch, type ChainTerm } from "./chains.js";

/**
 * The first step of resolve: which sightings may become prospects. A dropped
 * sighting stays in the sightings table; only prospect creation is decided here.
 */

/** What classifySighting reads from a sightings row. */
export interface FilterInput {
  name: string | null;
  website: string | null;
  instagram: string | null;
  phone: string | null;
  rawJson: unknown;
}

export const DROP_REASONS = ["brand:wikidata", "brand (no wikidata)", "term", "unnamed_no_signal"] as const;
export type DropReason = (typeof DROP_REASONS)[number];

export type FilterOutcome =
  | { kind: "drop"; reason: "brand:wikidata"; brand: string; wikidata: string }
  | { kind: "drop"; reason: "brand (no wikidata)"; brand: string }
  | { kind: "drop"; reason: "term"; term: string; matchType: MatchType }
  // Not a prospect: no name and nothing to contact or look up.
  | { kind: "drop"; reason: "unnamed_no_signal" }
  // namePending: no name yet, so resolve must find one. systemDecision is a
  // proposal for when the business is created (2b-2), not something written here.
  | { kind: "candidate"; namePending: boolean; systemDecision?: SystemDecision }
  // A Places sighting this run did not fetch: its Maps name is not stored (main spec 7.1), so it
  // can be neither chain-checked nor matched by name until a run sees it again.
  | { kind: "deferred"; reason: "maps_name_not_in_memory" };

const asTags = (raw: unknown): Record<string, unknown> =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** Contact signals: website, Instagram, phone or email (email only exists in raw tags). */
export function hasContactSignal(input: FilterInput, tags: Record<string, unknown>): boolean {
  return [input.website, input.instagram, input.phone, tags.email, tags["contact:email"]].some(
    (value) => text(value) !== undefined,
  );
}

/**
 * Decides one sighting, in this order:
 * a. brand:wikidata tag → drop.
 * b. brand tag without wikidata → drop.
 * c. the name matches an active chain term → drop.
 * d. no name: any other brand:* tag → drop as (b); no website, Instagram, phone
 *    or email → drop as unnamed_no_signal; otherwise a candidate with its name
 *    pending, proposed for review.
 * Everything else is a candidate.
 */
export function classifySighting(input: FilterInput, terms: readonly ChainTerm[]): FilterOutcome {
  const tags = asTags(input.rawJson);
  const brand = text(tags.brand);
  const wikidata = text(tags["brand:wikidata"]);

  if (wikidata !== undefined) return { kind: "drop", reason: "brand:wikidata", brand: brand ?? "", wikidata };
  if (brand !== undefined) return { kind: "drop", reason: "brand (no wikidata)", brand };

  const name = text(input.name);
  if (name !== undefined) {
    const match = findChainMatch(name, terms);
    if (match !== undefined) return { kind: "drop", reason: "term", term: match.term, matchType: match.matchType };
    return { kind: "candidate", namePending: false };
  }

  // Unnamed. a and b caught brand and brand:wikidata; other brand tags (brand:en, brand:wikipedia) also mean a chain.
  const otherBrand = Object.keys(tags).find((key) => key.startsWith("brand:") && text(tags[key]) !== undefined);
  if (otherBrand !== undefined) return { kind: "drop", reason: "brand (no wikidata)", brand: text(tags[otherBrand]) ?? "" };
  if (!hasContactSignal(input, tags)) return { kind: "drop", reason: "unnamed_no_signal" };
  return { kind: "candidate", namePending: true, systemDecision: "review" };
}
