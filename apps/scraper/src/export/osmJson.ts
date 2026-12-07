import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { businesses, sightings, type Db } from "@anazvara/database";

/** One shop in the JSON file read by the Nuxt viewer. */
export interface OsmShopExport {
  /** OSM element id, e.g. "node/123". Stable key for the viewer. */
  id: string;
  name: string;
  lat: number | null;
  lng: number | null;
  address: string | null;
  /** The OSM `shop` tag (clothes, boutique, fashion...). */
  type: string | null;
  website: string | null;
  source: "osm";
}

function shopTag(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const shop = (raw as Record<string, unknown>).shop;
  return typeof shop === "string" ? shop : null;
}

/**
 * Businesses (chains already dropped, duplicates merged) that have an OSM sighting for this place.
 * Every field comes from the OSM sighting, never from Places (main spec 7.1: no Maps data in exports).
 * A business with several OSM sightings uses the first one. Sorted by name.
 */
export function osmShopsForExport(db: Db, placeKey: string): OsmShopExport[] {
  const rows = db
    .select({
      businessId: businesses.id,
      name: businesses.name,
      externalId: sightings.externalId,
      lat: sightings.lat,
      lng: sightings.lng,
      address: sightings.address,
      website: sightings.website,
      raw: sightings.rawJson,
    })
    .from(sightings)
    .innerJoin(businesses, eq(sightings.businessId, businesses.id))
    .where(and(eq(sightings.source, "osm"), eq(sightings.placeKey, placeKey)))
    .orderBy(asc(sightings.id))
    .all();

  const seen = new Set<number>();
  const shops: OsmShopExport[] = [];
  for (const row of rows) {
    if (seen.has(row.businessId)) continue;
    seen.add(row.businessId);
    shops.push({
      id: row.externalId,
      name: row.name,
      lat: row.lat,
      lng: row.lng,
      address: row.address,
      type: shopTag(row.raw),
      website: row.website,
      source: "osm",
    });
  }
  return shops.sort((a, b) => a.name.localeCompare(b.name));
}

export function writeOsmShopsJson(path: string, shops: readonly OsmShopExport[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(shops, null, 2)}\n`);
}
