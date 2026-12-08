import type { SearchArea, ProviderName } from "@anazvara/shared";

/** "website" is not a provider: it is what a shop's own site says, read for a Places sighting (its external id is that place id). */
export type SightingSource = ProviderName | "guide" | "website" | "manual";

/**
 * One raw find from one source, saved as is before matching. Providers only
 * collect: deciding whether a sighting is a stockist happens in later stages.
 */
export interface Sighting {
  source: SightingSource;
  /** Stable id within the source: OSM element id, place id, or normalized URL. */
  externalId: string;
  /** Key of the catalog place that was searched. */
  placeKey: string;
  query?: string;
  name?: string;
  url?: string;
  title?: string;
  snippet?: string;
  address?: string;
  lat?: number;
  lng?: number;
  phone?: string;
  website?: string;
  instagram?: string;
  raw?: unknown;
}

export type ProviderQuery =
  | { kind: "text"; text: string; area: SearchArea }
  | { kind: "area"; area: SearchArea };

export type QueryKind = ProviderQuery["kind"];

/** What a caller passes to a budgeted provider (see withBudget). */
export interface SearchContext {
  runId?: number;
  signal?: AbortSignal;
  /** Told about every reservation that succeeds, so the caller can count calls. */
  onReserve?: (calls: number) => void;
}

/** What a provider receives. withBudget builds it. */
export interface ProviderContext {
  runId?: number;
  signal?: AbortSignal;
  /**
   * Reserves `calls` more against the budget. The first request is reserved
   * already (estimateCalls); call this before each extra page or retry.
   * Throws BudgetExceededError, and then the request must not be sent.
   */
  reserve(calls: number): void;
}

export interface SearchResult {
  sightings: Sighting[];
  /** How many of `sightings` have no name. They are returned, not dropped. */
  unnamed: number;
}

interface ProviderInfo {
  readonly name: ProviderName;
  readonly supports: readonly QueryKind[];
  /** Billable calls one search will make, reserved before it starts. Defaults to 1. */
  estimateCalls?(query: ProviderQuery): number;
  /**
   * The queries for these areas, when the provider builds its own (e.g.
   * neighbourhood x wording for Places). Without it, discover sends one area
   * query per area to providers that support area queries.
   */
  planQueries?(areas: readonly SearchArea[]): ProviderQuery[];
}

export interface Provider extends ProviderInfo {
  search(query: ProviderQuery, ctx: ProviderContext): Promise<SearchResult>;
}

/** A provider wrapped by withBudget: every request it sends is reserved first. */
export interface BudgetedProvider extends ProviderInfo {
  search(query: ProviderQuery, ctx?: SearchContext): Promise<SearchResult>;
}
