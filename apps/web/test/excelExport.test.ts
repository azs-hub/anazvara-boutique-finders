import { businesses, openDb, startRun } from "@anazvara/database";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, test } from "vitest";
import { COLUMNS, exportRows, exportWorkbook, SHEET_NAME } from "../server/utils/excelExport.js";
import { DICTIONARY_SHEET_NAME, STATUS_MEANINGS } from "../server/utils/excelDictionary.js";
import { NOT_REVIEWED, STATUS_LABELS } from "../utils/labels.js";
import { addOutreach } from "../server/utils/outreach.js";

let db: ReturnType<typeof openDb>;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

const add = (values: Partial<typeof businesses.$inferInsert> = {}) =>
  db
    .insert(businesses)
    .values({ name: "Test Shop", firstSeenRun: runId, updatedAt: "2026-12-16T00:00:00Z", ...values })
    .returning({ id: businesses.id })
    .get().id;

describe("exportRows", () => {
  test("leaves out excluded shops and uses English labels", () => {
    const id = add({ crmStatus: "offer_sent", fit: "medium", score: 61.6, systemDecision: "lead" });
    add({ name: "Chain", systemDecision: "excluded" });
    expect(exportRows(db)).toEqual([
      expect.objectContaining({ id, status: "Offer sent", tier: "B", score: 62, city: "Goa", lastContact: null }),
    ]);
  });

  test("takes every field of the newest contact", () => {
    const id = add();
    for (const [contactedAt, channel] of [["2026-12-10", "email"], ["2026-12-14", "instagram"]] as const) {
      addOutreach(db, id, { contactedAt, channel, direction: "outbound", outcome: null, note: null });
    }
    expect(exportRows(db)[0]).toMatchObject({ lastContact: "2026-12-14", lastChannel: "instagram", lastDirection: "outbound", lastOutcome: null });
  });
});

describe("exportWorkbook", () => {
  test("writes the header on row 4 and one shop per row", async () => {
    const id = add({ phone: "+91 00000 00000", mapsUrl: "https://maps.google.com/?q=place_id:x" });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await exportWorkbook(exportRows(db), "2026-12-16")) as never);
    const sheet = workbook.getWorksheet(SHEET_NAME)!;
    expect((sheet.getRow(4).values as unknown[]).slice(1)).toEqual(COLUMNS.map((column) => column.header));
    const cell = (header: string) => sheet.getRow(5).getCell(COLUMNS.findIndex((c) => c.header === header) + 1).value;
    expect(cell("ID")).toBe(id);
    expect(cell("Phone")).toBe("+91 00000 00000");
    expect(cell("Google Maps")).toMatchObject({ hyperlink: "https://maps.google.com/?q=place_id:x" });
  });

  test("adds a dictionary that explains every status", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await exportWorkbook([], "2026-12-16")) as never);
    expect(workbook.getWorksheet(DICTIONARY_SHEET_NAME)).toBeDefined();
    expect(Object.keys(STATUS_MEANINGS)).toEqual([NOT_REVIEWED, ...Object.values(STATUS_LABELS)]);
  });
});
