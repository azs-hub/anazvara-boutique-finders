import { businesses, runs } from "@anazvara/database";
import { eq, sql } from "drizzle-orm";

// Step 1: every business, best score first. Filters and paging come in the next steps.
export default defineEventHandler(() => {
  return useDb()
    .select({
      id: businesses.id,
      name: businesses.name,
      city: businesses.city,
      locality: businesses.locality,
      score: businesses.score,
      fit: businesses.fit,
      systemDecision: businesses.systemDecision,
      crmStatus: businesses.crmStatus,
      lastContacted: businesses.lastContacted,
      nextFollowUp: businesses.nextFollowUp,
      addedAt: runs.startedAt,
    })
    .from(businesses)
    .leftJoin(runs, eq(runs.id, businesses.firstSeenRun))
    .orderBy(sql`${businesses.score} desc nulls last`, businesses.name)
    .all();
});
