import { existsSync } from "node:fs";
import { relative } from "node:path";
import {
  clearExpiredCoordinates,
  finishRun,
  listChainExclusions,
  openDb,
  seedChainExclusions,
  startRun,
  type Db,
} from "@anazvara/database";
import {
  bboxAreas,
  CONFIG_DIR,
  countryCodeOf,
  expandPlace,
  findPlace,
  loadConfig,
  PROVIDER_NAMES,
  providerStatuses,
  resolveFromRoot,
  type Place,
  type PlaceType,
  type ProviderName,
  type ProviderStatus,
  type SearchArea,
} from "@anazvara/shared";
import { discover, type ProviderStats } from "../discover/discover.js";
import { goldenLines, goldenReport, loadGolden, loadLookAlikes, lookAlikeLines, lookAlikeReport } from "../eval/golden.js";
import { BudgetGuard } from "../providers/budget.js";
import { createSiteReader, type SiteReader } from "../enrich/siteReader.js";
import { createSiteSearch, type SiteSearch } from "../enrich/siteSearch.js";
import { buildProviders, PROVIDER_FACTORIES, type Env, type ProviderFactories } from "../providers/registry.js";
import type { Sighting } from "../providers/types.js";
import { CHAIN_CSV, loadChainExclusions, type ChainCsvRow } from "../resolve/chainCsv.js";
import { applicableTerms } from "../resolve/chains.js";
import { DROP_REASONS } from "../resolve/filter.js";
import { filterSightings, type FilterDecision, type FilterSummary } from "../resolve/filterSightings.js";
import type { PossibleMatch } from "../resolve/cluster.js";
import { resolveSightings, type ResolveSummary } from "../resolve/resolve.js";
import { osmShopsForExport, writeJsonFile } from "../export/osmJson.js";
import { countWithContact, outreachRowsForExport, writeCsvFile } from "../export/outreachCsv.js";
import { priorityRowsForExport, writePriorityCsv } from "../export/priorityCsv.js";
import { placesPointsForExport } from "../export/placesPoints.js";
import { createOllamaChat, type OllamaChat } from "../enrich/ollama.js";
import { FACT_NAMES } from "../qualify/facts.js";
import { qualifyBusinesses } from "../qualify/run.js";
import { checkScores, scoreBusinesses, type ScoreCheck, type ScoreSummary } from "../score/run.js";
import { UserError } from "./errors.js";
import { formatTable, type Row } from "./table.js";

export const DEFAULT_DATABASE_PATH = "data/stockists.db";
export const DEFAULT_NEW_COUNT = 50;

export interface CliContext {
  env: Env;
  out: (line: string) => void;
  /** Defaults to the repo's config/ directory. */
  configDir?: string;
  factories?: ProviderFactories;
  /** Aborts a running search (e.g. a cancelled job). */
  signal?: AbortSignal;
  /** Reads a shop site. Defaults to the real polite reader; tests give a fake one (no network). */
  siteReader?: SiteReader;
  /** Searches SearXNG. Defaults to the real one when SEARXNG_URL is set; tests give a fake one. */
  siteSearch?: SiteSearch;
  /** Talks to Ollama. Defaults to the real one (OLLAMA_HOST, OLLAMA_MODEL); tests give a fake one. */
  ollamaChat?: OllamaChat;
}

// ---- Argument parsing -------------------------------------------------------

/** DATABASE_PATH from the environment, resolved against the repo root (not the working directory). */
export function databasePath(env: Env): string {
  const path = env.DATABASE_PATH?.trim() || DEFAULT_DATABASE_PATH;
  return path === ":memory:" ? path : resolveFromRoot(path);
}

export function parseNewCount(value: string): number {
  const count = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(count) || count < 1) {
    throw new UserError(`--new must be a whole number of at least 1, got "${value}"`);
  }
  return count;
}

/** --max-queries: a whole number of at least 1, or undefined for no limit. */
export function parseMaxQueries(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const count = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(count) || count < 1) {
    throw new UserError(`--max-queries must be a whole number of at least 1, got "${value}"`);
  }
  return count;
}

