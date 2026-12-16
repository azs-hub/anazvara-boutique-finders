import { OUTREACH_CHANNELS, OUTREACH_DIRECTIONS, OUTREACH_OUTCOMES } from "@anazvara/database";
import type ExcelJS from "exceljs";
import { NOT_REVIEWED, STATUS_LABELS } from "../../utils/labels.js";

export const DICTIONARY_SHEET_NAME = "Dictionary";

// One meaning per status. A test fails if a status is added without its meaning.
export const STATUS_MEANINGS: Record<string, string> = {
  [NOT_REVIEWED]: "Nobody has looked at this shop yet.",
  Validated: "Checked and worth contacting. Not contacted yet.",
  Contacted: "First message sent.",
  "Followed up": "We wrote again after the first message.",
  Qualified: "They answered and are a real potential stockist.",
  "In discussion": "Conversation in progress (collection, prices, terms).",
  "Offer sent": "We sent our offer. Waiting for their decision.",
  "To recontact": "Not now. Contact them again later.",
  Lost: "We were in touch, and it will not happen.",
  Rejected: "Not a fit for Anazvara, decided by us.",
};

const OTHER_VALUES: [string, string, string][] = [
  ["Tier", "A", "Best match, based on what the shop's website says."],
  ["Tier", "B", "Medium match."],
  ["Tier", "C", "Weak match."],
  ["Tier", "To check", "Not enough information to score it. Check by hand."],
  ["Tier", "(empty)", "Not scored."],
  ["Score", "0 to 100", "The higher, the better the match."],
  ...OUTREACH_CHANNELS.map((value): [string, string, string] => ["Last channel", value, "How the last contact was made."]),
  ...OUTREACH_DIRECTIONS.map((value): [string, string, string] => ["Last direction", value, value === "outbound" ? "We contacted them." : "They contacted us."]),
  ...OUTREACH_OUTCOMES.map((value): [string, string, string] => ["Last outcome", value, "How it ended. Empty: no answer yet."]),
];

/** What the partner may change. The import is not built yet: this is the rule it will follow. */
const RULES: [string, string][] = [
  ["You can edit", "Company, Status, Instagram, Email, Phone, Website, Address, Notes, and the five 'Last …' contact columns."],
  ["Do not edit", "ID, Country, City, Tier, Score, Google Maps, Sector, Source. Changes there are ignored."],
  ["ID", "It links a row to the database. Never change or copy it, and do not add new rows."],
  ["New contact", "Fill in 'Last contact', 'Last channel' and 'Last direction'; outcome and note are optional. A date older than or equal to the one in the database adds nothing."],
  ["Empty cell", "Clearing a cell does not delete anything in the database."],
  ["Dates", "Write them as dd/mm/yyyy."],
];

const GREEN = "FF2D5A3D";

export function addDictionarySheet(workbook: ExcelJS.Workbook): void {
  const sheet = workbook.addWorksheet(DICTIONARY_SHEET_NAME, { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  [16, 20, 100].forEach((width, index) => (sheet.getColumn(index + 1).width = width));

  const line = (values: string[], style: "title" | "header" | "text") => {
    const row = sheet.addRow(values);
    row.eachCell((cell) => {
      cell.font = {
        name: "Arial",
        size: style === "title" ? 13 : 10,
        bold: style !== "text",
        color: { argb: style === "header" ? "FFFFFFFF" : style === "title" ? GREEN : "FF1A1A1A" },
      };
      cell.alignment = { vertical: "top", wrapText: style !== "title" };
      if (style === "header") cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
    });
  };
  const section = (title: string, header: string[]) => {
    if (sheet.rowCount > 0) sheet.addRow([]);
    line([title], "title");
    line(header, "header");
  };

  section("How to work with this file", ["Topic", "Rule", ""]);
  for (const [topic, rule] of RULES) {
    line([topic, rule], "text");
    sheet.mergeCells(sheet.rowCount, 2, sheet.rowCount, 3);
    // Excel does not grow merged cells by itself.
    sheet.getRow(sheet.rowCount).height = rule.length > 110 ? 28 : 15;
  }

  section("Statuses", ["Column", "Value", "Meaning"]);
  for (const status of [NOT_REVIEWED, ...Object.values(STATUS_LABELS)]) {
    line(["Status", status, STATUS_MEANINGS[status] ?? ""], "text");
  }

  section("Other predefined values", ["Column", "Value", "Meaning"]);
  for (const values of OTHER_VALUES) line(values, "text");
}
