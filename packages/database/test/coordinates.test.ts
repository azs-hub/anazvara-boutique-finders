import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, type Db } from "../src/client.js";
import { clearExpiredCoordinates } from "../src/coordinates.js";
import { sightings } from "../src/schema.js";
import { insertSighting } from "./helpers.js";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  db.$client.close();
});

describe("clearExpiredCoordinates", () => {
  test("nulls coordinates whose expiry has passed and leaves the rest", () => {
    const expired = insertSighting(db, { source: "places", lat: 15.6, lng: 73.7, coordsExpireAt: "2026-11-01T00:00:00.000Z" });
    const fresh = insertSighting(db, { source: "places", lat: 15.6, lng: 73.7, coordsExpireAt: "2026-12-27T00:00:00.000Z" });
    const osm = insertSighting(db, { source: "osm", lat: 15.5, lng: 73.8 });

    expect(clearExpiredCoordinates(db, new Date("2026-11-27T00:00:00.000Z"))).toBe(1);

    const rows = new Map(db.select().from(sightings).all().map((row) => [row.id, row]));
    expect(rows.get(expired.id)).toMatchObject({ lat: null, lng: null, coordsExpireAt: null, externalId: expired.externalId });
    expect(rows.get(fresh.id)).toMatchObject({ lat: 15.6, lng: 73.7 });
    expect(rows.get(osm.id)).toMatchObject({ lat: 15.5, lng: 73.8, coordsExpireAt: null });
  });

  test("a sighting expiring exactly now is cleared; a second call clears nothing", () => {
    insertSighting(db, { source: "places", lat: 1, lng: 2, coordsExpireAt: "2026-11-27T00:00:00.000Z" });
    const now = new Date("2026-11-27T00:00:00.000Z");
    expect(clearExpiredCoordinates(db, now)).toBe(1);
    expect(clearExpiredCoordinates(db, now)).toBe(0);
  });
});
