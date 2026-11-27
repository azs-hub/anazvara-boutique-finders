import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, sightings, startRun, type Db } from "@anazvara/database";
import { saveSightings } from "../../src/discover/saveSightings.js";
import type { Sighting } from "../../src/providers/types.js";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  db.$client.close();
});

const newRun = () => startRun(db, { command: "find", city: "goa" }).id;

const rang: Sighting = {
  source: "osm",
  externalId: "node/1",
  placeKey: "goa",
  query: "ql",
  url: "https://www.openstreetmap.org/node/1",
  name: "Rang",
  address: "Assagao",
  lat: 15.59,
  lng: 73.77,
  phone: "+91 1",
  website: "https://rang.example",
  instagram: "rang",
  raw: { name: "Rang", shop: "clothes" },
};
const bare: Sighting = { source: "osm", externalId: "way/2", placeKey: "goa" };

describe("saveSightings", () => {
  test("stores each sighting unmerged, with its run and every field", () => {
    const runId = newRun();

    const result = saveSightings(db, runId, [rang, bare]);

    expect(result).toEqual({ inserted: 2, alreadySeen: 0, insertedSightings: [rang, bare], ids: [1, 2] });
    expect(db.select().from(sightings).all()).toEqual([
      {
        id: 1,
        businessId: null,
        source: "osm",
        externalId: "node/1",
        placeKey: "goa",
        runId,
        sourceUrl: "https://www.openstreetmap.org/node/1",
        query: "ql",
        name: "Rang",
        address: "Assagao",
        lat: 15.59,
        lng: 73.77,
        phone: "+91 1",
        website: "https://rang.example",
        instagram: "rang",
        coordsExpireAt: null,
        rawJson: { name: "Rang", shop: "clothes" },
      },
      expect.objectContaining({ externalId: "way/2", name: null, rawJson: {} }),
    ]);
  });

  test("a sighting seen before is counted as already seen and left as it was", () => {
    const first = newRun();
    saveSightings(db, first, [rang]);
    const second = newRun();

    const result = saveSightings(db, second, [{ ...rang, name: "Rang (renamed)" }, bare]);

    expect(result).toMatchObject({ inserted: 1, alreadySeen: 1, insertedSightings: [bare], ids: [1, 2] });
    const rows = db.select().from(sightings).all();
    expect(rows.map((row) => [row.externalId, row.runId, row.name])).toEqual([
      ["node/1", first, "Rang"],
      ["way/2", second, null],
    ]);
  });

  test("the same element in another place or from another source is a new sighting", () => {
    const runId = newRun();
    saveSightings(db, runId, [rang]);

    expect(saveSightings(db, runId, [{ ...rang, placeKey: "india" }, { ...rang, source: "places" }]).inserted).toBe(2);
  });

  test("nothing to save is fine", () => {
    expect(saveSightings(db, newRun(), [])).toEqual({ inserted: 0, alreadySeen: 0, insertedSightings: [], ids: [] });
  });
});

describe("saveSightings for Places (main spec 7.1)", () => {
  // What a provider could hand over: the Maps name is there for this run's chain check only.
  const maps: Sighting = {
    source: "places",
    externalId: "ChIJ-sosa",
    placeKey: "goa",
    query: "concept store in Assagao, Goa",
    url: "https://www.google.com/maps/search/?api=1&query=ChIJ-sosa&query_place_id=ChIJ-sosa",
    name: "Sosa's",
    address: "Maps address, Assagao",
    phone: "+91 98220 00000",
    website: "https://sosa.example",
    instagram: "sosas",
    lat: 15.5967,
    lng: 73.7617,
    raw: { displayName: { text: "Sosa's" }, rating: 4.6 },
  };

  test("stores only the place id, Maps URL, query and coordinates with a 30-day expiry", () => {
    const runId = newRun();
    saveSightings(db, runId, [maps], { now: new Date("2026-11-27T10:00:00.000Z"), coordinateTtlDays: 30 });

    expect(db.select().from(sightings).all()).toEqual([
      {
        id: 1,
        businessId: null,
        source: "places",
        externalId: "ChIJ-sosa",
        placeKey: "goa",
        runId,
        sourceUrl: maps.url,
        query: maps.query,
        name: null,
        address: null,
        lat: 15.5967,
        lng: 73.7617,
        phone: null,
        website: null,
        instagram: null,
        coordsExpireAt: "2026-12-27T10:00:00.000Z",
        rawJson: {},
      },
    ]);
    const stored = JSON.stringify(db.$client.prepare("select * from sightings").all());
    for (const forbidden of ["Sosa", "Maps address", "98220", "rating", "4.6"]) expect(stored).not.toContain(forbidden);
  });

  test("seen again: only the coordinates and their expiry are refreshed", () => {
    const first = newRun();
    saveSightings(db, first, [maps], { now: new Date("2026-11-01T00:00:00.000Z") });
    const result = saveSightings(db, newRun(), [{ ...maps, lat: 15.6, lng: 73.76 }], { now: new Date("2026-11-27T00:00:00.000Z") });

    expect(result).toMatchObject({ inserted: 0, alreadySeen: 1, ids: [1] });
    expect(db.select().from(sightings).get()).toMatchObject({
      runId: first,
      lat: 15.6,
      lng: 73.76,
      coordsExpireAt: "2026-12-27T00:00:00.000Z",
      name: null,
    });
  });

  test("an OSM sighting never gets an expiry", () => {
    saveSightings(db, newRun(), [rang]);
    expect(db.select().from(sightings).get()?.coordsExpireAt).toBeNull();
  });
});
