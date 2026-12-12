import { readFileSync } from "node:fs";
import { z } from "zod";
import type { PriorityRow } from "../export/priorityCsv.js";
import { sameShopName } from "./sameShopName.js";

const referenceSchema = z.object({
  name: z.string().min(1),
  /** Key of the catalog place (config/places.json), e.g. "goa". */
  place: z.string().min(1),
  locality: z.string().optional(),
  /** Google place id: how a reference is found again in the database. */
  placeId: z.string().min(1),
});

/** eval/golden.json: reference stockists per market, and look-alikes that are not targets (read apart). */
const goldenSchema = z.record(z.string(), z.object({ referenceStockists: z.array(referenceSchema) }));

export type Reference = z.infer<typeof referenceSchema>;

export function parseGolden(json: unknown): Reference[] {
  return Object.values(goldenSchema.parse(json)).flatMap((market) => market.referenceStockists);
}

export function loadGolden(path: string): Reference[] {
  return parseGolden(JSON.parse(readFileSync(path, "utf8")));
}

const lookAlikeSchema = z.record(z.string(), z.object({ lookAlikesNo: z.array(referenceSchema).default([]) }));

/** Shops that look like a target but are not one (too luxury, wrong style...). Same fields as a reference. */
export function parseLookAlikes(json: unknown): Reference[] {
  return Object.values(lookAlikeSchema.parse(json)).flatMap((market) => market.lookAlikesNo);
}

export function loadLookAlikes(path: string): Reference[] {
  return parseLookAlikes(JSON.parse(readFileSync(path, "utf8")));
}

export interface ReferenceResult {
  reference: Reference;
  /** In the priority list, whatever its tier. */
  found: boolean;
  /** Position in the sorted list, starting at 1. */
  rank?: number;
  tier?: PriorityRow["tier"];
  /** The name the list shows for it. */
  listedAs?: string;
  /** Found, but under a name that is not the reference's name. */
  nameDiffers?: boolean;
}

export interface GoldenReport {
  results: ReferenceResult[];
  foundCount: number;
}

/**
 * Looks each reference of a place up in the priority list, by Google place id.
 * "Found" means present in the list at any tier; the tier and name are reported next to it.
 */
export function goldenReport(references: readonly Reference[], rows: readonly PriorityRow[], placeKey: string): GoldenReport {
  const results = references
    .filter((reference) => reference.place === placeKey)
    .map((reference): ReferenceResult => {
      const index = rows.findIndex((row) => row.mapsPlaceId === reference.placeId);
      const row = rows[index];
      if (row === undefined) return { reference, found: false };
      return {
        reference,
        found: true,
        rank: index + 1,
        tier: row.tier,
        listedAs: row.name,
        nameDiffers: !sameShopName(reference.name, row.name),
      };
    });
  return { results, foundCount: results.filter((result) => result.found).length };
}

/** Lines to print: the count, then one line per reference. */
export function goldenLines(report: GoldenReport, placeKey: string): string[] {
  const lines = [`Golden set (${placeKey}): ${report.foundCount} of ${report.results.length} found in the priority list`];
  for (const { reference, found, rank, tier, listedAs, nameDiffers } of report.results) {
    lines.push(
      found
        ? `  found    ${reference.name}  rank ${rank}, ${tier}${nameDiffers === true ? `  <- listed as "${listedAs}"` : ""}`
        : `  MISSING  ${reference.name}`,
    );
  }
  return lines;
}

export interface LookAlikeResult {
  reference: Reference;
  rank?: number;
  tier?: PriorityRow["tier"];
  /** Not in tier A or B: either absent from the list or kept low. Tier A or B is a mistake. */
  passes: boolean;
}

export interface LookAlikeReport {
  results: LookAlikeResult[];
  /** How many look-alikes are wrongly in tier A or B. */
  wrongCount: number;
}

/** A look-alike passes when it is not in tier A or B. Looked up by Google place id, like references. */
export function lookAlikeReport(lookAlikes: readonly Reference[], rows: readonly PriorityRow[], placeKey: string): LookAlikeReport {
  const results = lookAlikes
    .filter((reference) => reference.place === placeKey)
    .map((reference): LookAlikeResult => {
      const index = rows.findIndex((row) => row.mapsPlaceId === reference.placeId);
      const row = rows[index];
      if (row === undefined) return { reference, passes: true };
      return { reference, rank: index + 1, tier: row.tier, passes: row.tier !== "A" && row.tier !== "B" };
    });
  return { results, wrongCount: results.filter((result) => !result.passes).length };
}

/** Lines to print: empty when there is no look-alike for this place. */
export function lookAlikeLines(report: LookAlikeReport, placeKey: string): string[] {
  if (report.results.length === 0) return [];
  const lines = [`Look-alikes (${placeKey}): ${report.wrongCount} of ${report.results.length} wrongly in tier A or B`];
  for (const { reference, rank, tier, passes } of report.results) {
    lines.push(tier === undefined ? `  ok       ${reference.name}  not in the list` : `  ${passes ? "ok      " : "WRONG   "} ${reference.name}  rank ${rank}, ${tier}`);
  }
  return lines;
}