/** A comma-separated provider list. Undefined means all providers. */
export function parseSources(value: string | undefined): ProviderName[] | undefined {
  if (value === undefined) return undefined;
  const names = [...new Set(value.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))];
  if (names.length === 0) {
    throw new UserError(`--sources needs at least one provider. Valid names: ${PROVIDER_NAMES.join(", ")}`);
  }
  const unknown = names.filter((name) => !(PROVIDER_NAMES as readonly string[]).includes(name));
  if (unknown.length > 0) {
    const list = unknown.map((name) => `"${name}"`).join(", ");
    throw new UserError(`Unknown provider ${list} in --sources. Valid names: ${PROVIDER_NAMES.join(", ")}`);
  }
  return names as ProviderName[];
}

export function resolvePlace(places: readonly Place[], query: string): Place {
  const place = findPlace(places, query);
  if (place === undefined) {
    const keys = places.map((known) => known.key).join(", ");
    throw new UserError(`Unknown place "${query}". Known places: ${keys}`);
  }
  return place;
}

// ---- Output rows ------------------------------------------------------------

const PLURALS: Record<SearchArea["type"], string> = {
  neighbourhood: "neighbourhoods",
  city: "cities",
  region: "regions",
  country: "countries",
};

/** "25 (25 neighbourhoods)" or "10 (9 cities, 1 region)". */
export function describeAreas(areas: readonly SearchArea[]): string {
  const counts = new Map<SearchArea["type"], number>();
  for (const { type } of areas) counts.set(type, (counts.get(type) ?? 0) + 1);
  const parts = [...counts].map(([type, count]) => `${count} ${count === 1 ? type : PLURALS[type]}`);
  return `${areas.length} (${parts.join(", ")})`;
}

export function placeRows(places: readonly Place[], type?: PlaceType): Row[] {
  return places
    .filter((place) => type === undefined || place.type === type)
    .map((place) => [
      place.key,
      place.name,
      place.type,
      place.country,
      String(place.neighbourhoods.length),
      place.aliases.join(", ") || "-",
    ]);
}

export function providerRows(statuses: readonly ProviderStatus[]): Row[] {
  return statuses.map(({ name, active, reason }) => [name, active ? "yes" : "no", active ? "-" : reason]);
}

export function budgetRows(guard: BudgetGuard): Row[] {
  return PROVIDER_NAMES.map((name) => {
    const usage = guard.usage(name);
    return [
      name,
      `${usage.dailyCalls}/${usage.dailyLimit}`,
      `${usage.monthlyCalls}/${usage.monthlyLimit}`,
      usage.monthlyCostUsd.toFixed(2),
    ];
  });
}

// ---- Commands ---------------------------------------------------------------

function withDb<T>(ctx: CliContext, use: (db: Db) => T): T {
  const db = openDb(databasePath(ctx.env));
  try {
    return use(db);
  } finally {
    db.$client.close();
  }
}

async function withDbAsync<T>(ctx: CliContext, use: (db: Db) => Promise<T>): Promise<T> {
  const db = openDb(databasePath(ctx.env));
  try {
    return await use(db);
  } finally {
    db.$client.close();
  }
}

function printTable(ctx: CliContext, header: Row, rows: readonly Row[]): void {
  for (const line of formatTable(header, rows)) ctx.out(line);
}

export interface FindOptions {
  location: string;
  new: string;
  sources?: string;
  /** Send at most this many of each provider's planned queries. */
  maxQueries?: string;
  /** Also list every sighting dropped by a chain term. */
  verbose?: boolean;
  /** Send again the queries that already finished at this tier (default: skip them). */
  redoQueries?: boolean;
}

export const SAMPLE_SIZE = 15;

