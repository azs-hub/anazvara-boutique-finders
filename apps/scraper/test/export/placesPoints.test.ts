import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, startRun, type Db } from "@anazvara/database";
import { saveSightings } from "../../src/discover/saveSightings.js";
import { placesPointsForExport } from "../../src/export/placesPoints.js";
import type { Sighting } from "../../src/providers/types.js";

let db: Db;
let runId: number;
const NOW = new Date("2026-12-07T00:00:00.000Z");

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

const place = (id: string, extra: Partial<Sighting> = {}): Sighting => ({
  source: "places",
  externalId: id,
  placeKey: "goa",
  url: `https://www.google.com/maps/search/?api=1&query_place_id=${id}`,
  lat: 15.5,
  lng: 73.8,
  ...extra,
});

describe("placesPointsForExport", () => {
  test("exports only id, coordinates, Maps link and expiry", () => {
    saveSightings(db, runId, [place("ChIJ-1")], { now: NOW });

    expect(placesPointsForExport(db, "goa")).toEqual([
      {
        id: "ChIJ-1",
        lat: 15.5,
        lng: 73.8,
        mapsUrl: "https://www.google.com/maps/search/?api=1&query_place_id=ChIJ-1",
        coordsExpireAt: "2027-01-06T00:00:00.000Z",
        source: "places",
      },
    ]);
  });

  test("leaves out expired coordinates, linked sightings, OSM sightings and other places", () => {
    const { ids } = saveSightings(
      db,
      runId,
      [
        { source: "places", externalId: "ChIJ-nocoords", placeKey: "goa" },
        place("ChIJ-linked"),
        place("ChIJ-elsewhere", { placeKey: "mumbai" }),
        { source: "osm", externalId: "node/1", placeKey: "goa", lat: 15.5, lng: 73.8 },
      ],
      { now: NOW },
    );
    const business = db
      .insert(businesses)
      .values({ name: "Known shop", firstSeenRun: runId, updatedAt: "2026-12-07" })
      .returning({ id: businesses.id })
      .get().id;
    db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(business, ids[1]);

    expect(placesPointsForExport(db, "goa")).toEqual([]);
  });
});
