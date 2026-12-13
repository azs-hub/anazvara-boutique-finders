import { and, asc, eq } from "drizzle-orm";
import type { ScoringConfig } from "@anazvara/scoring";
import { businesses, getOverrides, qualifications, sightings, type Db, type SystemDecision } from "@anazvara/database";
import { whyText } from "../export/priorityCsv.js";
import { assessShop } from "../qualify/assess.js";
import type { Qualification } from "../qualify/facts.js";
import { findChainMatch, type ChainTerm } from "../resolve/chains.js";

export interface ScoreOptions {
  placeKey: string;
  scoring: ScoringConfig;
  /** Chain terms that apply to this place (see applicableTerms). A shop whose name matches one is excluded. */
  chainTerms?: readonly ChainTerm[];
  now?: Date;
}

export interface ScoreSummary {
  shops: number;
  /** Shops that got a score (tiers A, B, C). */
  lead: number;
  /** Shops to check by hand: no usable site text, or no sign of goods. No score. */
  review: number;
  /** Chains from the chain list, and shops with no way to reach them. No score. */
  excluded: number;
  high: number;
  medium: number;
  low: number;
}

// businesses column names the scorer writes. A column the user locked (an override) is skipped.
type ScoreColumn = "score" | "fit" | "fit_reason" | "flags" | "scored_at" | "system_decision";

interface ScoreFields {
  score: number | null;
  fit: "high" | "medium" | "low" | null;
  fitReason: string | null;
  flags: string[] | null;
  systemDecision: SystemDecision;
}

interface ScoredShop {
  id: number;
  fields: ScoreFields;
}

/** Calculates (without saving) the score fields of every shop of a place that can be contacted. */
function computeScores(db: Db, options: ScoreOptions): ScoredShop[] {
  const shops = db
    .selectDistinct({
      id: businesses.id,
      name: businesses.name,
      instagram: businesses.instagram,
      email: businesses.email,
      phone: businesses.phone,
      website: businesses.website,
    })
    .from(businesses)
    .innerJoin(sightings, eq(sightings.businessId, businesses.id))
    .where(and(eq(sightings.placeKey, options.placeKey), eq(businesses.doNotContact, false)))
    .orderBy(asc(businesses.id))
    .all();

  // Latest saved answer per business (any model): later rows replace earlier ones.
  const latest = new Map<number, Qualification>();
  for (const row of db.select().from(qualifications).orderBy(asc(qualifications.id)).all()) {
    latest.set(row.businessId, row.json as Qualification);
  }
  return shops.map((shop) => ({ id: shop.id, fields: fieldsFor(shop, latest.get(shop.id), options) }));
}

const lockedColumns = (db: Db, businessId: number): Set<string> => new Set(Object.keys(getOverrides(db, businessId)));

/**
 * Calculates score, fit, reason, flags and decision for every shop of a place and saves them on the
 * business. Reads only what is already saved (site facts from `qualify`), so it needs no network
 * and no Ollama and can be rerun at any time, for example after a weight changes in config/app.json.
 * Same shops and same rules as export-priorities: a chain from the chain list is "excluded", a shop
 * with no way to reach it is "excluded", a shop with no usable text is "review", the rest is "lead".
 */
export function scoreBusinesses(db: Db, options: ScoreOptions): ScoreSummary {
  const now = (options.now ?? new Date()).toISOString();
  const scored = computeScores(db, options);
  const summary: ScoreSummary = { shops: scored.length, lead: 0, review: 0, excluded: 0, high: 0, medium: 0, low: 0 };
  for (const { id, fields } of scored) {
    summary[fields.systemDecision] += 1;
    if (fields.fit !== null) summary[fields.fit] += 1;

    const locked = lockedColumns(db, id);
    const unlocked = (column: ScoreColumn) => !locked.has(column);
    db.update(businesses)
      .set({
        ...(unlocked("score") ? { score: fields.score } : {}),
        ...(unlocked("fit") ? { fit: fields.fit } : {}),
        ...(unlocked("fit_reason") ? { fitReason: fields.fitReason } : {}),
        ...(unlocked("flags") ? { flags: fields.flags } : {}),
        ...(unlocked("scored_at") ? { scoredAt: now } : {}),
        ...(unlocked("system_decision") ? { systemDecision: fields.systemDecision } : {}),
        updatedAt: now,
      })
      .where(eq(businesses.id, id))
      .run();
  }
  return summary;
}

export interface ScoreCheck {
  shops: number;
  /** Never scored: scored_at is empty. */
  neverScored: number;
  /** Scored once, but today's rules and answers give another score, fit, decision or reason. */
  outOfDate: number;
}

/**
 * Compares the scores saved in the database with what the rules and answers give today, without
 * writing anything. A weight, a chain term or a new Ollama answer changed since the last `score`
 * shows up as "out of date". A column the user locked is not compared.
 */
export function checkScores(db: Db, options: ScoreOptions): ScoreCheck {
  const computed = computeScores(db, options);
  const check: ScoreCheck = { shops: computed.length, neverScored: 0, outOfDate: 0 };
  for (const { id, fields } of computed) {
    const saved = db.select().from(businesses).where(eq(businesses.id, id)).get();
    if (saved === undefined) continue;
    if (saved.scoredAt === null) {
      check.neverScored += 1;
      continue;
    }
    const locked = lockedColumns(db, id);
    const differs =
      (!locked.has("score") && saved.score !== fields.score) ||
      (!locked.has("fit") && saved.fit !== fields.fit) ||
      (!locked.has("system_decision") && saved.systemDecision !== fields.systemDecision) ||
      (!locked.has("fit_reason") && saved.fitReason !== fields.fitReason);
    if (differs) check.outOfDate += 1;
  }
  return check;
}

function fieldsFor(
  shop: { name: string; instagram: string | null; email: string | null; phone: string | null; website: string | null },
  qualification: Qualification | undefined,
  options: ScoreOptions,
): ScoreFields {
  const chain = options.chainTerms === undefined ? undefined : findChainMatch(shop.name, options.chainTerms);
  if (chain !== undefined) {
    return { score: null, fit: null, fitReason: `Chain from the chain list ("${chain.term}")`, flags: null, systemDecision: "excluded" };
  }
  const assessment = assessShop(qualification, shop, options.scoring);
  if (assessment.kind === "no contact") {
    return { score: null, fit: null, fitReason: "No usable site text and no way to reach the shop", flags: null, systemDecision: "excluded" };
  }
  if (assessment.kind === "review") {
    return { score: null, fit: null, fitReason: whyText(assessment, qualification), flags: null, systemDecision: "review" };
  }
  return {
    score: assessment.score,
    fit: assessment.fit,
    fitReason: whyText(assessment, qualification),
    flags: assessment.flags,
    systemDecision: "lead",
  };
}
