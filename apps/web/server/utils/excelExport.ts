import { businesses, OUTREACH_CHANNELS, OUTREACH_DIRECTIONS, OUTREACH_OUTCOMES, outreachLog, runs, sightings, type Db } from "@anazvara/database";
import { asc, eq, isNull, ne, or } from "drizzle-orm";
import ExcelJS from "exceljs";
import { addDictionarySheet } from "./excelDictionary.js";
import { NOT_REVIEWED, STATUS_LABELS, tierLabel } from "../../utils/labels.js";

export const SHEET_NAME = "CRM";
export const HEADER_ROW = 4;

/** Columns in file order. `key` is what an import will read, so headers must stay stable. */
export const COLUMNS = [
  { key: "id", header: "ID", width: 8 },
  { key: "country", header: "Country", width: 14 },
  { key: "city", header: "City", width: 16 },
  { key: "name", header: "Company", width: 32 },
  { key: "status", header: "Status", width: 17 },
  { key: "tier", header: "Tier", width: 10 },
  { key: "score", header: "Score", width: 8 },
  { key: "instagram", header: "Instagram", width: 24 },
  { key: "email", header: "Email", width: 32 },
  { key: "phone", header: "Phone", width: 18 },
  { key: "website", header: "Website", width: 30 },
  { key: "mapsUrl", header: "Google Maps", width: 30 },
  { key: "address", header: "Address", width: 40 },
  { key: "sector", header: "Sector", width: 20 },
  { key: "source", header: "Source", width: 14 },
  { key: "notes", header: "Notes", width: 50 },
  { key: "lastContact", header: "Last contact", width: 14 },
  { key: "lastChannel", header: "Last channel", width: 14 },
  { key: "lastDirection", header: "Last direction", width: 15 },
  { key: "lastOutcome", header: "Last outcome", width: 15 },
  { key: "lastNote", header: "Last contact note", width: 45 },
] as const;

export type ColumnKey = (typeof COLUMNS)[number]["key"];
/** null = empty cell. Days are written YYYY-MM-DD. */
export type ExportRow = Record<ColumnKey, string | number | null> & { id: number };

const DATE_KEYS = new Set<ColumnKey>(["lastContact"]);
const LINK_KEYS = new Set<ColumnKey>(["website", "mapsUrl"]);

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);
const capitalize = (text: string | null): string | null => (text ? text.charAt(0).toUpperCase() + text.slice(1) : null);

/** Every shop the front shows (excluded ones are left out), ordered by ID. Reads the database only. */
export function exportRows(db: Db): ExportRow[] {
  const shops = db
    .select({ business: businesses, runCity: runs.city })
    .from(businesses)
    .leftJoin(runs, eq(runs.id, businesses.firstSeenRun))
    .where(or(isNull(businesses.systemDecision), ne(businesses.systemDecision, "excluded")))
    .orderBy(asc(businesses.id))
    .all();

  const contacts = new Map<number, typeof outreachLog.$inferSelect>();
  for (const row of db.select().from(outreachLog).orderBy(asc(outreachLog.contactedAt), asc(outreachLog.id)).all()) {
    // Rows come oldest first, so the last one wins.
    contacts.set(row.businessId, row);
  }

  const sources = new Map<number, Set<string>>();
  for (const row of db.select({ id: sightings.businessId, source: sightings.source }).from(sightings).all()) {
    if (row.id === null) continue;
    sources.set(row.id, (sources.get(row.id) ?? new Set()).add(row.source));
  }

  return shops.map(({ business: shop, runCity }) => {
    const contact = contacts.get(shop.id);
    return {
      id: shop.id,
      name: shop.name,
      status: shop.crmStatus ? (STATUS_LABELS[shop.crmStatus] ?? shop.crmStatus) : NOT_REVIEWED,
      tier: tierLabel(shop.fit, shop.systemDecision) || null,
      score: shop.score === null ? null : Math.round(shop.score),
      lastContact: day(contact?.contactedAt) ?? day(shop.lastContacted),
      lastChannel: contact?.channel ?? null,
      lastDirection: contact?.direction ?? null,
      lastOutcome: contact?.outcome ?? null,
      lastNote: contact?.note ?? null,
      notes: shop.notes,
      country: shop.country,
      // businesses.city is mostly empty: fall back to the city of the run that found the shop.
      city: shop.city || capitalize(runCity),
      address: shop.address,
      sector: shop.storeType,
      email: shop.email,
      phone: shop.phone,
      instagram: shop.instagram,
      website: shop.website,
      mapsUrl: shop.mapsUrl,
      source: [...(sources.get(shop.id) ?? [])].sort().join(", ") || null,
    };
  });
}

