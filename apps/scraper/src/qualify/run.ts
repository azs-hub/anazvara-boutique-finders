import { and, asc, desc, eq } from "drizzle-orm";
import { businesses, qualifications, sightings, type Db } from "@anazvara/database";
import type { OllamaChat } from "../enrich/ollama.js";
import { hashText, PROMPT_VERSION, qualifyText, type Qualification } from "./facts.js";

export interface QualifyOptions {
  placeKey: string;
  model: string;
  chat: OllamaChat;
  /** Only this business. */
  businessId?: number;
  /** At most this many model calls (cached answers are free). */
  limit?: number;
  signal?: AbortSignal;
  now?: Date;
}

export type QualifyOutcome = "asked" | "cached" | "no text" | "not asked" | "failed";

export interface QualifiedBusiness {
  businessId: number;
  name: string;
  outcome: QualifyOutcome;
  qualification?: Qualification;
  error?: string;
}

/** The most characters of site text sent to the model for one shop, shared between its pages. */
export const SITE_TEXT_BUDGET = 6000;

/**
 * The text kept from the shop's own site (website sighting raw JSON): every page we read, longest
 * first, without duplicates, joined by a blank line. The budget is shared equally between pages, so
 * a shop with one page keeps that page whole (same text as before, so its saved answer still counts)
 * and a shop with several pages is not judged on one of them only (Aza Fashions: an appointment
 * page was longer than the home page, which lists the designers). Undefined when there is none.
 */
export function siteTextOf(db: Db, businessId: number): string | undefined {
  const rows = db
    .select({ raw: sightings.rawJson })
    .from(sightings)
    .where(and(eq(sightings.businessId, businessId), eq(sightings.source, "website")))
    .all();
  const texts = [
    ...new Set(
      rows
        .map((row) => (typeof row.raw === "object" && row.raw !== null ? (row.raw as { text?: unknown }).text : undefined))
        .filter((text): text is string => typeof text === "string" && text.trim() !== ""),
    ),
  ].sort((a, b) => b.length - a.length);
  if (texts.length === 0) return undefined;
  const share = Math.floor(SITE_TEXT_BUDGET / texts.length);
  return texts.map((text) => (text.length > share ? text.slice(0, share).trimEnd() : text)).join("\n\n");
}

function cachedQualification(db: Db, businessId: number, model: string, textHash: string): Qualification | undefined {
  const rows = db
    .select({ json: qualifications.json })
    .from(qualifications)
    .where(and(eq(qualifications.businessId, businessId), eq(qualifications.model, model)))
    .orderBy(desc(qualifications.id))
    .all();
  for (const { json } of rows) {
    const found = json as Partial<Qualification> | null;
    if (found?.promptVersion === PROMPT_VERSION && found.textHash === textHash) return found as Qualification;
  }
  return undefined;
}

/** Businesses of a place (chains already dropped) that have a website sighting, by id. */
function businessesToQualify(db: Db, placeKey: string, businessId?: number): { id: number; name: string }[] {
  const rows = db
    .selectDistinct({ id: businesses.id, name: businesses.name })
    .from(businesses)
    .innerJoin(sightings, eq(sightings.businessId, businesses.id))
    .where(and(eq(sightings.placeKey, placeKey), eq(businesses.doNotContact, false)))
    .orderBy(asc(businesses.id))
    .all();
  return businessId === undefined ? rows : rows.filter((row) => row.id === businessId);
}

/**
 * Asks the model about each shop that has site text. Same text + same model + same prompt version
 * means the saved answer is reused. One failure (Ollama busy, bad JSON) never stops the others.
 */
export async function qualifyBusinesses(db: Db, options: QualifyOptions): Promise<QualifiedBusiness[]> {
  const results: QualifiedBusiness[] = [];
  let asked = 0;
  for (const { id, name } of businessesToQualify(db, options.placeKey, options.businessId)) {
    const text = siteTextOf(db, id);
    if (text === undefined) {
      results.push({ businessId: id, name, outcome: "no text" });
      continue;
    }
    const cached = cachedQualification(db, id, options.model, hashText(text));
    if (cached !== undefined) {
      results.push({ businessId: id, name, outcome: "cached", qualification: cached });
      continue;
    }
    if (options.signal?.aborted) break;
    if (options.limit !== undefined && asked >= options.limit) {
      results.push({ businessId: id, name, outcome: "not asked" });
      continue;
    }
    asked += 1;
    try {
      const qualification = await qualifyText(text, options.chat, options.signal);
      db.insert(qualifications)
        .values({ businessId: id, model: options.model, json: qualification, createdAt: (options.now ?? new Date()).toISOString() })
        .run();
      results.push({ businessId: id, name, outcome: "asked", qualification });
    } catch (error) {
      results.push({ businessId: id, name, outcome: "failed", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
