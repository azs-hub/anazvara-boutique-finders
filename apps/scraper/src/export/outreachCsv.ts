import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { businesses, sightings, type Db } from "@anazvara/database";

/** One shop in the outreach CSV. Empty string means "not known yet". */
export interface OutreachRow {
  name: string;
  /** City, else locality, else the name of the place that was exported (e.g. "Goa"). */
  city: string;
  instagram: string;
  email: string;
  phone: string;
  website: string;
  /** Providers that saw the shop, e.g. "osm" or "osm+places". */
  source: string;
  address: string;
  /** Maps link built from the place id (the only Maps data we may store, main spec 7.1). */
  mapsUrl: string;
}

/** Column headers, in file order. The last one is empty on purpose: it is for the user's own notes. */
export const OUTREACH_HEADERS = [
  "Name",
  "City",
  "Instagram",
  "Email",
  "Phone",
  "Website",
  "Source",
  "Address",
  "Google Maps",
  "Follow-up",
] as const;

const hasContact = (row: OutreachRow): boolean =>
  [row.instagram, row.email, row.phone, row.website].some((value) => value !== "");

/**
 * Businesses (chains already dropped, duplicates merged) with at least one sighting in this place,
 * without the do-not-contact ones. Shops with a way to reach them come first, then by name.
 * Places-only shops have no business yet (no name), so they cannot appear here.
 */
export function outreachRowsForExport(db: Db, placeKey: string, placeName: string): OutreachRow[] {
  const found = db
    .select({
      id: businesses.id,
      name: businesses.name,
      city: businesses.city,
      locality: businesses.locality,
      instagram: businesses.instagram,
      email: businesses.email,
      phone: businesses.phone,
      website: businesses.website,
      address: businesses.address,
      mapsUrl: businesses.mapsUrl,
      source: sightings.source,
    })
    .from(businesses)
    .innerJoin(sightings, eq(sightings.businessId, businesses.id))
    .where(and(eq(sightings.placeKey, placeKey), eq(businesses.doNotContact, false)))
    .orderBy(asc(businesses.id))
    .all();

  const byBusiness = new Map<number, { row: OutreachRow; sources: Set<string> }>();
  for (const item of found) {
    const known = byBusiness.get(item.id);
    if (known) {
      known.sources.add(item.source);
      continue;
    }
    byBusiness.set(item.id, {
      sources: new Set([item.source]),
      row: {
        name: item.name,
        city: item.city || item.locality || placeName,
        instagram: item.instagram ?? "",
        email: item.email ?? "",
        phone: item.phone ?? "",
        website: item.website ?? "",
        source: "",
        address: item.address ?? "",
        mapsUrl: item.mapsUrl ?? "",
      },
    });
  }

  const rows = [...byBusiness.values()].map(({ row, sources }) => ({ ...row, source: [...sources].sort().join("+") }));
  return rows.sort(
    (a, b) => Number(hasContact(b)) - Number(hasContact(a)) || a.name.localeCompare(b.name),
  );
}

/** Looks like a phone number: digits, spaces, dots, dashes, brackets, optional leading plus. */
const PHONE_LIKE = /^\+?[\d\s().-]+$/;

/**
 * Shop names and websites come from outside, so a cell that starts with = + - @ (or a tab or
 * carriage return) could run as a formula when the file is opened in a spreadsheet. Such a cell
 * gets a leading apostrophe. Plain phone numbers like "+91 98220 12345" stay as they are.
 */
function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) && !PHONE_LIKE.test(value) ? `'${value}` : value;
}

export function csvCell(value: string): string {
  const safe = safeCell(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** UTF-8 byte order mark: tells Excel and Numbers the file is UTF-8, so accents display correctly. */
export const UTF8_BOM = "﻿";

/** CSV text (RFC 4180: comma separated, CRLF line ends) with the byte order mark first. */
export function outreachCsv(rows: readonly OutreachRow[]): string {
  const lines = [
    OUTREACH_HEADERS.join(","),
    ...rows.map((row) =>
      [
        row.name,
        row.city,
        row.instagram,
        row.email,
        row.phone,
        row.website,
        row.source,
        row.address,
        row.mapsUrl,
        "",
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

export function writeCsvFile(path: string, rows: readonly OutreachRow[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, outreachCsv(rows));
}

export const countWithContact = (rows: readonly OutreachRow[]): number => rows.filter(hasContact).length;
