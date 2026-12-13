import { resolve } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "@anazvara/database";

// The repo root is two folders above apps/web, where `pnpm --filter @anazvara/web dev` runs.
// (Same idea as packages/database/drizzle.config.ts: import.meta.url is unusable once Nitro bundles this file.)
const REPO_ROOT = resolve(process.cwd(), "../..");

let db: ReturnType<typeof open> | undefined;

function open() {
  const path = resolve(REPO_ROOT, process.env.DATABASE_PATH?.trim() || "data/stockists.db");
  // fileMustExist: a wrong path fails loudly instead of creating an empty database.
  // No migrations here: the scraper owns them (`pnpm cli db migrate`).
  const sqlite = new Database(path, { fileMustExist: true });
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  return drizzle(sqlite, { schema });
}

/** One shared connection for all server routes (auto-imported by Nitro). */
export function useDb() {
  db ??= open();
  return db;
}
