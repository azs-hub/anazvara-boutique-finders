import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, startRun, type Db } from "@anazvara/database";
import { saveSightings } from "../../src/discover/saveSightings.js";
import { osmShopsForExport } from "../../src/export/osmJson.js";
import type { Sighting } from "../../src/providers/types.js";

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

const osm = (id: string, name: string, extra: Partial<Sighting> = {}): Sighting => ({
  source: "osm",
  externalId: id,
  placeKey: "goa",
  name,
  lat: 15.5,
  lng: 73.8,
  raw: { name, shop: "clothes" },
  ...extra,
});

function addBusiness(name: string): number {
  return db
    .insert(businesses)
    .values({ name, firstSeenRun: runId, updatedAt: "2026-12-07" })
    .returning({ id: businesses.id })
    .get().id;
}

function link(businessId: number, sightingId: number): void {
  db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(businessId, sightingId);
}

describe("osmShopsForExport", () => {
  test("exports linked OSM businesses with their OSM fields, sorted by name", () => {
    const { ids } = saveSightings(db, runId, [
      osm("node/2", "Zuri", { address: "Assagao", website: "https://zuri.example", raw: { shop: "boutique" } }),
      osm("node/1", "Ayesha"),
    ]);
    link(addBusiness("Zuri"), ids[0]!);
    link(addBusiness("Ayesha"), ids[1]!);

    expect(osmShopsForExport(db, "goa")).toEqual([
      { id: "node/1", name: "Ayesha", lat: 15.5, lng: 73.8, address: null, type: "clothes", website: null, source: "osm" },
      {
        id: "node/2",
        name: "Zuri",
        lat: 15.5,
        lng: 73.8,
        address: "Assagao",
        type: "boutique",
        website: "https://zuri.example",
        source: "osm",
      },
    ]);
  });

  test("leaves out unlinked sightings (dropped chains), Places sightings and other places", () => {
    const { ids } = saveSightings(db, runId, [
      osm("node/1", "Dropped chain"),
      osm("node/2", "Elsewhere", { placeKey: "mumbai" }),
      { source: "places", externalId: "ChIJ-1", placeKey: "goa", lat: 15.4, lng: 73.9 },
    ]);
    link(addBusiness("Linked via Places only"), ids[2]!);

    expect(osmShopsForExport(db, "goa")).toEqual([]);
  });

  test("a business with two OSM sightings appears once, with the first", () => {
    const { ids } = saveSightings(db, runId, [osm("node/1", "Rang"), osm("way/9", "Rang")]);
    const business = addBusiness("Rang");
    for (const id of ids) link(business, id);

    expect(osmShopsForExport(db, "goa").map((shop) => shop.id)).toEqual(["node/1"]);
  });
});
