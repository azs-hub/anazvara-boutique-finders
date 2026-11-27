import { eq, inArray } from "drizzle-orm";
import {
  applyOverrides,
  businesses,
  getOverrides,
  hasCrmData,
  mergeBusinesses,
  overrides,
  sightings,
  type Business,
  type Db,
} from "@anazvara/database";
import type { Place } from "@anazvara/shared";
import { instagramHandle } from "../providers/normalize.js";
import { clusterNodes, type ClusterNode, type PossibleMatch } from "./cluster.js";
import type { FilterDecision } from "./filterSightings.js";
import type { Confidence } from "./match.js";
import {
  businessSignals,
  combineSignals,
  EMPTY_SIGNALS,
  sightingSignals,
  tagsOf,
  tagText,
  websiteDomain,
  type ResolveConfig,
} from "./signals.js";

type SightingRow = typeof sightings.$inferSelect;

/** Counts stored on the run (stats_json.resolve) and printed by find. */
export interface ResolveSummary {
  /** Candidate sightings (from the filter) not yet linked to a business. */
  considered: number;
  businessesCreated: number;
  /** New sightings linked to a business that already existed. */
  linkedToExisting: number;
  /** Every join of two groups this run (new sightings, existing businesses), by confidence. */
  joins: Record<Confidence, number>;
  merges: number;
  possibleMatches: PossibleMatch[];
  /**
   * Places sightings left unlinked because nothing but Places saw the shop: the Maps name may not
   * be stored (main spec 7.1), so they wait until enrichment finds a name (Phase 4).
   */
  waitingForName: number;
  /** Unnamed candidates the filter proposed for review: not turned into businesses yet. */
  namePending: number;
}

/** The business fields resolve copies from sightings. Everything else (CRM, scores) is left alone. */
export type ResolvedFields = Pick<
  Business,
  | "name"
  | "address"
  | "city"
  | "country"
  | "website"
  | "websiteDomain"
  | "instagram"
  | "phone"
  | "lat"
  | "lng"
  | "mapsPlaceId"
  | "mapsUrl"
>;

/** ResolvedFields as sightings give them: no name when only Places sightings are left. */
export type SightingFields = Omit<ResolvedFields, "name"> & { name: string | null };

// businesses property → column name, for the fields resolve copies (overrides are keyed by column).
const COLUMNS: Record<keyof ResolvedFields, string> = {
  name: "name",
  address: "address",
  city: "city",
  country: "country",
  website: "website",
  websiteDomain: "website_domain",
  instagram: "instagram",
  phone: "phone",
  lat: "lat",
  lng: "lng",
  mapsPlaceId: "maps_place_id",
  mapsUrl: "maps_url",
};

const first = <T>(values: readonly (T | null | undefined)[]): T | null =>
  values.find((value): value is T => value !== null && value !== undefined) ?? null;

/**
 * The business fields from a group of sightings: for each field, the value of
 * the oldest sighting that has one. From a Places sighting only the place id
 * and Maps URL are taken (main spec §7.1): never its name, address, phone or
 * location. `name` is null when only Places sightings are left.
 */
export function fieldsFromSightings(
  rows: readonly SightingRow[],
  places: readonly Place[],
  config: ResolveConfig,
): SightingFields {
  const sorted = [...rows].sort((a, b) => a.id - b.id);
  const own = sorted.filter((row) => row.source !== "places");
  const maps = sorted.filter((row) => row.source === "places");
  const located = own.find((row) => row.lat !== null && row.lng !== null);
  const website = first(own.map((row) => row.website?.trim() || null));
  return {
    name: first(own.map((row) => row.name?.trim() || null)),
    address: first(own.map((row) => row.address)),
    city: first(own.map((row) => tagText(tagsOf(row.rawJson), "addr:city"))),
    country: first(own.map((row) => places.find((place) => place.key === row.placeKey)?.country)),
    website,
    websiteDomain: first(own.map((row) => websiteDomain(row.website, config.sharedDomains))),
    instagram: first(own.flatMap((row) => [instagramHandle(row.instagram ?? undefined), instagramHandle(row.website ?? undefined)])),
    phone: first(own.map((row) => row.phone)),
    lat: located?.lat ?? null,
    lng: located?.lng ?? null,
    mapsPlaceId: first(maps.map((row) => row.externalId)),
    mapsUrl: first(maps.map((row) => row.sourceUrl)),
  };
}

/**
 * What to write on an existing business: fields it has no value for, that the
 * user has not locked (overrides), and that the sightings provide. Values it
 * has are never replaced, so a rerun changes nothing.
 */
export function fillMissing(
  business: Business,
  fields: SightingFields,
  locked: ReadonlySet<string>,
): Partial<ResolvedFields> {
  const update: Partial<ResolvedFields> = {};
  for (const key of Object.keys(COLUMNS) as (keyof ResolvedFields)[]) {
    const value = fields[key];
    if (key === "name" || value === null || business[key] !== null || locked.has(COLUMNS[key])) continue;
    (update as Record<string, unknown>)[key] = value;
  }
  return update;
}

const sightingLabel = (row: SightingRow) =>
  // Never put a Places name into logs that are stored (main spec §7.1).
  row.source === "places" ? `Maps place ${row.externalId}` : (row.name?.trim() || row.externalId);

export interface ResolveInput {
  runId: number;
  placeKeys: readonly string[];
  places: readonly Place[];
  config: ResolveConfig;
  /** From filterSightings: only candidates take part. */
  decisions: readonly FilterDecision[];
  /** This run's Maps names of Places sightings, by sighting id: matched on, never written. */
  mapsNames?: ReadonlyMap<number, string>;
  now?: Date;
}

