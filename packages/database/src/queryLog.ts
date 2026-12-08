import { and, eq, gte } from "drizzle-orm";
import type { Db } from "./client.js";
import { queryLog } from "./schema.js";

/** What makes two queries "the same" for resuming: same provider, place, text and billing tier. */
export interface QueryKey {
  provider: string;
  placeKey: string;
  queryText: string;
  tier: string;
}

/** Records that a query finished. Calling it again for the same query refreshes the date and run. */
export function markQueryDone(db: Db, key: QueryKey, runId: number, now = new Date()): void {
  const doneAt = now.toISOString();
  db.insert(queryLog)
    .values({ ...key, runId, doneAt })
    .onConflictDoUpdate({
      target: [queryLog.provider, queryLog.placeKey, queryLog.queryText, queryLog.tier],
      set: { runId, doneAt },
    })
    .run();
}

/**
 * The texts of the queries of this provider, place and tier that finished at or after `since`.
 * One read for the whole loop, so a run can skip the finished ones without a query each.
 */
export function doneQueryTexts(db: Db, scope: Omit<QueryKey, "queryText">, since: Date): Set<string> {
  const rows = db
    .select({ queryText: queryLog.queryText })
    .from(queryLog)
    .where(
      and(
        eq(queryLog.provider, scope.provider),
        eq(queryLog.placeKey, scope.placeKey),
        eq(queryLog.tier, scope.tier),
        gte(queryLog.doneAt, since.toISOString()),
      ),
    )
    .all();
  return new Set(rows.map((row) => row.queryText));
}