export function discoveryRows(stats: readonly ProviderStats[]): Row[] {
  return stats.map((stat) => [
    stat.provider,
    `${stat.queriesDone}/${stat.queries}`,
    String(stat.calls),
    String(stat.found),
    String(stat.inserted),
    String(stat.alreadySeen),
    String(stat.unnamed),
    stat.error !== undefined ? "failed" : stat.budgetStop !== undefined ? "budget limit" : "ok",
  ]);
}

/** Notes under the discovery table: skipped queries and what happened to the shop sites. */
export function discoveryNotes(stats: readonly ProviderStats[]): string[] {
  const notes: string[] = [];
  for (const stat of stats) {
    if (stat.queriesSkipped !== undefined && stat.queriesSkipped > 0) {
      notes.push(`  ${stat.provider}: ${stat.queriesSkipped} queries skipped (already done at this tier; --redo-queries sends them again)`);
    }
    const sites = stat.sites;
    if (sites !== undefined && sites.saved + sites.refreshed + sites.empty + sites.blocked + sites.failed + sites.alreadyRead + sites.searched > 0) {
      notes.push(
        `  ${stat.provider} sites: ${sites.saved} read and saved, ${sites.refreshed} read again for their text, ${sites.empty} said nothing usable, ${sites.blocked} blocked by robots.txt, ${sites.failed} failed, ${sites.alreadyRead} already read`,
      );
      if (sites.searched > 0) {
        notes.push(
          `  ${stat.provider} search: ${sites.searched} shops searched, ${sites.matched} sites found, ${sites.instagramFound} Instagram accounts found, ${sites.searchFailed} searches failed`,
        );
        const misses = Object.entries(sites.misses).sort(([, a], [, b]) => b - a);
        if (misses.length > 0) notes.push(`    nothing found because: ${misses.map(([reason, count]) => `${reason} x${count}`).join("; ")}`);
      }
      if (sites.searchStop !== undefined) notes.push(`  ${stat.provider} search stopped: ${sites.searchStop}`);
      const reasons = Object.entries(sites.reasons).sort(([, a], [, b]) => b - a);
      if (reasons.length > 0) notes.push(`    why not read: ${reasons.map(([reason, count]) => `${reason} x${count}`).join("; ")}`);
    }
  }
  return notes;
}

/** Shown in the sample: named, and not from Places (Maps names are not printed, main spec 7.1). */
const sampled = (sighting: Sighting) => sighting.name !== undefined && sighting.source !== "places";

/** Up to `size` named sightings. Unnamed and Places ones are counted in the table, not sampled. */
export function sampleRows(sightings: readonly Sighting[], size = SAMPLE_SIZE): Row[] {
  return sightings
    .filter(sampled)
    .slice(0, size)
    .map((sighting) => [sighting.name ?? "-", sighting.address ?? "-"]);
}

/** One row per drop reason, then the candidates. */
export function filterRows(summary: FilterSummary): Row[] {
  return [
    ...DROP_REASONS.map((reason): Row => [`dropped: ${reason}`, String(summary.dropped[reason])]),
    [`candidates (${summary.namePending} unnamed, for review)`, String(summary.candidates)],
    ["deferred: Places, not fetched this run", String(summary.deferred)],
  ];
}

/** The terms that dropped sightings, most first, and the names dropped for a bare brand tag. */
export function filterDetails(summary: FilterSummary): string[] {
  const lines: string[] = [];
  const terms = Object.entries(summary.byTerm).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  if (terms.length > 0) lines.push(`  by term: ${terms.map(([term, n]) => `${term} ${n}`).join(", ")}`);
  if (summary.bareBrandNames.length > 0) lines.push(`  brand without wikidata: ${summary.bareBrandNames.join(", ")}`);
  const places = Object.entries(summary.placesDropped).filter(([, n]) => n > 0);
  if (places.length > 0) lines.push(`  of which Places: ${places.map(([reason, n]) => `${reason} ${n}`).join(", ")}`);
  return lines;
}