/**
 * Merge step, part 2: turns candidate sightings into one business per shop.
 * Existing businesses of these places take part too, so a new sighting can
 * join one and two businesses found to be the same are merged. Idempotent: a
 * second run with nothing new creates, links and merges nothing.
 */
export function resolveSightings(db: Db, input: ResolveInput): ResolveSummary {
  const { config, places, now = new Date() } = input;
  const mapsNames = input.mapsNames ?? new Map<number, string>();
  // A Places row with its Maps name put back, in memory only, for matching.
  const forMatching = (row: SightingRow): SightingRow =>
    row.source === "places" ? { ...row, name: mapsNames.get(row.id) ?? null } : row;
  const candidateIds = input.decisions.flatMap(({ sightingId, outcome }) =>
    outcome.kind === "candidate" && !outcome.namePending ? [sightingId] : [],
  );
  const namePending = input.decisions.filter(
    ({ outcome }) => outcome.kind === "candidate" && outcome.namePending,
  ).length;

  return db.transaction((tx) => {
    const fresh = candidateIds.length
      ? tx.select().from(sightings).where(inArray(sightings.id, candidateIds)).orderBy(sightings.id).all()
      : [];
    const unmerged = fresh.filter((row) => row.businessId === null);

    // Existing businesses with a sighting in these places, with all their sightings.
    const linked = input.placeKeys.length
      ? tx.select().from(sightings).where(inArray(sightings.placeKey, [...input.placeKeys])).all()
      : [];
    const businessIds = [...new Set(linked.flatMap((row) => (row.businessId === null ? [] : [row.businessId])))];
    const existing = businessIds.length
      ? tx.select().from(businesses).where(inArray(businesses.id, businessIds)).orderBy(businesses.id).all()
      : [];
    const sightingsOf = (businessId: number) =>
      tx.select().from(sightings).where(eq(sightings.businessId, businessId)).orderBy(sightings.id).all();

    const nodes: ClusterNode[] = [
      ...existing.map((business): ClusterNode => {
        const own = sightingsOf(business.id);
        const shown = applyOverrides(business, getOverrides(tx, business.id));
        return {
          label: shown.name,
          businessId: business.id,
          hasCrmData: hasCrmData(business),
          sightingIds: own.map((row) => row.id),
          signals: own.reduce(
            (signals, row) => combineSignals(signals, sightingSignals(row, config)),
            businessSignals(shown, config),
          ),
        };
      }),
      ...unmerged.map(
        (row): ClusterNode => ({
          label: sightingLabel(row),
          sightingIds: [row.id],
          signals: combineSignals(EMPTY_SIGNALS, sightingSignals(forMatching(row), config)),
        }),
      ),
    ];

    const result = clusterNodes(nodes, config);
    const summary: ResolveSummary = {
      considered: unmerged.length,
      businessesCreated: 0,
      linkedToExisting: 0,
      joins: { high: 0, medium: 0 },
      merges: 0,
      possibleMatches: result.possible,
      waitingForName: 0,
      namePending,
    };

    for (const merge of result.businessMerges) {
      mergeBusinesses(tx, { ...merge, runId: input.runId, now });
      summary.merges += 1;
    }

    const byId = new Map(unmerged.map((row) => [row.id, row]));
    const timestamp = now.toISOString();
    for (const cluster of result.clusters) {
      const newRows = cluster.sightingIds.flatMap((id) => byId.get(id) ?? []);
      const allRows = cluster.businessId === undefined ? newRows : [...sightingsOf(cluster.businessId), ...newRows];
      const fields = fieldsFromSightings(allRows, places, config);
      let businessId = cluster.businessId;

      if (businessId === undefined) {
        if (fields.name === null) {
          summary.waitingForName += newRows.length;
          continue;
        }
        const placeIdTaken =
          fields.mapsPlaceId !== null &&
          tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.mapsPlaceId, fields.mapsPlaceId)).get();
        businessId = tx
          .insert(businesses)
          .values({
            ...fields,
            name: fields.name,
            ...(placeIdTaken && { mapsPlaceId: null }),
            firstSeenRun: input.runId,
            updatedAt: timestamp,
          })
          .returning({ id: businesses.id })
          .get().id;
        summary.businessesCreated += 1;
      } else {
        const business = tx.select().from(businesses).where(eq(businesses.id, businessId)).get()!;
        const locked = new Set(
          tx.select({ field: overrides.field }).from(overrides).where(eq(overrides.businessId, businessId)).all().map((row) => row.field),
        );
        const update = fillMissing(business, fields, locked);
        if (update.mapsPlaceId) {
          const taken = tx.select({ id: businesses.id }).from(businesses).where(eq(businesses.mapsPlaceId, update.mapsPlaceId)).get();
          if (taken && taken.id !== businessId) delete update.mapsPlaceId;
        }
        if (Object.keys(update).length > 0) {
          tx.update(businesses).set({ ...update, updatedAt: timestamp }).where(eq(businesses.id, businessId)).run();
        }
        summary.linkedToExisting += newRows.length;
      }

      if (newRows.length > 0) {
        tx.update(sightings)
          .set({ businessId })
          .where(inArray(sightings.id, newRows.map((row) => row.id)))
          .run();
      }
    }

    for (const join of result.joins) summary.joins[join.confidence] += 1;
    return summary;
  });
}
