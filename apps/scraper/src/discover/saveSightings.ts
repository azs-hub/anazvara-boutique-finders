import { and, eq } from "drizzle-orm";
import { type Db, sightings as sightingsTable } from "@anazvara/database";
import type { Sighting } from "../providers/types.js";

export interface SaveResult {
  inserted: number;
  alreadySeen: number;
  /** The sightings that were new, in input order. */
  insertedSightings: Sighting[];
  /** The sightings row id of every input sighting, new or already seen, in input order. */
  ids: number[];
}

export interface SaveOptions {
  now?: Date;
  /** How long Places coordinates may be cached (main spec 7.1). */
  coordinateTtlDays?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Coordinates and, for Places, when they must be deleted. */
function coordinates(sighting: Sighting, options: SaveOptions) {
  const lat = sighting.lat ?? null;
  const lng = sighting.lng ?? null;
  const expires =
    sighting.source === "places" && lat !== null && lng !== null
      ? new Date((options.now ?? new Date()).getTime() + (options.coordinateTtlDays ?? 30) * DAY_MS).toISOString()
      : null;
  return { lat, lng, coordsExpireAt: expires };
}

/**
 * The sightings row for one sighting: unmerged (no business yet), tagged with
 * the run that found it. A Places sighting keeps only what main spec 7.1
 * allows: its place id (external id), Maps URL, the query, and coordinates
 * with an expiry. Its name, address, phone, website and raw response are
 * never stored, whatever the provider returned.
 */
export function toRow(sighting: Sighting, runId: number, options: SaveOptions = {}): typeof sightingsTable.$inferInsert {
  const places = sighting.source === "places";
  return {
    businessId: null,
    source: sighting.source,
    externalId: sighting.externalId,
    placeKey: sighting.placeKey,
    runId,
    sourceUrl: sighting.url ?? null,
    query: sighting.query ?? null,
    name: places ? null : (sighting.name ?? null),
    address: places ? null : (sighting.address ?? null),
    phone: places ? null : (sighting.phone ?? null),
    website: places ? null : (sighting.website ?? null),
    instagram: places ? null : (sighting.instagram ?? null),
    ...coordinates(sighting, options),
    rawJson: places ? {} : (sighting.raw ?? {}),
  };
}

/**
 * Saves sightings before any matching, so a crash later loses nothing. A
 * sighting already stored for the same source, external id and place is left
 * as it was (first run wins) and counted as already seen; a Places one only
 * gets its coordinates and their expiry refreshed.
 */
export function saveSightings(
  db: Db,
  runId: number,
  sightings: readonly Sighting[],
  options: SaveOptions = {},
): SaveResult {
  return db.transaction((tx) => {
    const insertedSightings: Sighting[] = [];
    const ids: number[] = [];
    for (const sighting of sightings) {
      const existing = tx
        .select({ id: sightingsTable.id })
        .from(sightingsTable)
        .where(
          and(
            eq(sightingsTable.source, sighting.source),
            eq(sightingsTable.externalId, sighting.externalId),
            eq(sightingsTable.placeKey, sighting.placeKey),
          ),
        )
        .get();
      if (existing !== undefined) {
        if (sighting.source === "places") {
          tx.update(sightingsTable).set(coordinates(sighting, options)).where(eq(sightingsTable.id, existing.id)).run();
        }
        ids.push(existing.id);
        continue;
      }
      const row = tx
        .insert(sightingsTable)
        .values(toRow(sighting, runId, options))
        .returning({ id: sightingsTable.id })
        .get();
      ids.push(row.id);
      insertedSightings.push(sighting);
    }
    return {
      inserted: insertedSightings.length,
      alreadySeen: sightings.length - insertedSightings.length,
      insertedSightings,
      ids,
    };
  });
}
