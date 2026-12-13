import { businesses, CRM_STATUSES, type Db } from "@anazvara/database";
import { eq } from "drizzle-orm";
import { isIsoDate } from "./dateText.js";

export type CrmStatus = (typeof CRM_STATUSES)[number];
/** What the CRM front may change on a business: only the user's own fields (CLAUDE.md: the scraper never writes them). */
export type BusinessPatch = { crmStatus?: CrmStatus | null; notes?: string | null; nextFollowUp?: string | null };

/** The request body is wrong: the route answers 400 with this message. */
export class PatchError extends Error {}

const MAX_NOTES_LENGTH = 5000;
const ALLOWED_KEYS = new Set(["crmStatus", "notes", "nextFollowUp"]);

/** Checks an untrusted request body and returns only the fields to change. Empty notes become null. */
export function parseBusinessPatch(body: unknown): BusinessPatch {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new PatchError("Body must be a JSON object");
  }
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) throw new PatchError(`Cannot change "${key}"`);
  }

  const patch: BusinessPatch = {};
  if ("crmStatus" in input) {
    const status = input.crmStatus;
    if (status !== null && !(CRM_STATUSES as readonly unknown[]).includes(status)) {
      throw new PatchError(`crmStatus must be null or one of: ${CRM_STATUSES.join(", ")}`);
    }
    patch.crmStatus = status as CrmStatus | null;
  }
  if ("notes" in input) {
    const notes = input.notes;
    if (notes !== null && typeof notes !== "string") throw new PatchError("notes must be a string or null");
    const text = notes?.trim() ?? "";
    if (text.length > MAX_NOTES_LENGTH) throw new PatchError(`notes is longer than ${MAX_NOTES_LENGTH} characters`);
    patch.notes = text === "" ? null : text;
  }
  if ("nextFollowUp" in input) {
    const day = input.nextFollowUp;
    if (day !== null && (typeof day !== "string" || (day !== "" && !isIsoDate(day)))) {
      throw new PatchError("nextFollowUp must be null or a date written YYYY-MM-DD");
    }
    patch.nextFollowUp = day === "" ? null : day;
  }
  if (Object.keys(patch).length === 0) throw new PatchError("Nothing to update");
  return patch;
}

/** Writes the patch on one business. Returns the changed fields, or undefined if the business does not exist. */
export function updateBusiness(db: Db, id: number, patch: BusinessPatch, now = new Date()) {
  return db
    .update(businesses)
    .set({ ...patch, updatedAt: now.toISOString() })
    .where(eq(businesses.id, id))
    .returning({
      id: businesses.id,
      crmStatus: businesses.crmStatus,
      notes: businesses.notes,
      nextFollowUp: businesses.nextFollowUp,
      lastContacted: businesses.lastContacted,
      updatedAt: businesses.updatedAt,
    })
    .get();
}
