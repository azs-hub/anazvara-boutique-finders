import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, startRun, type Db } from "@anazvara/database";
import { saveSightings } from "../../src/discover/saveSightings.js";
import {
  countWithContact,
  outreachCsv,
  outreachRowsForExport,
  type OutreachRow,
} from "../../src/export/outreachCsv.js";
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

const sighting = (id: string, extra: Partial<Sighting> = {}): Sighting => ({
  source: "osm",
  externalId: id,
  placeKey: "goa",
  name: "x",
  raw: {},
  ...extra,
});

/** Adds a business and one sighting per source, all linked to it. */
function addShop(
  name: string,
  fields: Partial<typeof businesses.$inferInsert> = {},
  sources: Array<Sighting["source"]> = ["osm"],
  placeKey = "goa",
): number {
  const id = db
    .insert(businesses)
    .values({ name, firstSeenRun: runId, updatedAt: "2026-12-08", ...fields })
    .returning({ id: businesses.id })
    .get().id;
  const { ids } = saveSightings(
    db,
    runId,
    sources.map((source, index) => sighting(`${name}-${index}`, { source, placeKey })),
  );
  for (const sightingId of ids) {
    db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(id, sightingId);
  }
  return id;
}

describe("outreachRowsForExport", () => {
  test("exports the fields of a business, with the place name as city fallback", () => {
    addShop("Ayesha", {
      phone: "+91 98220 12345",
      website: "https://ayesha.example",
      address: "Assagao",
      mapsUrl: "https://www.google.com/maps/place/?q=place_id:ChIJ-1",
    });

    expect(outreachRowsForExport(db, "goa", "Goa")).toEqual([
      {
        name: "Ayesha",
        city: "Goa",
        instagram: "",
        email: "",
        phone: "+91 98220 12345",
        website: "https://ayesha.example",
        source: "osm",
        address: "Assagao",
        mapsUrl: "https://www.google.com/maps/place/?q=place_id:ChIJ-1",
      },
    ]);
  });

  test("uses the city, then the locality, before the place name", () => {
    addShop("A", { city: "Panaji", locality: "Fontainhas" });
    addShop("B", { locality: "Assagao" });
    addShop("C");
    const cities = Object.fromEntries(outreachRowsForExport(db, "goa", "Goa").map((r) => [r.name, r.city]));
    expect(cities).toEqual({ A: "Panaji", B: "Assagao", C: "Goa" });
  });

  test("lists each business once, with all the providers that saw it", () => {
    addShop("Zuri", {}, ["places", "osm", "osm"]);
    const rows = outreachRowsForExport(db, "goa", "Goa");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.source).toBe("osm+places");
  });

  test("leaves out do-not-contact businesses and other places", () => {
    addShop("Keep");
    addShop("Blocked", { doNotContact: true });
    addShop("Elsewhere", {}, ["osm"], "mumbai");
    expect(outreachRowsForExport(db, "goa", "Goa").map((r) => r.name)).toEqual(["Keep"]);
  });

  test("puts shops with a way to reach them first, then sorts by name", () => {
    addShop("Alpha");
    addShop("Zed", { email: "zed@example.com" });
    addShop("Beta", { instagram: "beta_shop" });
    expect(outreachRowsForExport(db, "goa", "Goa").map((r) => r.name)).toEqual(["Beta", "Zed", "Alpha"]);
  });
});

describe("outreachCsv", () => {
  const row = (extra: Partial<OutreachRow> = {}): OutreachRow => ({
    name: "Shop",
    city: "Goa",
    instagram: "",
    email: "",
    phone: "",
    website: "",
    source: "osm",
    address: "",
    mapsUrl: "",
    ...extra,
  });

  test("starts with the byte order mark and the header, and ends each line with CRLF", () => {
    const text = outreachCsv([row()]);
    expect(text.startsWith("﻿Name,City,Instagram,Email,Phone,Website,Source,Address,Google Maps,Follow-up\r\n")).toBe(true);
    expect(text.endsWith("Shop,Goa,,,,,osm,,,\r\n")).toBe(true);
  });

  test("quotes cells with a comma, a quote or a line break", () => {
    const text = outreachCsv([row({ name: 'Maison "Mor", Moide', address: "Line 1\nLine 2" })]);
    expect(text).toContain('"Maison ""Mor"", Moide"');
    expect(text).toContain('"Line 1\nLine 2"');
  });

  test("keeps accents and non-Latin letters", () => {
    expect(outreachCsv([row({ name: "Café Léa – लेआ" })])).toContain("Café Léa – लेआ");
  });

  test("neutralizes formulas but keeps phone numbers", () => {
    const text = outreachCsv([
      row({ name: '=HYPERLINK("http://evil.example")', website: "@evil", phone: "+91 98220 12345" }),
    ]);
    expect(text).toContain(`"'=HYPERLINK(""http://evil.example"")"`);
    expect(text).toContain("'@evil");
    expect(text).toContain(",+91 98220 12345,");
  });
});

describe("countWithContact", () => {
  test("counts the rows with an Instagram, email, phone or website", () => {
    const base: OutreachRow = {
      name: "n", city: "c", instagram: "", email: "", phone: "", website: "", source: "osm", address: "", mapsUrl: "",
    };
    expect(countWithContact([base, { ...base, phone: "1" }, { ...base, address: "only an address" }])).toBe(1);
  });
});
