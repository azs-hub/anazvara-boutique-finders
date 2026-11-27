import { and, isNotNull, lte } from "drizzle-orm";
import type { DbOrTx } from "./client.js";
import { sightings } from "./schema.js";

/**
 * Deletes cached coordinates whose time is up (sightings.coords_expire_at),
 * e.g. Places coordinates after 30 days (main spec 7.1). Returns how many
 * sightings lost their coordinates.
 */
export function clearExpiredCoordinates(db: DbOrTx, now: Date = new Date()): number {
  return db
    .update(sightings)
    .set({ lat: null, lng: null, coordsExpireAt: null })
    .where(and(isNotNull(sightings.coordsExpireAt), lte(sightings.coordsExpireAt, now.toISOString())))
    .run().changes;
}
