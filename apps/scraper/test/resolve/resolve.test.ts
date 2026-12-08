import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  businesses,
  businessMerges,
  openDb,
  setOverride,
  sightings,
  startRun,
  type Db,
} from "@anazvara/database";
import { loadConfig } from "@anazvara/shared";
import type { ChainTerm } from "../../src/resolve/chains.js";
import { filterSightings } from "../../src/resolve/filterSightings.js";
import { fieldsFromSightings, resolveSightings } from "../../src/resolve/resolve.js";

const { app, places } = loadConfig();
const NOW = new Date("2026-11-26T12:00:00.000Z");

let db: Db;
let runId: number;
let next = 1;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

function add(values: Partial<typeof sightings.$inferInsert>) {
  return db
    .insert(sightings)
    .values({ source: "osm", externalId: `node/${next++}`, placeKey: "goa", runId, rawJson: {}, ...values })
    .returning()
    .get();
}

/** filter + resolve, as find runs them. */
function resolve(run = runId) {
  const { decisions } = filterSightings(db, ["goa"], []);
  return resolveSightings(db, { runId: run, placeKeys: ["goa"], places, config: app.resolve, decisions, now: NOW });
}

const allBusinesses = () => db.select().from(businesses).orderBy(businesses.id).all();

describe("resolveSightings", () => {
  test("creates one business per shop, copies what sightings give and links them", () => {
    add({
      name: "Saree Centre",
      lat: 15.5881957,
      lng: 73.8114405,
      phone: "+91 98220 12345",
      website: "https://www.sareecentre.example/",
      address: "Market Road",
      rawJson: { "addr:city": "Mapusa" },
    });
    add({ name: "Saree Centre", lat: 15.5882564, lng: 73.8114374 });
    add({ name: "Rang", lat: 15.6, lng: 73.75, instagram: "rang.goa" });

    const summary = resolve();

    expect(summary).toMatchObject({ considered: 3, businessesCreated: 2, linkedToExisting: 0, merges: 0 });
    expect(summary.joins).toEqual({ high: 0, medium: 1 });
    expect(allBusinesses().map(({ name, city, country, phone, website, websiteDomain, instagram, address }) => ({
      name,
      city,
      country,
      phone,
      website,
      websiteDomain,
      instagram,
      address,
    }))).toEqual([
      {
        name: "Saree Centre",
        city: "Mapusa",
        country: "India",
        phone: "+91 98220 12345",
        website: "https://www.sareecentre.example/",
        websiteDomain: "sareecentre.example",
        instagram: null,
        address: "Market Road",
      },
      { name: "Rang", city: null, country: "India", phone: null, website: null, websiteDomain: null, instagram: "rang.goa", address: null },
    ]);
    expect(db.select().from(sightings).all().every((row) => row.businessId !== null)).toBe(true);
    // CRM and scoring fields are left at their defaults.
    expect(allBusinesses().every((row) => row.crmStatus === null && row.systemDecision === null && !row.doNotContact)).toBe(true);
  });

  test("a second run creates, links, merges and changes nothing", () => {
    add({ name: "Saree Centre", lat: 15.5881957, lng: 73.8114405 });
    add({ name: "Saree Centre", lat: 15.5882564, lng: 73.8114374 });
    add({ name: "Shop", lat: 15.6917, lng: 73.7044 });
    add({ name: "Shop", lat: 15.6882, lng: 73.7052 });
    const first = resolve();
    const before = { businesses: allBusinesses(), sightings: db.select().from(sightings).all() };

    const second = resolve(startRun(db, { command: "find", city: "goa" }).id);

    expect(second).toMatchObject({ considered: 0, businessesCreated: 0, linkedToExisting: 0, merges: 0, joins: { high: 0, medium: 0 } });
    expect(second.possibleMatches).toEqual(first.possibleMatches);
    expect(first.possibleMatches).toEqual([{ a: "Shop", b: "Shop", reason: "similar name, 398 m apart" }]);
    expect({ businesses: allBusinesses(), sightings: db.select().from(sightings).all() }).toEqual(before);
  });

  test("a new sighting joins an existing business and only fills its empty fields", () => {
    add({ name: "Rang", lat: 15.6, lng: 73.75, phone: "+91 98220 12345" });
    resolve();
    const [rang] = allBusinesses();
    setOverride(db, rang!.id, "instagram", "the.real.rang");

    add({ name: "Rang Boutique", phone: "098220 12345", instagram: "rang.goa", website: "https://rang.example", address: "Assagao" });
    const summary = resolve(startRun(db, { command: "find", city: "goa" }).id);

    expect(summary).toMatchObject({ considered: 1, businessesCreated: 0, linkedToExisting: 1 });
    expect(allBusinesses()).toEqual([
      expect.objectContaining({
        id: rang!.id,
        name: "Rang",
        phone: "+91 98220 12345",
        // instagram is locked by the user: not filled.
        instagram: null,
        website: "https://rang.example",
        websiteDomain: "rang.example",
        address: "Assagao",
      }),
    ]);
  });

  test("a sighting that links two businesses merges them, with a record", () => {
    add({ name: "Casa Goa", lat: 15.593, lng: 73.811, phone: "+91 98220 12345" });
    // 330 m away: a different name, so not joined on location alone.
    add({ name: "Deepa's Atelier", lat: 15.596, lng: 73.811, instagram: "deepas_atelier" });
    resolve();
    expect(allBusinesses()).toHaveLength(2);
    const [casa, deepa] = allBusinesses();

    // An Instagram-only sighting with Casa Goa's phone and Deepa's handle.
    add({ name: "deepas_atelier", phone: "9822012345", instagram: "deepas_atelier" });
    const summary = resolve(startRun(db, { command: "find", city: "goa" }).id);

    expect(summary).toMatchObject({ merges: 1, businessesCreated: 0, linkedToExisting: 1 });
    expect(allBusinesses().map((row) => row.id)).toEqual([casa!.id]);
    expect(db.select().from(sightings).all().every((row) => row.businessId === casa!.id)).toBe(true);
    expect(db.select().from(businessMerges).all()).toEqual([
      expect.objectContaining({ survivorId: casa!.id, mergedId: deepa!.id, confidence: "high" }),
    ]);
    expect(allBusinesses()[0]).toMatchObject({ name: "Casa Goa", instagram: "deepas_atelier" });
  });

  test("the same link 8 km apart is logged as branches, not merged", () => {
    add({ name: "Casa Goa", lat: 15.593, lng: 73.811, phone: "+91 98220 12345" });
    add({ name: "Deepa's Atelier", lat: 15.62, lng: 73.74, instagram: "deepas_atelier" });
    resolve();
    add({ name: "deepas_atelier", phone: "9822012345", instagram: "deepas_atelier" });

    const summary = resolve(startRun(db, { command: "find", city: "goa" }).id);

    expect(summary).toMatchObject({ merges: 0, linkedToExisting: 1 });
    expect(allBusinesses()).toHaveLength(2);
    expect(summary.possibleMatches).toEqual([
      expect.objectContaining({ reason: expect.stringMatching(/^same Instagram handle deepas_atelier, but 8\.\d km apart$/) as string }),
    ]);
  });

  test("dropped and unnamed sightings never become businesses", () => {
    add({ name: "Nike", rawJson: { brand: "Nike", "brand:wikidata": "Q483915" } });
    add({ name: null });
    add({ name: null, phone: "+91 98220 12345" });

    const summary = resolve();

    expect(summary).toMatchObject({ considered: 0, businessesCreated: 0, namePending: 1 });
    expect(allBusinesses()).toEqual([]);
    expect(db.select().from(sightings).all().every((row) => row.businessId === null)).toBe(true);
  });

});

