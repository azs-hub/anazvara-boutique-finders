import { count, sql } from "drizzle-orm";
import type { Db } from "./client.js";
import { chainExclusions } from "./schema.js";

export type ChainExclusion = typeof chainExclusions.$inferSelect;
export type NewChainExclusion = Omit<typeof chainExclusions.$inferInsert, "id">;

export interface SeedResult {
  inserted: number;
  updated: number;
}

/**
 * Upserts chain terms on (term, country): a new pair is inserted, a known one
 * gets the new match type, category, parent company, active flag and notes.
 * Rows that are no longer in the input are left as they are.
 */
export function seedChainExclusions(db: Db, rows: readonly NewChainExclusion[]): SeedResult {
  return db.transaction((tx) => {
    const before = tx.select({ n: count() }).from(chainExclusions).get()?.n ?? 0;
    for (const row of rows) {
      tx.insert(chainExclusions)
        .values(row)
        .onConflictDoUpdate({
          target: [chainExclusions.term, chainExclusions.country],
          set: {
            matchType: sql`excluded.match_type`,
            category: sql`excluded.category`,
            parentCompany: sql`excluded.parent_company`,
            active: sql`excluded.active`,
            notes: sql`excluded.notes`,
          },
        })
        .run();
    }
    const after = tx.select({ n: count() }).from(chainExclusions).get()?.n ?? 0;
    return { inserted: after - before, updated: rows.length - (after - before) };
  });
}

/** Every chain term, active or not, in seed order. Scoping by country and active is the caller's job. */
export function listChainExclusions(db: Db): ChainExclusion[] {
  return db.select().from(chainExclusions).orderBy(chainExclusions.id).all();
}