/** Each sighting dropped by a chain term: name, term, match type, sorted by term then name. */
export function termDropRows(decisions: readonly FilterDecision[]): Row[] {
  return decisions
    .flatMap(({ name, outcome }): Row[] =>
      outcome.kind === "drop" && outcome.reason === "term" ? [[name ?? "-", outcome.term, outcome.matchType]] : [],
    )
    .sort(([nameA, termA], [nameB, termB]) => termA!.localeCompare(termB!) || nameA!.localeCompare(nameB!));
}

/** The resolve report, one row per count. */
export function resolveRows(summary: ResolveSummary): Row[] {
  return [
    ["businesses created", String(summary.businessesCreated)],
    ["sightings linked to an existing business", String(summary.linkedToExisting)],
    ["joins (high / medium)", `${summary.joins.high} / ${summary.joins.medium}`],
    ["businesses merged", String(summary.merges)],
    ["possible match, not merged", String(summary.possibleMatches.length)],
    ["Places sightings waiting for a name (no business)", String(summary.waitingForName)],
    ["unnamed, proposed for review (not created)", String(summary.namePending)],
  ];
}

export function possibleRows(matches: readonly PossibleMatch[]): Row[] {
  return matches.map(({ a, b, reason }) => [a, b, reason]);
}

/** The real SearXNG search, or undefined when SEARXNG_URL is not set. Every request is reserved against the budget. */
function searxngFrom(config: ReturnType<typeof loadConfig>, env: Env, db: Db): SiteSearch | undefined {
  const baseUrl = env.SEARXNG_URL?.trim();
  if (!baseUrl) return undefined;
  const guard = new BudgetGuard(db, config.app.providers);
  return createSiteSearch({
    baseUrl,
    userAgent: config.app.fetch.userAgent,
    timeoutMs: config.app.fetch.timeoutMs,
    minDelayMs: config.app.siteSearch.minDelayMs,
    reserve: () => void guard.reserve("searxng"),
  });
}

