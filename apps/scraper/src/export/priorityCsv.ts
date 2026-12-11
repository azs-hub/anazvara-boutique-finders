import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, asc, eq } from "drizzle-orm";
import type { ScoringConfig } from "@anazvara/scoring";
import { businesses, qualifications, sightings, type Db } from "@anazvara/database";
import { assessShop, type Assessment } from "../qualify/assess.js";
import { findChainMatch, type ChainTerm } from "../resolve/chains.js";
import { FACT_NAMES, type Qualification } from "../qualify/facts.js";
import { csvCell, UTF8_BOM } from "./outreachCsv.js";

export type Tier = "A" | "B" | "C" | "To check";

/** One shop in the priority CSV. Empty string means "not known". */
export interface PriorityRow {
  tier: Tier;
  /** Null for "To check": no judged text, so no score. */
  score: number | null;
  name: string;
  city: string;
  instagram: string;
  email: string;
  phone: string;
  website: string;
  why: string;
  mapsUrl: string;
  /** Google place id, empty when the shop has none. Not written to the CSV: `eval` finds reference shops by it. */
  mapsPlaceId: string;
  /** Sorting only, not written. */
  hasInstagram: boolean;
  /** Sorting only: for "To check", shops with no text come before shops whose text shows no goods. */
  noGoods: boolean;
}

export const PRIORITY_HEADERS = [
  "Rank",
  "Tier",
  "Score",
  "Name",
  "City",
  "Instagram",
  "Email",
  "Phone",
  "Website",
  "Why",
  "Google Maps",
  "Follow-up",
] as const;

const TIER_ORDER: Record<Tier, number> = { A: 0, B: 1, C: 2, "To check": 3 };
const MAX_QUOTE = 80;

const clip = (quote: string): string => (quote.length > MAX_QUOTE ? `${quote.slice(0, MAX_QUOTE - 1)}…` : quote);

/** A short sentence a person can check: what the site said (with quotes), and what is still unknown. */
export function whyText(assessment: Assessment, qualification: Qualification | undefined): string {
  if (assessment.kind === "review") {
    const what = assessment.reason === "no site text" ? "No site text" : "Site text shows no clothing or lifestyle goods";
    return `${what}; ${assessment.hasInstagram ? "Instagram available" : "contact available"}, check by hand`;
  }
  if (assessment.kind === "no contact" || qualification === undefined) return "";
  const said = FACT_NAMES.filter((name) => qualification.facts[name].answer !== "unknown").map(
    (name) => `${name}: ${qualification.facts[name].answer} "${clip(qualification.facts[name].quote)}"`,
  );
  const unknown = assessment.kind === "scored" ? assessment.breakdown.filter((item) => item.answer === "unknown").map((item) => item.criterion) : [];
  const flags = assessment.kind === "scored" ? assessment.flags : [];
  const warning = flags.length > 0 ? [`FLAG possible ${flags.join(" and ")} (score capped at 30, check by hand)`] : [];
  return [...warning, ...said, ...(unknown.length > 0 ? [`unknown: ${unknown.join(", ")}`] : [])].join("; ");
}

function tierOf(assessment: Assessment): Tier | undefined {
  if (assessment.kind === "review") return "To check";
  if (assessment.kind === "no contact") return undefined;
  return assessment.fit === "high" ? "A" : assessment.fit === "medium" ? "B" : "C";
}

export interface PriorityExportOptions {
  /** Chain terms that apply to this place (see applicableTerms). A shop whose name matches one is left out, even if it was saved before the term existed. */
  chainTerms?: readonly ChainTerm[];
  /** Told about each shop left out for a chain term: its name and the term that matched. */
  onChainLeftOut?: (name: string, term: string) => void;
}

/**
 * Shops of a place, best first: A, B, C by score, then the ones to check by hand (Instagram first).
 * Chains (from the chain list, checked again at every export) and shops with no way to reach them are left out.
 */
export function priorityRowsForExport(
  db: Db,
  placeKey: string,
  placeName: string,
  scoring: ScoringConfig,
  options: PriorityExportOptions = {},
): PriorityRow[] {
  const shops = db
    .selectDistinct({
      id: businesses.id,
      name: businesses.name,
      city: businesses.city,
      locality: businesses.locality,
      instagram: businesses.instagram,
      email: businesses.email,
      phone: businesses.phone,
      website: businesses.website,
      mapsUrl: businesses.mapsUrl,
      mapsPlaceId: businesses.mapsPlaceId,
    })
    .from(businesses)
    .innerJoin(sightings, eq(sightings.businessId, businesses.id))
    .where(and(eq(sightings.placeKey, placeKey), eq(businesses.doNotContact, false)))
    .orderBy(asc(businesses.id))
    .all();

  // Latest saved answer per business (any model): later rows replace earlier ones.
  const latest = new Map<number, Qualification>();
  for (const row of db.select().from(qualifications).orderBy(asc(qualifications.id)).all()) {
    latest.set(row.businessId, row.json as Qualification);
  }

  const rows: PriorityRow[] = [];
  for (const shop of shops) {
    const chain = options.chainTerms === undefined ? undefined : findChainMatch(shop.name, options.chainTerms);
    if (chain !== undefined) {
      options.onChainLeftOut?.(shop.name, chain.term);
      continue;
    }
    const qualification = latest.get(shop.id);
    const assessment = assessShop(qualification, shop, scoring);
    const tier = tierOf(assessment);
    if (tier === undefined) continue;
    rows.push({
      tier,
      score: assessment.kind === "scored" ? assessment.score : null,
      name: shop.name,
      city: shop.city || shop.locality || placeName,
      instagram: shop.instagram ?? "",
      email: shop.email ?? "",
      phone: shop.phone ?? "",
      website: shop.website ?? "",
      why: whyText(assessment, qualification),
      mapsUrl: shop.mapsUrl ?? "",
      mapsPlaceId: shop.mapsPlaceId ?? "",
      hasInstagram: (shop.instagram ?? "").trim() !== "",
      noGoods: assessment.kind === "review" && assessment.reason === "no sign of goods",
    });
  }
  return rows.sort(
    (a, b) =>
      TIER_ORDER[a.tier] - TIER_ORDER[b.tier] ||
      (a.tier === "To check" ? Number(a.noGoods) - Number(b.noGoods) || Number(b.hasInstagram) - Number(a.hasInstagram) : 0) ||
      (b.score ?? 0) - (a.score ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

/** CSV text (comma separated, CRLF line ends, UTF-8 byte order mark first). Rank starts at 1. */
export function priorityCsv(rows: readonly PriorityRow[]): string {
  const lines = [
    PRIORITY_HEADERS.join(","),
    ...rows.map((row, index) =>
      [
        String(index + 1),
        row.tier,
        row.score === null ? "" : String(row.score),
        row.name,
        row.city,
        row.instagram,
        row.email,
        row.phone,
        row.website,
        row.why,
        row.mapsUrl,
        "",
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

export function writePriorityCsv(path: string, rows: readonly PriorityRow[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, priorityCsv(rows));
}
