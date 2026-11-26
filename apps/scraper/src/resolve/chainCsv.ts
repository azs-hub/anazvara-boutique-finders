import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CHAIN_COUNTRIES, MATCH_TYPES, type NewChainExclusion } from "@anazvara/database";
import { CONFIG_DIR, ConfigError } from "@anazvara/shared";

export const CHAIN_CSV = "chain-exclusions.csv";

/** One validated CSV row: every column set, so `active` is always a boolean. */
export type ChainCsvRow = Required<NewChainExclusion>;

/** Parses CSV text (RFC 4180: quoted fields, "" inside quotes, CRLF or LF). Blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  const endRow = () => {
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") endRow();
    else if (char !== "\r") field += char;
  }
  if (quoted) throw new Error("unterminated quoted field");
  if (field !== "" || row.length > 0) endRow();
  return rows;
}

const HEADER = ["Term", "Match type", "Country", "Category", "Parent company", "Active", "Notes"] as const;

const optional = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value));

const rowSchema = z.object({
  term: z.string().trim().toLowerCase().min(1, "is empty"),
  matchType: z.string().trim().toLowerCase().pipe(z.enum(MATCH_TYPES)),
  country: z.string().trim().toUpperCase().pipe(z.enum(CHAIN_COUNTRIES)),
  category: optional,
  parentCompany: optional,
  // Only true or false (any case): a typo must not silently switch a term on or off.
  active: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.enum(["true", "false"]))
    .transform((value) => value === "true"),
  notes: optional,
});

/** Validates chain-exclusions.csv text. Throws ConfigError naming the line of every bad row. */
export function parseChainExclusions(text: string, source = CHAIN_CSV): ChainCsvRow[] {
  let rows: string[][];
  try {
    rows = parseCsv(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new ConfigError(`Invalid ${source}: ${(error as Error).message}`, { cause: error });
  }
  const [header, ...body] = rows;
  const columns = header?.map((name) => name.trim());
  if (columns === undefined || HEADER.some((name, index) => columns[index] !== name)) {
    throw new ConfigError(`Invalid ${source}: the header must be ${HEADER.join(",")}`);
  }

  const problems: string[] = [];
  const terms: ChainCsvRow[] = [];
  const seen = new Set<string>();
  body.forEach((cells, index) => {
    const line = index + 2;
    const [term = "", matchType = "", country = "", category = "", parentCompany = "", active = "", notes = ""] = cells;
    const parsed = rowSchema.safeParse({ term, matchType, country, category, parentCompany, active, notes });
    if (!parsed.success) {
      const fields = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
      problems.push(`line ${line}: ${fields}`);
      return;
    }
    const key = `${parsed.data.term}|${parsed.data.country}`;
    if (seen.has(key)) problems.push(`line ${line}: "${parsed.data.term}" (${parsed.data.country}) is listed twice`);
    seen.add(key);
    terms.push(parsed.data);
  });

  if (problems.length > 0) throw new ConfigError(`Invalid ${source}:\n${problems.join("\n")}`);
  return terms;
}

/** Reads and validates config/chain-exclusions.csv. */
export function loadChainExclusions(dir: string = CONFIG_DIR): ChainCsvRow[] {
  const path = join(dir, CHAIN_CSV);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new ConfigError(`Cannot read ${path}: ${(error as Error).message}`, { cause: error });
  }
  return parseChainExclusions(text, path);
}