export async function runFind(ctx: CliContext, options: FindOptions): Promise<void> {
  // Check everything the user typed before touching the database.
  const target = parseNewCount(options.new);
  const only = parseSources(options.sources);
  const maxQueries = parseMaxQueries(options.maxQueries);
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const areas = expandPlace(config.places, place);
  const chainRows = loadChainExclusions(ctx.configDir);

  await withDbAsync(ctx, async (db) => {
    const run = startRun(db, {
      command: "find",
      city: place.key,
      params: {
        location: options.location,
        placeKey: place.key,
        new: target,
        sources: only ?? "all",
        ...(maxQueries !== undefined && { maxQueries }),
      },
    });
    ctx.out(`Run #${run.id}`);
    ctx.out(`Place: ${place.name} (${place.type}, ${place.country}) [${place.key}]`);
    ctx.out(`Searchable areas: ${describeAreas(areas)}`);
    ctx.out(`Target: ${target} new boutiques`);
    ctx.out(
      "Note: --new is not enforced yet (Phase 6), so this run collects everything the providers return.",
    );
    ctx.out(seedChains(db, chainRows));
    // Places coordinates may be cached for at most 30 days (main spec 7.1).
    const expiredCoordinates = clearExpiredCoordinates(db);
    if (expiredCoordinates > 0) ctx.out(`Cleared expired Places coordinates on ${expiredCoordinates} sightings`);

    const { providers, skipped } = buildProviders(config, ctx.env, db, ctx.factories ?? PROVIDER_FACTORIES, only);
    ctx.out(`Active providers: ${providers.map((provider) => provider.name).join(", ") || "none"}`);
    for (const { name, reason } of skipped) ctx.out(`  skipped ${name}: ${reason}`);

    const siteSearch = ctx.siteSearch ?? searxngFrom(config, ctx.env, db);
    const { stats, inserted, mapsNames } = await discover(db, run.id, providers, config.places, place, ctx.signal, {
      coordinateTtlDays: config.app.places.coordinateTtlDays,
      ...(maxQueries !== undefined && { maxQueries }),
      // A finished query stays valid as long as the coordinates it fetched (30 days, main spec 7.1).
      resume: {
        tiers: { places: config.app.places.tier },
        validForDays: config.app.places.coordinateTtlDays,
        force: options.redoQueries === true,
      },
      readSite: ctx.siteReader ?? createSiteReader(config.app.fetch),
      ...(siteSearch !== undefined && {
        findSite: { search: siteSearch, sharedDomains: config.app.resolve.sharedDomains, minSimilarity: config.app.resolve.mergeNameSimilarity },
      }),
    });

    if (stats.length > 0) {
      ctx.out("");
      printTable(
        ctx,
        ["provider", "queries", "calls", "found", "new", "already seen", "unnamed", "status"],
        discoveryRows(stats),
      );
      for (const note of discoveryNotes(stats)) ctx.out(note);
      for (const stat of stats) {
        if (stat.queries < stat.plannedQueries) {
          ctx.out(`  ${stat.provider}: --max-queries ${maxQueries}: ${stat.queries} of ${stat.plannedQueries} planned queries`);
        }
        if (stat.plannedQueries === 0) ctx.out(`  ${stat.provider}: no queries for it yet (text queries come in Phase 3)`);
        if (stat.budgetStop !== undefined) ctx.out(`  ${stat.provider} stopped: ${stat.budgetStop}`);
        if (stat.error !== undefined) ctx.out(`  ${stat.provider} failed: ${stat.error}`);
      }
    }

    const namedCount = inserted.filter(sampled).length;
    if (namedCount > 0) {
      ctx.out("");
      ctx.out(`New named sightings (${Math.min(SAMPLE_SIZE, namedCount)} of ${namedCount}):`);
      printTable(ctx, ["name", "address"], sampleRows(inserted));
    }

    // Merge step, part 1: which unmerged sightings of this place may become prospects.
    const countryCode = countryCodeOf(config.markets, place);
    const terms = applicableTerms(listChainExclusions(db), countryCode);
    const placeKeys = [...new Set(bboxAreas(config.places, place).map((area) => area.place.key))];
    const { decisions, summary } = filterSightings(db, placeKeys, terms, mapsNames);
    ctx.out("");
    ctx.out(
      `Merge step: ${summary.sightings} unmerged sightings, ` +
        `${terms.length} active chain terms (GLOBAL${countryCode ? ` + ${countryCode}` : ""})`,
    );
    printTable(ctx, ["outcome", "sightings"], filterRows(summary));
    for (const line of filterDetails(summary)) ctx.out(line);
    const termDrops = termDropRows(decisions);
    if (options.verbose && termDrops.length > 0) {
      ctx.out("");
      ctx.out(`Dropped by a chain term (${termDrops.length}):`);
      printTable(ctx, ["name", "term", "match type"], termDrops);
    }

    // Merge step, part 2: one business per shop.
    const resolved = resolveSightings(db, {
      runId: run.id,
      placeKeys,
      places: config.places,
      config: config.app.resolve,
      decisions,
      mapsNames,
    });
    ctx.out("");
    ctx.out(`Resolve: ${resolved.considered} candidate sightings not yet linked to a business`);
    printTable(ctx, ["result", "count"], resolveRows(resolved));
    if (options.verbose && resolved.possibleMatches.length > 0) {
      ctx.out("");
      ctx.out(`Possible matches, not merged (${resolved.possibleMatches.length}):`);
      printTable(ctx, ["name", "name", "why not merged"], possibleRows(resolved.possibleMatches));
    }

    const total = (pick: (stat: ProviderStats) => number) => stats.reduce((sum, stat) => sum + pick(stat), 0);
    const found = total((stat) => stat.found);
    const alreadySeen = total((stat) => stat.alreadySeen);
    finishRun(db, run.id, {
      areas: areas.length,
      providers: stats,
      skipped,
      sightings: found,
      newSightings: inserted.length,
      alreadySeen,
      unnamed: total((stat) => stat.unnamed),
      expiredCoordinates,
      filter: summary,
      resolve: resolved,
      newBusinesses: resolved.businessesCreated,
    });
    ctx.out("");
    ctx.out(
      `Run #${run.id} finished: ${found} sightings, ${inserted.length} new, ${alreadySeen} already seen; ` +
        `${resolved.businessesCreated} new businesses, ${resolved.merges} merges.`,
    );
  });
}