describe("resolveSightings with Places sightings", () => {
  const MAPS_URL = (id: string) => `https://www.google.com/maps/search/?api=1&query=${id}&query_place_id=${id}`;
  // As saveSightings stores them: no name, address, phone, website or raw content.
  const addPlaces = (externalId: string, lat: number | null, lng: number | null) =>
    add({ source: "places", externalId, sourceUrl: MAPS_URL(externalId), lat, lng, coordsExpireAt: "2026-12-27T00:00:00.000Z" });

  /** filter + resolve with this run's Maps names, as find runs them. */
  function resolveWith(mapsNames: Map<number, string>, run = runId, terms: ChainTerm[] = []) {
    const { decisions, summary } = filterSightings(db, ["goa"], terms, mapsNames);
    return {
      filter: summary,
      resolved: resolveSightings(db, { runId: run, placeKeys: ["goa"], places, config: app.resolve, decisions, mapsNames, now: NOW }),
    };
  }
  const nextRun = () => startRun(db, { command: "find", city: "goa" }).id;

  test("joins an existing OSM business on its Maps name and location; only place id and Maps URL are copied", () => {
    add({ name: "Saree Centre", lat: 15.5881957, lng: 73.8114405, address: "Market Road" });
    resolve();
    const [saree] = allBusinesses();

    const maps = addPlaces("ChIJ-saree", 15.5882, 73.81143);
    const { resolved } = resolveWith(new Map([[maps.id, "Saree Centre"]]), nextRun());

    expect(resolved).toMatchObject({ considered: 1, businessesCreated: 0, linkedToExisting: 1, joins: { high: 0, medium: 1 } });
    expect(allBusinesses()).toEqual([
      expect.objectContaining({
        id: saree!.id,
        name: "Saree Centre",
        address: "Market Road",
        lat: 15.5881957,
        mapsPlaceId: "ChIJ-saree",
        mapsUrl: MAPS_URL("ChIJ-saree"),
      }),
    ]);
    expect(db.select().from(sightings).where(eq(sightings.id, maps.id)).get()).toMatchObject({ businessId: saree!.id, name: null });
  });

  test("joins a business that already has its place id (HIGH), whatever the Maps name", () => {
    add({ name: "Kaju Tree", lat: 15.6, lng: 73.75 });
    resolve();
    const [kaju] = allBusinesses();
    db.update(businesses).set({ mapsPlaceId: "ChIJ-kaju" }).where(eq(businesses.id, kaju!.id)).run();

    const maps = addPlaces("ChIJ-kaju", 15.6001, 73.7501);
    const { resolved } = resolveWith(new Map([[maps.id, "Kaju Tree Studio & Café"]]), nextRun());

    expect(resolved).toMatchObject({ linkedToExisting: 1, joins: { high: 1, medium: 0 }, businessesCreated: 0 });
    expect(db.select().from(sightings).where(eq(sightings.id, maps.id)).get()?.businessId).toBe(kaju!.id);
  });

  test("a Places-only shop creates no business and waits for a name; a second resolve changes nothing", () => {
    const maps = addPlaces("ChIJ-alone", 15.62, 73.74);
    const names = new Map([[maps.id, "Only On Maps Boutique"]]);

    const first = resolveWith(names).resolved;
    expect(first).toMatchObject({ considered: 1, businessesCreated: 0, waitingForName: 1 });
    expect(allBusinesses()).toEqual([]);
    const before = db.select().from(sightings).all();

    const second = resolveWith(names, nextRun()).resolved;
    expect(second).toMatchObject({ considered: 1, businessesCreated: 0, linkedToExisting: 0, merges: 0, waitingForName: 1 });
    expect(db.select().from(sightings).all()).toEqual(before);
  });

  test("a site read for a Places sighting names the shop: one business, the Maps name is never written", () => {
    const maps = addPlaces("ChIJ-rang", 15.62, 73.74);
    add({ source: "website", externalId: "ChIJ-rang", name: "Rang Studio", instagram: "rang.studio", phone: "+91 98220 12345" });

    const { resolved } = resolveWith(new Map([[maps.id, "Some Google Name"]]));

    expect(resolved).toMatchObject({ businessesCreated: 1, waitingForName: 0 });
    const [shop] = allBusinesses();
    expect(shop).toMatchObject({
      name: "Rang Studio",
      instagram: "rang.studio",
      phone: "+91 98220 12345",
      mapsPlaceId: "ChIJ-rang",
      mapsUrl: MAPS_URL("ChIJ-rang"),
      lat: null,
      lng: null,
    });
    expect(db.select().from(sightings).all().map((row) => row.businessId)).toEqual([shop!.id, shop!.id]);
  });

  test("a site read for a Places sighting joins the OSM business with the same phone", () => {
    add({ name: "Rang", phone: "+91 98220 12345", lat: 15.62, lng: 73.74 });
    resolve();
    // The Google name differs, so only the site (same phone, same place id) links the two.
    const maps = addPlaces("ChIJ-rang", 15.6201, 73.7401);
    add({ source: "website", externalId: "ChIJ-rang", name: "Rang Studio", phone: "098220 12345" });

    const { resolved } = resolveWith(new Map([[maps.id, "Totally Different Google Name"]]), nextRun());

    expect(resolved).toMatchObject({ businessesCreated: 0, linkedToExisting: 2 });
    expect(allBusinesses()).toHaveLength(1);
    expect(allBusinesses()[0]).toMatchObject({ name: "Rang", mapsPlaceId: "ChIJ-rang" });
  });

  test("a Places sighting this run did not fetch is deferred: not dropped, not matched", () => {
    add({ name: "Saree Centre", lat: 15.5881957, lng: 73.8114405 });
    resolve();
    addPlaces("ChIJ-saree", 15.5882, 73.81143);

    const { filter, resolved } = resolveWith(new Map(), nextRun());

    expect(filter).toMatchObject({ deferred: 1, candidates: 0, dropped: { unnamed_no_signal: 0 } });
    expect(resolved).toMatchObject({ considered: 0, linkedToExisting: 0, waitingForName: 0 });
  });

  test("a chain on Maps is dropped by its in-memory name and logged by reason and count, without the name", () => {
    const maps = addPlaces("ChIJ-zudio", 15.59, 73.81);
    const terms: ChainTerm[] = [{ term: "zudio", matchType: "word", country: "IN", active: true }];

    const { filter, resolved } = resolveWith(new Map([[maps.id, "Zudio Mapusa Market"]]), runId, terms);

    expect(filter).toMatchObject({ dropped: { term: 1 }, placesDropped: { term: 1 }, byTerm: { "zudio (word)": 1 }, candidates: 0 });
    expect(resolved).toMatchObject({ considered: 0, businessesCreated: 0 });
    expect(JSON.stringify({ filter, resolved })).not.toContain("Mapusa Market");
    expect(JSON.stringify(db.$client.prepare("select * from sightings").all())).not.toMatch(/zudio mapusa/i);
  });
});

describe("fieldsFromSightings", () => {
  test("takes each field from the oldest sighting that has it", () => {
    const rows = [
      { id: 2, name: "Second", phone: "222222222" },
      { id: 1, name: "First", phone: null },
    ].map((values) => ({
      businessId: null,
      source: "osm" as const,
      externalId: `node/${values.id}`,
      placeKey: "goa",
      runId: 1,
      sourceUrl: null,
      query: null,
      address: null,
      lat: null,
      lng: null,
      website: null,
      instagram: null,
      coordsExpireAt: null,
      rawJson: {},
      ...values,
    }));
    expect(fieldsFromSightings(rows, places, app.resolve)).toMatchObject({ name: "First", phone: "222222222", country: "India" });
  });
});
