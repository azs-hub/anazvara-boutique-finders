import { businesses, runs } from "@anazvara/database";
import { eq, isNull, ne, or, sql } from "drizzle-orm";

// Step 2: every business except the ones the scraper excluded (chains, no contact), best score first.
// `runCity` is the city of the run that first found the shop: businesses.city is mostly empty.
export default defineEventHandler(() => {
  return useDb()
    .select({
      id: businesses.id,
      name: businesses.name,
      runCity: runs.city,
      locality: businesses.locality,
      score: businesses.score,
      fit: businesses.fit,
      systemDecision: businesses.systemDecision,
      crmStatus: businesses.crmStatus,
      notes: businesses.notes,
      lastContacted: businesses.lastContacted,
      nextFollowUp: businesses.nextFollowUp,
      instagram: businesses.instagram,
      phone: businesses.phone,
      email: businesses.email,
      addedAt: runs.startedAt,
    })
    .from(businesses)
    .leftJoin(runs, eq(runs.id, businesses.firstSeenRun))
    .where(or(isNull(businesses.systemDecision), ne(businesses.systemDecision, "excluded")))
    .orderBy(sql`${businesses.score} desc nulls last`, businesses.name)
    .all();
});
