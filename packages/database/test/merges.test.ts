import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, type Db } from "../src/client.js";
import { addEvidence } from "../src/evidence.js";
import { hasCrmData, listMerges, mergeBusinesses } from "../src/merges.js";
import { getOverrides, setOverride } from "../src/overrides.js";
import { businesses, businessMerges, evidence, outreachLog, pages, qualifications, sightings } from "../src/schema.js";
import { insertBusiness, insertSighting, NOW } from "./helpers.js";

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
});

afterEach(() => {
  db.$client.close();
});

const addPage = (businessId: number, url: string) =>
  db.insert(pages).values({ businessId, url, fetchedAt: NOW }).returning().get();

describe("mergeBusinesses", () => {
  test("moves everything to the survivor, records the merge, then deletes the merged row", () => {
    const survivor = insertBusiness(db, { name: "Rang", phone: null, website: null });
    const merged = insertBusiness(db, {
      name: "Rang Boutique",
      phone: "+91 98220 12345",
      website: "https://rang.example",
      websiteDomain: "rang.example",
      mapsPlaceId: "ChIJrang",
    });
    const sighting = insertSighting(db, { businessId: merged.id });
    const page = addPage(merged.id, "https://rang.example/about");
    db.insert(qualifications).values({ businessId: merged.id, model: "m", json: {}, createdAt: NOW }).run();
    addEvidence(db, { businessId: merged.id, field: "physical_store", value: "yes", source: "osm", pageId: page.id });
    setOverride(db, merged.id, "instagram", "rang.goa");

    const record = mergeBusinesses(db, {
      survivorId: survivor.id,
      mergedId: merged.id,
      confidence: "high",
      reason: "same phone 822012345",
      now: new Date(NOW),
    });

    expect(db.select().from(businesses).where(eq(businesses.id, merged.id)).get()).toBeUndefined();
    expect(db.select().from(sightings).where(eq(sightings.id, sighting.id)).get()?.businessId).toBe(survivor.id);
    expect(db.select().from(pages).get()?.businessId).toBe(survivor.id);
    expect(db.select().from(qualifications).get()?.businessId).toBe(survivor.id);
    expect(db.select().from(evidence).get()?.businessId).toBe(survivor.id);
    expect(getOverrides(db, survivor.id)).toEqual({ instagram: "rang.goa" });

    // Empty fields are filled, the name is the survivor's; the unique place id moved.
    expect(db.select().from(businesses).where(eq(businesses.id, survivor.id)).get()).toMatchObject({
      name: "Rang",
      phone: "+91 98220 12345",
      website: "https://rang.example",
      websiteDomain: "rang.example",
      mapsPlaceId: "ChIJrang",
    });

    expect(record).toMatchObject({ survivorId: survivor.id, mergedId: merged.id, confidence: "high", mergedAt: NOW });
    expect(record.snapshot).toMatchObject({
      business: { id: merged.id, name: "Rang Boutique" },
      moved: { sightings: 1, pages: 1, qualifications: 1, evidence: 1, overrides: 1 },
      overridesNotMoved: [],
      pagesNotMoved: [],
    });
    expect(listMerges(db, survivor.id)).toEqual([record]);
    expect(listMerges(db, merged.id)).toEqual([record]);
  });

  test("the survivor's overrides and pages win; the merged ones are kept in the snapshot", () => {
    const survivor = insertBusiness(db, { name: "Rang" });
    const merged = insertBusiness(db, { name: "Rang 2", phone: "123456789" });
    setOverride(db, survivor.id, "phone", "999999999");
    setOverride(db, merged.id, "phone", "111111111");
    const kept = addPage(survivor.id, "https://rang.example/");
    const duplicate = addPage(merged.id, "https://rang.example/");
    const fact = addEvidence(db, { businessId: merged.id, field: "x", value: "y", source: "website", pageId: duplicate.id });

    const record = mergeBusinesses(db, { survivorId: survivor.id, mergedId: merged.id, confidence: "medium", reason: "r" });

    expect(getOverrides(db, survivor.id)).toEqual({ phone: "999999999" });
    expect(db.select().from(pages).all().map((page) => page.id)).toEqual([kept.id]);
    expect(db.select().from(evidence).where(eq(evidence.id, fact.id)).get()?.pageId).toBe(kept.id);
    // phone was locked on the survivor, so it is not filled from the merged business.
    expect(db.select().from(businesses).where(eq(businesses.id, survivor.id)).get()?.phone).toBeNull();
    expect(record.snapshot).toMatchObject({
      overridesNotMoved: [{ field: "phone", value: "111111111" }],
      pagesNotMoved: [{ id: duplicate.id, url: "https://rang.example/" }],
    });
  });

  test("refuses a merged business with CRM data and leaves everything as it was", () => {
    const survivor = insertBusiness(db);
    const merged = insertBusiness(db, { crmStatus: "contacted" });
    expect(hasCrmData(merged)).toBe(true);
    expect(() => mergeBusinesses(db, { survivorId: survivor.id, mergedId: merged.id, confidence: "high", reason: "r" })).toThrow(
      /CRM data/,
    );
    expect(db.select().from(businesses).all()).toHaveLength(2);
    expect(db.select().from(businessMerges).all()).toHaveLength(0);
  });

  test("refuses a merged business that has notes", () => {
    const survivor = insertBusiness(db);
    const merged = insertBusiness(db, { notes: "Owner is called Priya" });
    expect(hasCrmData(merged)).toBe(true);
    expect(() => mergeBusinesses(db, { survivorId: survivor.id, mergedId: merged.id, confidence: "high", reason: "r" })).toThrow(
      /CRM data/,
    );
  });

  test("refuses a merged business that has an outreach_log row, even without other CRM data", () => {
    const survivor = insertBusiness(db);
    const merged = insertBusiness(db);
    db.insert(outreachLog)
      .values({ businessId: merged.id, contactedAt: NOW, channel: "email", direction: "outbound", createdAt: NOW })
      .run();
    expect(hasCrmData(merged)).toBe(false);
    expect(() => mergeBusinesses(db, { survivorId: survivor.id, mergedId: merged.id, confidence: "high", reason: "r" })).toThrow(
      /CRM data/,
    );
    expect(db.select().from(businesses).all()).toHaveLength(2);
  });

  test("refuses to merge a business into itself or a missing one", () => {
    const business = insertBusiness(db);
    expect(() => mergeBusinesses(db, { survivorId: business.id, mergedId: business.id, confidence: "high", reason: "r" })).toThrow(
      /itself/,
    );
    expect(() => mergeBusinesses(db, { survivorId: business.id, mergedId: 999, confidence: "high", reason: "r" })).toThrow(
      /not found/,
    );
  });

  test("keeps the earliest first-seen run", () => {
    const merged = insertBusiness(db);
    const survivor = insertBusiness(db);
    mergeBusinesses(db, { survivorId: survivor.id, mergedId: merged.id, confidence: "high", reason: "r" });
    expect(db.select().from(businesses).get()?.firstSeenRun).toBe(merged.firstSeenRun);
  });
});
