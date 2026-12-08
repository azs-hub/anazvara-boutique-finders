import { setTimeout as delay } from "node:timers/promises";
import { webUrl } from "./politeFetch.js";

/**
 * Looks for a shop's own website with a self-hosted SearXNG (tech spec 5.3). It only asks and
 * parses; deciding whether a hit is the shop's site is a separate step (matchesShop).
 * Every request is reserved against the budget first and sent one at a time, with a pause
 * between two requests, because SearXNG forwards each query to public search engines.
 * Error messages never contain the query: it holds a shop name.
 */

/** One search result, as SearXNG returns it (its `content` field is the text extract). */
export interface SearchHit {
  url: string;
  title: string;
  snippet: string;
}

/**
 * How many hits we keep per search. Instagram, Justdial and the like often take the first places,
 * so the shop's own site can come after them; matchesShop is strict, so a wider window is safe.
 */
export const MAX_HITS = 8;

export class SiteSearchError extends Error {
  override name = "SiteSearchError";
}

/** The first `limit` usable hits of a SearXNG JSON answer. Results without an http(s) URL are skipped. */
export function parseSearxngResults(json: unknown, limit = MAX_HITS): SearchHit[] {
  if (typeof json !== "object" || json === null) return [];
  const results = (json as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];

  const hits: SearchHit[] = [];
  for (const item of results as unknown[]) {
    if (hits.length >= limit) break;
    if (typeof item !== "object" || item === null) continue;
    const { url, title, content } = item as Record<string, unknown>;
    if (typeof url !== "string" || webUrl(url) === undefined) continue;
    hits.push({
      url,
      title: typeof title === "string" ? title : "",
      snippet: typeof content === "string" ? content : "",
    });
  }
  return hits;
}

export interface SiteSearchOptions {
  /** SEARXNG_URL, e.g. http://localhost:8888 */
  baseUrl: string;
  userAgent: string;
  timeoutMs: number;
  /** Least time between the start of two requests. */
  minDelayMs: number;
  /** Reserves one call before each request. Throws BudgetExceededError, and then nothing is sent. */
  reserve: () => void;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export type SiteSearch = (query: string, signal?: AbortSignal) => Promise<SearchHit[]>;

export function createSiteSearch(options: SiteSearchOptions): SiteSearch {
  const fetchFn = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }));
  const now = options.now ?? Date.now;
  let lastRequestAt: number | undefined;
  // One request at a time.
  let queue: Promise<unknown> = Promise.resolve();

  async function searchOne(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const base = webUrl(options.baseUrl);
    if (!base) throw new SiteSearchError("SEARXNG_URL is not an http(s) URL");
    signal?.throwIfAborted();

    // Reserve first: a request that fails afterwards still counts (over-counting is the safe side).
    options.reserve();

    const wait = lastRequestAt === undefined ? 0 : lastRequestAt + options.minDelayMs - now();
    if (wait > 0) await sleep(wait, signal);
    lastRequestAt = now();

    const url = new URL("search", base.href.endsWith("/") ? base.href : `${base.href}/`);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");

    const timeout = AbortSignal.timeout(options.timeoutMs);
    let response: Response;
    try {
      response = await fetchFn(url, {
        headers: { "User-Agent": options.userAgent, Accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new SiteSearchError(`SearXNG gave no answer within ${options.timeoutMs} ms`);
      throw new SiteSearchError(`SearXNG request failed: ${error instanceof Error ? error.name : "unknown error"}`);
    }
    if (!response.ok) throw new SiteSearchError(`SearXNG answered HTTP ${response.status}`);

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new SiteSearchError("SearXNG did not return JSON (is the json format enabled in settings.yml?)");
    }
    return parseSearxngResults(json);
  }

  return (query, signal) => {
    const run = () => searchOne(query, signal);
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}
