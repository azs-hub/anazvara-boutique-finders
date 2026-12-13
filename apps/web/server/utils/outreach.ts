import {
  businesses,
  OUTREACH_CHANNELS,
  OUTREACH_DIRECTIONS,
  OUTREACH_OUTCOMES,
  outreachLog,
  type Db,
  type OutreachChannel,
  type OutreachDirection,
  type OutreachOutcome,
} from "@anazvara/database";
import { eq, max } from "drizzle-orm";
import { PatchError } from "./businessPatch.js";
import { isIsoDate } from "./dateText.js";

export type OutreachInput = {
  contactedAt: string;
  channel: OutreachChannel;
  direction: OutreachDirection;
  outcome: OutreachOutcome | null;
  note: string | null;
};

const MAX_NOTE_LENGTH = 2000;

function oneOf<T extends string>(values: readonly T[], value: unknown, field: string): T {
  if (!(values as readonly unknown[]).includes(value)) {
    throw new PatchError(`${field} must be one of: ${values.join(", ")}`);
  }
  return value as T;
}

/** Checks an untrusted request body for a new contact line. Direction defaults to outbound (we wrote first). */
export function parseOutreachInput(body: unknown): OutreachInput {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new PatchError("Body must be a JSON object");
  }
  const input = body as Record<string, unknown>;
  const known = new Set(["contactedAt", "channel", "direction", "outcome", "note"]);
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new PatchError(`Unknown field "${key}"`);
  }

  if (typeof input.contactedAt !== "string" || !isIsoDate(input.contactedAt)) {
    throw new PatchError("contactedAt must be a date written YYYY-MM-DD");
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (input.note !== undefined && input.note !== null && typeof input.note !== "string") {
    throw new PatchError("note must be a string or null");
  }
  if (note.length > MAX_NOTE_LENGTH) throw new PatchError(`note is longer than ${MAX_NOTE_LENGTH} characters`);

  return {
    contactedAt: input.contactedAt,
    channel: oneOf(OUTREACH_CHANNELS, input.channel, "channel"),
    direction: input.direction === undefined ? "outbound" : oneOf(OUTREACH_DIRECTIONS, input.direction, "direction"),
    outcome: input.outcome === undefined || input.outcome === null ? null : oneOf(OUTREACH_OUTCOMES, input.outcome, "outcome"),
    note: note === "" ? null : note,
  };
}

/**
 * Adds one contact line and moves the business's last_contacted to the newest contact date, in one
 * transaction. Returns undefined if the business does not exist.
 */
export function addOutreach(db: Db, businessId: number, input: OutreachInput, now = new Date()) {
  return db.transaction((tx) => {
    const exists = tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, businessId)).get();
    if (!exists) return undefined;

    const entry = tx
      .insert(outreachLog)
      .values({ businessId, ...input, createdAt: now.toISOString() })
      .returning()
      .get();
    const lastContacted =
      tx.select({ day: max(outreachLog.contactedAt) }).from(outreachLog).where(eq(outreachLog.businessId, businessId)).get()?.day ??
      input.contactedAt;
    tx.update(businesses).set({ lastContacted, updatedAt: now.toISOString() }).where(eq(businesses.id, businessId)).run();
    return { entry, lastContacted };
  });
}
