import { and, asc, eq, inArray, or } from "drizzle-orm";
import type { Db, DbOrTx } from "./client.js";
import type { Business } from "./overrides.js";
import {
  businesses,
  businessMerges,
  evidence,
  outreachLog,
  overrides,
  pages,
  qualifications,
  sightings,
  type MergeConfidence,
} from "./schema.js";

export type BusinessMerge = typeof businessMerges.$inferSelect;

/** Fields the user sets in the CRM. The scraper never writes them. */
export function hasCrmData(business: Business): boolean {
  return (
    business.crmStatus !== null ||
    business.lastContacted !== null ||
    business.nextFollowUp !== null ||
    business.notes !== null ||
    business.doNotContact
  );
}

/**
 * Fields a merge copies from the merged business to the survivor when the
 * survivor has none, unless the user locked them (an override). These are the
 * fields resolve copies from sightings.
 */
export const MERGE_FILL_FIELDS = [
  ["address", "address"],
  ["city", "city"],
  ["country", "country"],
  ["website", "website"],
  ["websiteDomain", "website_domain"],
  ["instagram", "instagram"],
  ["phone", "phone"],
  ["lat", "lat"],
  ["lng", "lng"],
  ["mapsPlaceId", "maps_place_id"],
  ["mapsUrl", "maps_url"],
] as const satisfies readonly (readonly [keyof Business, string])[];

export interface MergeInput {
  survivorId: number;
  mergedId: number;
  runId?: number;
  confidence: MergeConfidence;
  reason: string;
  now?: Date;
}

/**
 * Merges one business into another, in one transaction: sightings, pages,
 * qualifications, evidence and overrides move to the survivor first (foreign
 * keys block the delete otherwise), the merge is recorded in business_merges
 * with a snapshot of the merged row, and only then is the merged row deleted.
 * An override or page the survivor already has stays the survivor's; the
 * merged one is kept in the snapshot. The survivor's empty fields are filled
 * from the merged business, except locked ones. CRM fields are never written:
 * a merged business with CRM data is refused.
 */
export function mergeBusinesses(db: DbOrTx, input: MergeInput): BusinessMerge {
  const { survivorId, mergedId, now = new Date() } = input;
  if (survivorId === mergedId) throw new Error(`Cannot merge business ${survivorId} into itself`);

  return db.transaction((tx) => {
    const load = (id: number) => {
      const row = tx.select().from(businesses).where(eq(businesses.id, id)).get();
      if (row === undefined) throw new Error(`Business ${id} not found`);
      return row;
    };
    const survivor = load(survivorId);
    const merged = load(mergedId);
    const hasContacts = tx.select({ id: outreachLog.id }).from(outreachLog).where(eq(outreachLog.businessId, mergedId)).get() !== undefined;
    if (hasCrmData(merged) || hasContacts) {
      throw new Error(`Business ${mergedId} has CRM data; merge it into ${survivorId} by hand or the other way round`);
    }

    // Pages: unique per business + URL. A URL the survivor has already keeps the survivor's page;
    // evidence that pointed at the merged page points at the survivor's.
    const survivorPages = new Map(
      tx.select().from(pages).where(eq(pages.businessId, survivorId)).all().map((page) => [page.url, page.id]),
    );
    const mergedPages = tx.select().from(pages).where(eq(pages.businessId, mergedId)).all();
    const pagesNotMoved = mergedPages.filter((page) => survivorPages.has(page.url));
    for (const page of pagesNotMoved) {
      tx.update(evidence).set({ pageId: survivorPages.get(page.url)! }).where(eq(evidence.pageId, page.id)).run();
    }

    // Overrides: one per business + field. The survivor's lock wins.
    const survivorFields = new Set(
      tx.select({ field: overrides.field }).from(overrides).where(eq(overrides.businessId, survivorId)).all().map((row) => row.field),
    );
    const mergedOverrides = tx.select().from(overrides).where(eq(overrides.businessId, mergedId)).all();
    const overridesNotMoved = mergedOverrides.filter((row) => survivorFields.has(row.field));

    const moved = {
      sightings: tx.update(sightings).set({ businessId: survivorId }).where(eq(sightings.businessId, mergedId)).run().changes,
      qualifications: tx
        .update(qualifications)
        .set({ businessId: survivorId })
        .where(eq(qualifications.businessId, mergedId))
        .run().changes,
      evidence: tx.update(evidence).set({ businessId: survivorId }).where(eq(evidence.businessId, mergedId)).run().changes,
      pages: 0,
      overrides: 0,
    };
    if (pagesNotMoved.length > 0) {
      tx.delete(pages).where(inArray(pages.id, pagesNotMoved.map((page) => page.id))).run();
    }
    moved.pages = tx.update(pages).set({ businessId: survivorId }).where(eq(pages.businessId, mergedId)).run().changes;
    if (overridesNotMoved.length > 0) {
      tx.delete(overrides)
        .where(and(eq(overrides.businessId, mergedId), inArray(overrides.field, overridesNotMoved.map((row) => row.field))))
        .run();
    }
    moved.overrides = tx
      .update(overrides)
      .set({ businessId: survivorId })
      .where(eq(overrides.businessId, mergedId))
      .run().changes;

    const record = tx
      .insert(businessMerges)
      .values({
        survivorId,
        mergedId,
        runId: input.runId ?? null,
        mergedAt: now.toISOString(),
        confidence: input.confidence,
        reason: input.reason,
        snapshot: { business: merged, moved, overridesNotMoved, pagesNotMoved },
      })
      .returning()
      .get();

    tx.delete(businesses).where(eq(businesses.id, mergedId)).run();

    // After the delete, so a unique maps_place_id can move to the survivor.
    const locked = new Set(
      tx.select({ field: overrides.field }).from(overrides).where(eq(overrides.businessId, survivorId)).all().map((row) => row.field),
    );
    const fill: Partial<Business> = {};
    for (const [property, column] of MERGE_FILL_FIELDS) {
      if (survivor[property] === null && merged[property] !== null && !locked.has(column)) {
        (fill as Record<string, unknown>)[property] = merged[property];
      }
    }
    tx.update(businesses)
      .set({ ...fill, firstSeenRun: Math.min(survivor.firstSeenRun, merged.firstSeenRun), updatedAt: now.toISOString() })
      .where(eq(businesses.id, survivorId))
      .run();

    return record;
  });
}

/** Merges recorded for a business, as survivor or as the merged one, oldest first. */
export function listMerges(db: Db, businessId: number): BusinessMerge[] {
  return db
    .select()
    .from(businessMerges)
    .where(or(eq(businessMerges.survivorId, businessId), eq(businessMerges.mergedId, businessId)))
    .orderBy(asc(businessMerges.id))
    .all();
}