export function runPlaces(ctx: CliContext, options: { type?: PlaceType }): void {
  const { places } = loadConfig(ctx.configDir);
  printTable(ctx, ["key", "name", "type", "country", "neighbourhoods", "aliases"], placeRows(places, options.type));
}

export function runConfig(ctx: CliContext): void {
  const config = loadConfig(ctx.configDir);
  const dir = relative(process.cwd(), ctx.configDir ?? CONFIG_DIR) || ".";
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  ctx.out(
    `Config OK (${dir}/): app.json, places.json (${count(config.places.length, "place")}), ` +
      `markets.json (${count(config.markets.length, "market")}), anazvara-profile.json`,
  );
  ctx.out(`Database: ${databasePath(ctx.env)}`);
  const { places, providers } = config.app;
  ctx.out(`Places Text Search: tier ${places.tier}, ${providers.places.costPerCallUsd} USD per request`);
  ctx.out("");
  printTable(ctx, ["provider", "active", "reason"], providerRows(providerStatuses(config.app, ctx.env)));
}

export function runBudget(ctx: CliContext): void {
  const config = loadConfig(ctx.configDir);
  withDb(ctx, (db) => {
    const guard = new BudgetGuard(db, config.app.providers);
    printTable(ctx, ["provider", "today", "month", "month USD"], budgetRows(guard));
  });
}

export function runMigrate(ctx: CliContext): void {
  const path = databasePath(ctx.env);
  const existed = path === ":memory:" || existsSync(path);
  withDb(ctx, (db) => {
    const { count } = db.$client.prepare("select count(*) as count from __drizzle_migrations").get() as {
      count: number;
    };
    ctx.out(`${existed ? "Database" : "Created database"}: ${path}`);
    ctx.out(`Migrations applied: ${count} (up to date)`);
  });
}

/** Upserts the rows of config/chain-exclusions.csv into chain_exclusions and returns the line to print. */
export function seedChains(db: Db, terms: ChainCsvRow[]): string {
  const { inserted, updated } = seedChainExclusions(db, terms);
  const active = terms.filter((term) => term.active).length;
  return `Chain exclusions: ${terms.length} terms from ${CHAIN_CSV} (${active} active; ${inserted} new, ${updated} updated)`;
}

export function runSeed(ctx: CliContext): void {
  const terms = loadChainExclusions(ctx.configDir);
  withDb(ctx, (db) => ctx.out(seedChains(db, terms)));
}

export interface ExportOsmOptions {
  location: string;
  /** Output file; defaults to output/<place>-osm.json at the repo root. */
  out?: string;
}

/** Writes the OSM shops of one place to a JSON file for the Nuxt viewer. No network, no Places data. */
export function runExportOsm(ctx: CliContext, options: ExportOsmOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const target = resolveFromRoot(options.out ?? `output/${place.key}-osm.json`);
  withDb(ctx, (db) => {
    const shops = osmShopsForExport(db, place.key);
    writeJsonFile(target, shops);
    ctx.out(`Wrote ${shops.length} OSM shops to ${relative(process.cwd(), target)}`);
  });
}

/**
 * Writes anonymous Places points (place id, coordinates, Maps link) for local viewing only.
 * Coordinates are deleted after 30 days (main spec 7.1); Google's terms probably do not allow
 * showing them on a non-Google map, so the file must not be published.
 */
export function runExportPlaces(ctx: CliContext, options: ExportOsmOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const target = resolveFromRoot(options.out ?? `output/${place.key}-places-points.json`);
  withDb(ctx, (db) => {
    const points = placesPointsForExport(db, place.key);
    writeJsonFile(target, points);
    ctx.out(`Wrote ${points.length} Places points to ${relative(process.cwd(), target)}`);
    ctx.out("Local use only: do not publish or commit this file. Coordinates expire after 30 days.");
  });
}