const GREEN = "FF2D5A3D";
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

/** The .xlsx file: title, subtitle, header on row 4, one shop per row from row 5. */
export async function exportWorkbook(rows: readonly ExportRow[], today: string): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(SHEET_NAME, { views: [{ state: "frozen", xSplit: 4, ySplit: HEADER_ROW }] });

  sheet.getCell("A1").value = "Anazvara — Stockist CRM";
  sheet.getCell("A1").font = { name: "Arial", size: 15, bold: true, color: { argb: GREEN } };
  sheet.getCell("A2").value = `${rows.length} shops · exported on ${today} · keep the ID column: it links each row to the database`;
  sheet.getCell("A2").font = { name: "Arial", size: 9, color: { argb: "FF888888" } };
  sheet.getRow(1).height = 30;

  const header = sheet.getRow(HEADER_ROW);
  header.height = 30;
  COLUMNS.forEach((column, index) => {
    sheet.getColumn(index + 1).width = column.width;
    const cell = header.getCell(index + 1);
    cell.value = column.header;
    cell.font = { name: "Arial", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = solid(GREEN);
    cell.alignment = { horizontal: "center", vertical: "middle" };
  });

  const letter = (key: ColumnKey) => sheet.getColumn(COLUMNS.findIndex((column) => column.key === key) + 1).letter;
  const dropdowns: [ColumnKey, readonly string[]][] = [
    ["status", [NOT_REVIEWED, ...Object.values(STATUS_LABELS)]],
    ["lastChannel", OUTREACH_CHANNELS],
    ["lastDirection", OUTREACH_DIRECTIONS],
    ["lastOutcome", OUTREACH_OUTCOMES],
  ];

  rows.forEach((row, index) => {
    const number = HEADER_ROW + 1 + index;
    COLUMNS.forEach(({ key }, columnIndex) => {
      const cell = sheet.getRow(number).getCell(columnIndex + 1);
      const value = row[key];
      cell.font = { name: "Arial", size: 9 };
      cell.alignment = { vertical: "middle" };
      cell.border = { bottom: { style: "thin", color: { argb: "FFE0E0E0" } } };
      if (index % 2 === 0) cell.fill = solid("FFF8F9FA");
      if (DATE_KEYS.has(key)) cell.numFmt = "dd/mm/yyyy";
      // Text format keeps "+91 …" as typed when someone edits a phone.
      if (key === "phone") cell.numFmt = "@";

      if (value === null || value === "") {
        return;
      } else if (DATE_KEYS.has(key)) {
        cell.value = new Date(`${value}T00:00:00Z`);
      } else if (LINK_KEYS.has(key) && /^https?:\/\//i.test(String(value))) {
        cell.value = { text: String(value), hyperlink: String(value) };
        cell.font = { name: "Arial", size: 9, color: { argb: "FF1155CC" }, underline: true };
      } else {
        cell.value = value;
      }
    });
    for (const [key, values] of dropdowns) {
      sheet.getCell(`${letter(key)}${number}`).dataValidation = {
        type: "list",
        allowBlank: true,
        formulae: [`"${values.join(",")}"`],
        showErrorMessage: true,
      };
    }
  });

  sheet.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW + rows.length, column: COLUMNS.length } };
  addDictionarySheet(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
