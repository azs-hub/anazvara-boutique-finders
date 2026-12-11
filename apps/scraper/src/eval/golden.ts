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

/** eval/golden.json: reference stockists per market. Only `referenceStockists` is read for now. */
const goldenSchema = z.record(z.string(), z.object({ referenceStockists: z.array(referenceSchema) }));

export type Reference = z.infer<typeof referenceSchema>;

export function parseGolden(json: unknown): Reference[] {
  return Object.values(goldenSchema.parse(json)).flatMap((market) => market.referenceStockists);
}

export function loadGolden(path: string): Reference[] {
  return parseGolden(JSON.parse(readFileSync(path, "utf8")));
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