/**
 * Writes the shops of one place to a CSV for outreach: the contact fields we know, plus address, Maps
 * link and an empty follow-up column. No network, no Places data except the Maps link (main spec 7.1).
 */
export function runExportOutreach(ctx: CliContext, options: ExportOsmOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const target = resolveFromRoot(options.out ?? `output/${place.key}-outreach.csv`);
  withDb(ctx, (db) => {
    const rows = outreachRowsForExport(db, place.key, place.name);
    writeCsvFile(target, rows);
    ctx.out(`Wrote ${rows.length} shops to ${relative(process.cwd(), target)}`);
    ctx.out(`${countWithContact(rows)} of them have an Instagram, email, phone or website.`);
  });
}

export interface QualifyOptions {
  location: string;
  limit?: string;
  business?: string;
}

const DEFAULT_OLLAMA_HOST = "http://localhost:11434";

function wholeNumber(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value.trim()) || Number(value) < 1) throw new UserError(`${flag} must be a whole number of at least 1, got "${value}"`);
  return Number(value);
}

/** Asks Ollama about the site text of each shop and prints the facts with their quotes. */
export async function runQualify(ctx: CliContext, options: QualifyOptions): Promise<void> {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const model = ctx.env.OLLAMA_MODEL?.trim() ?? "";
  if (model === "" && ctx.ollamaChat === undefined) throw new UserError("OLLAMA_MODEL is empty. Set it in .env (e.g. qwen3.5:9b).");
  const chat =
    ctx.ollamaChat ??
    createOllamaChat({
      host: ctx.env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_HOST,
      model,
      temperature: config.app.llm.temperature,
      timeoutMs: config.app.llm.timeoutMs,
    });
  const limit = wholeNumber(options.limit, "--limit");
  const businessId = wholeNumber(options.business, "--business");
  await withDbAsync(ctx, async (db) => {
    const results = await qualifyBusinesses(db, {
      placeKey: place.key,
      model: model || "fake",
      chat,
      ...(limit === undefined ? {} : { limit }),
      ...(businessId === undefined ? {} : { businessId }),
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    });
    const count = (outcome: string) => results.filter((result) => result.outcome === outcome).length;
    ctx.out(
      `${results.length} shops: ${count("asked")} asked, ${count("cached")} already answered, ${count("not asked")} not asked (over --limit), ${count("no text")} without site text, ${count("failed")} failed`,
    );
    for (const result of results) {
      if (result.outcome === "no text" || result.outcome === "not asked") continue;
      if (result.qualification === undefined) {
        ctx.out(`\n#${result.businessId} ${result.name}: ${result.outcome}${result.error === undefined ? "" : ` (${result.error})`}`);
        continue;
      }
      const { facts, textSufficient, downgraded } = result.qualification;
      ctx.out(`\n#${result.businessId} ${result.name} (${result.outcome})${textSufficient ? "" : " - text too short, nothing judged"}`);
      for (const name of FACT_NAMES) {
        const fact = facts[name];
        ctx.out(`  ${name}: ${fact.answer}${fact.quote === "" ? "" : ` - "${fact.quote}"`}`);
      }
      if (downgraded.length > 0) ctx.out(`  quote not found in the text, so unknown: ${downgraded.join(", ")}`);
    }
    // Keep the saved scores in step with the new answers (same step as the `score` command).
    ctx.out(`\n${scoreSummaryLine(scoreOnePlace(db, config, place))}`);
  });
}

type CommandConfig = ReturnType<typeof loadConfig>;
type CommandPlace = ReturnType<typeof resolvePlace>;

function scoreOnePlace(db: Db, config: CommandConfig, place: CommandPlace): ScoreSummary {
  return scoreBusinesses(db, {
    placeKey: place.key,
    scoring: config.app.scoring,
    chainTerms: applicableTerms(listChainExclusions(db), countryCodeOf(config.markets, place)),
  });
}

