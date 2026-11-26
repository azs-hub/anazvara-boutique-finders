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

  test("Places sightings give only the place id and Maps URL (main spec §7.1)", () => {
    add({ name: "Villa Mor", instagram: "villamor_shop", lat: 15.6061, lng: 73.7633 });
    add({
      source: "places",
      externalId: "ChIJvillamor",
      name: "Villa Mor - The Village Shop",
      address: "Maps address",
      phone: "+91 11111 11111",
      website: "https://instagram.com/villamor_shop",
      sourceUrl: "https://maps.google.com/?cid=1",
      lat: 15.6062,
      lng: 73.7634,
    });

    resolve();

    expect(allBusinesses()).toEqual([
      expect.objectContaining({
        name: "Villa Mor",
        address: null,
        phone: null,
        lat: 15.6061,
        mapsPlaceId: "ChIJvillamor",
        mapsUrl: "https://maps.google.com/?cid=1",
      }),
    ]);
  });

  test("a group of only Places sightings waits: no name may be stored", () => {
    add({ source: "places", externalId: "ChIJalone", name: "Alone", lat: 15.6, lng: 73.7 });

    const summary = resolve();

    expect(summary).toMatchObject({ considered: 1, businessesCreated: 0, waitingForName: 1 });
    expect(allBusinesses()).toEqual([]);
    expect(db.select().from(sightings).where(eq(sightings.externalId, "ChIJalone")).get()?.businessId).toBeNull();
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
      rawJson: {},
      ...values,
    }));
    expect(fieldsFromSightings(rows, places, app.resolve)).toMatchObject({ name: "First", phone: "222222222", country: "India" });
  });
});
