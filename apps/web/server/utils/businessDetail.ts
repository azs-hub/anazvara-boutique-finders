import { businesses, outreachLog, runs, type Db } from "@anazvara/database";
import { desc, eq } from "drizzle-orm";

/** One business with everything the shop panel shows, and its contact history (newest first). */
export function getBusinessDetail(db: Db, id: number) {
  const business = db
    .select({
      id: businesses.id,
      name: businesses.name,
      runCity: runs.city,
      locality: businesses.locality,
      address: businesses.address,
      website: businesses.website,
      instagram: businesses.instagram,
      phone: businesses.phone,
      whatsapp: businesses.whatsapp,
      email: businesses.email,
      mapsUrl: businesses.mapsUrl,
      score: businesses.score,
      fit: businesses.fit,
      systemDecision: businesses.systemDecision,
      fitReason: businesses.fitReason,
      flags: businesses.flags,
      scoredAt: businesses.scoredAt,
      crmStatus: businesses.crmStatus,
      notes: businesses.notes,
      lastContacted: businesses.lastContacted,
      nextFollowUp: businesses.nextFollowUp,
      doNotContact: businesses.doNotContact,
      addedAt: runs.startedAt,
    })
    .from(businesses)
    .leftJoin(runs, eq(runs.id, businesses.firstSeenRun))
    .where(eq(businesses.id, id))
    .get();
  if (!business) return undefined;

  const outreach = db
    .select({
      id: outreachLog.id,
      contactedAt: outreachLog.contactedAt,
      channel: outreachLog.channel,
      direction: outreachLog.direction,
      outcome: outreachLog.outcome,
      note: outreachLog.note,
    })
    .from(outreachLog)
    .where(eq(outreachLog.businessId, id))
    .orderBy(desc(outreachLog.contactedAt), desc(outreachLog.id))
    .all();

  return { ...business, outreach };
}