/** A warning for the person when the scores saved in the database no longer match today's rules; empty when they do. */
export function staleScoreWarning(check: ScoreCheck, location: string): string[] {
  if (check.neverScored === 0 && check.outOfDate === 0) return [];
  const parts = [
    ...(check.outOfDate > 0 ? [`${check.outOfDate} are out of date`] : []),
    ...(check.neverScored > 0 ? [`${check.neverScored} were never scored`] : []),
  ];
  return [`Warning: of ${check.shops} shops, ${parts.join(" and ")} in the database (this CSV is up to date, the database is not). Run: pnpm cli score --location ${location}`];
}

function scoreSummaryLine(summary: ScoreSummary): string {
  return `Scores saved for ${summary.shops} shops: A ${summary.high}, B ${summary.medium}, C ${summary.low}, to check by hand ${summary.review}, excluded ${summary.excluded}`;
}

export interface ScoreCommandOptions {
  location: string;
}

/** Recalculates and saves score, fit, reason, flags and decision for every shop of a place. Reads saved answers only. */
export function runScore(ctx: CliContext, options: ScoreCommandOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  withDb(ctx, (db) => {
    ctx.out(scoreSummaryLine(scoreOnePlace(db, config, place)));
  });
}

/** Writes the ranked CSV: tiers A, B, C by score, then shops to check by hand. Reads saved answers only. */
export interface EvalOptions {
  location: string;
  /** Reference file; defaults to eval/golden.json at the repo root. */
  golden?: string;
}

/** Reports how many of the golden-set reference shops are in the priority list, and where. Reads the database only. */
export function runEval(ctx: CliContext, options: EvalOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const goldenPath = resolveFromRoot(options.golden ?? "eval/golden.json");
  if (!existsSync(goldenPath)) throw new UserError(`Golden file not found: ${relative(process.cwd(), goldenPath)}`);
  const references = loadGolden(goldenPath);
  const lookAlikes = loadLookAlikes(goldenPath);
  withDb(ctx, (db) => {
    const rows = priorityRowsForExport(db, place.key, place.name, config.app.scoring, {
      chainTerms: applicableTerms(listChainExclusions(db), countryCodeOf(config.markets, place)),
    });
    for (const line of goldenLines(goldenReport(references, rows, place.key), place.key)) ctx.out(line);
    for (const line of lookAlikeLines(lookAlikeReport(lookAlikes, rows, place.key), place.key)) ctx.out(line);
  });
}

export function runExportPriorities(ctx: CliContext, options: ExportOsmOptions): void {
  const config = loadConfig(ctx.configDir);
  const place = resolvePlace(config.places, options.location);
  const target = resolveFromRoot(options.out ?? `output/${place.key}-priorities.csv`);
  withDb(ctx, (db) => {
    const leftOut: string[] = [];
    const rows = priorityRowsForExport(db, place.key, place.name, config.app.scoring, {
      chainTerms: applicableTerms(listChainExclusions(db), countryCodeOf(config.markets, place)),
      onChainLeftOut: (name, term) => leftOut.push(`${name} (${term})`),
    });
    writePriorityCsv(target, rows);
    const count = (tier: string) => rows.filter((row) => row.tier === tier).length;
    ctx.out(`Wrote ${rows.length} shops to ${relative(process.cwd(), target)}`);
    ctx.out(`A: ${count("A")}, B: ${count("B")}, C: ${count("C")}, to check by hand: ${count("To check")}`);
    ctx.out(`Left out as chains from the chain list: ${leftOut.length}${leftOut.length > 0 ? ` (${leftOut.join(", ")})` : ""}`);
    ctx.out("Shops with no way to reach them are left out too. Run `qualify` first to fill the tiers.");
    const check = checkScores(db, {
      placeKey: place.key,
      scoring: config.app.scoring,
      chainTerms: applicableTerms(listChainExclusions(db), countryCodeOf(config.markets, place)),
    });
    for (const line of staleScoreWarning(check, place.key)) ctx.out(line);
  });
}
