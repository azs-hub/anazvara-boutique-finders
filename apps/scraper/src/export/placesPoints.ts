import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { sightings, type Db } from "@anazvara/database";

/**
 * An anonymous Google Places point: only what main spec 7.1 lets us keep (place id, Maps link and
 * coordinates cached for at most 30 days). No name, address or website exists to export.
 */
export interface PlacesPointExport {
  /** Google place id. */
  id: string;
  lat: number;
  lng: number;
  mapsUrl: string | null;
  /** ISO time after which the coordinates are deleted from the database. Do not show them after this. */
  coordsExpireAt: string | null;
  source: "places";
}

/**
 * Places sightings of one place that still have coordinates and are not yet linked to a business
 * (linked ones are already shown as OSM shops). For local use only: Google's terms probably do not
 * allow showing Places data on a non-Google map, so do not publish this file.
 */
export function placesPointsForExport(db: Db, placeKey: string): PlacesPointExport[] {
  const rows = db
    .select({
      id: sightings.externalId,
      lat: sightings.lat,
      lng: sightings.lng,
      mapsUrl: sightings.sourceUrl,
      coordsExpireAt: sightings.coordsExpireAt,
    })
    .from(sightings)
    .where(
      and(
        eq(sightings.source, "places"),
        eq(sightings.placeKey, placeKey),
        isNull(sightings.businessId),
        isNotNull(sightings.lat),
        isNotNull(sightings.lng),
      ),
    )
    .orderBy(asc(sightings.id))
    .all();

  return rows.flatMap((row) =>
    row.lat === null || row.lng === null
      ? []
      : [{ id: row.id, lat: row.lat, lng: row.lng, mapsUrl: row.mapsUrl, coordsExpireAt: row.coordsExpireAt, source: "places" as const }],
  );
}
