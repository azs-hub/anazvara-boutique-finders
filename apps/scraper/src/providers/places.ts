import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Config, Market, Place, SearchArea } from "@anazvara/shared";
import { retryAfterMs } from "./osm.js";
import type { ProviderFactory } from "./registry.js";
import type { Provider, ProviderContext, ProviderQuery, Sighting } from "./types.js";

/**
 * Google Places API (New), Text Search: one request per neighbourhood x
 * store-type wording, official API only. Returns sightings with the place id,
 * a Maps URL, coordinates, the Maps name and the shop's website. Name and
 * website are for this run only (chain check, matching, reading the shop's own
 * site in memory): saveSightings never stores them, nor any other Places
 * content (main spec 7.1). Never log the website either.
 */

export interface PlacesOptions {
  endpoint: string;
  apiKey: string;
  fieldMask: readonly string[];
  pageSize: number;
  maxPagesPerQuery: number;
  timeoutMs: number;
  retryDelayMs: number;
  userAgent: string;
  /** Store-type wording for a place (from its market and languages). */
  wordingFor: (place: Place) => readonly string[];
  /** Two-letter region code for a place, e.g. "in". */
  regionCodeFor: (place: Place) => string | undefined;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

const placeSchema = z.object({
  id: z.string().min(1),
  displayName: z.object({ text: z.string() }).optional(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
  websiteUri: z.string().optional(),
});
const responseSchema = z.object({ places: z.array(placeSchema).optional(), nextPageToken: z.string().optional() });
const errorSchema = z.object({ error: z.object({ message: z.string().optional(), status: z.string().optional() }) });

export type PlacesPlace = z.infer<typeof placeSchema>;

// Too many requests, or the service briefly unavailable.
const RETRY_STATUSES: ReadonlySet<number> = new Set([429, 503]);

export class PlacesError extends Error {
  override name = "PlacesError";
}

/**
 * A Maps URL for a place id (Maps URLs, search action). `query` is required by
 * the format; the place id is used there too, so the stored URL holds no name.
 */
export function mapsUrl(placeId: string): string {
  const id = encodeURIComponent(placeId);
  return `https://www.google.com/maps/search/?api=1&query=${id}&query_place_id=${id}`;
}

/** One Text Search query per neighbourhood (or the place itself if it has none) and wording. */
export function planPlacesQueries(areas: readonly SearchArea[], wordingFor: (place: Place) => readonly string[]): ProviderQuery[] {
  return areas.flatMap((area) => {
    const place = area.place;
    const wording = wordingFor(place);
    const spots = place.neighbourhoods.length > 0 ? place.neighbourhoods.map((n) => `${n}, ${place.name}`) : [place.name];
    return spots.flatMap((spot) => wording.map((words): ProviderQuery => ({ kind: "text", text: `${words} in ${spot}`, area })));
  });
}

/** The request body for one page. Every page repeats the same body plus the page token. */
export function requestBody(query: Extract<ProviderQuery, { kind: "text" }>, options: Pick<PlacesOptions, "pageSize" | "regionCodeFor">, pageToken?: string) {
  const place = query.area.place;
  const [south, west, north, east] = place.bbox;
  const regionCode = options.regionCodeFor(place);
  return {
    textQuery: query.text,
    pageSize: options.pageSize,
    languageCode: place.languages[0] ?? "en",
    ...(regionCode && { regionCode }),
    // Bias, not restriction: the text names the neighbourhood already.
    locationBias: { rectangle: { low: { latitude: south, longitude: west }, high: { latitude: north, longitude: east } } },
    ...(pageToken && { pageToken }),
  };
}

/** A sighting from one result. Name and website ride along in memory only (see saveSightings). */
export function toSighting(place: PlacesPlace, placeKey: string, query: string): Sighting {
  const name = place.displayName?.text.trim();
  const website = place.websiteUri?.trim();
  return {
    source: "places",
    externalId: place.id,
    placeKey,
    query,
    url: mapsUrl(place.id),
    ...(name && { name }),
    ...(website && { website }),
    ...(place.location && { lat: place.location.latitude, lng: place.location.longitude }),
    raw: {},
  };
}

const abortableSleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });

export function createPlacesProvider(options: PlacesOptions): Provider {
  const fetchFn = options.fetch ?? fetch;
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  // One request at a time, even if a caller searches in parallel.
  let queue: Promise<unknown> = Promise.resolve();

  function post(body: unknown, ctx: ProviderContext): Promise<Response> {
    const timeout = AbortSignal.timeout(options.timeoutMs);
    return fetchFn(options.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": options.userAgent,
        // The key travels in a header only: never in the URL, never in an error message.
        "X-Goog-Api-Key": options.apiKey,
        "X-Goog-FieldMask": options.fieldMask.join(","),
      },
      body: JSON.stringify(body),
      signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
    });
  }

  async function fetchPage(body: unknown, ctx: ProviderContext) {
    let response = await post(body, ctx);
    if (RETRY_STATUSES.has(response.status)) {
      const wait = retryAfterMs(response.headers.get("retry-after"), options.retryDelayMs, now());
      await response.body?.cancel();
      // The retry is a second billable request.
      ctx.reserve(1);
      await sleep(wait, ctx.signal);
      response = await post(body, ctx);
    }
    if (!response.ok) {
      const text = await response.text();
      const parsed = errorSchema.safeParse(safeJson(text));
      const detail = parsed.success ? [parsed.data.error.status, parsed.data.error.message].filter(Boolean).join(": ") : text.slice(0, 200).trim();
      throw new PlacesError(`Places returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new PlacesError(`Unexpected Places response: ${z.prettifyError(parsed.error)}`);
    return parsed.data;
  }

  return {
    name: "places",
    supports: ["text"],
    estimateCalls: () => 1,
    planQueries: (areas) => planPlacesQueries(areas, options.wordingFor),
    search(query, ctx) {
      const run = async () => {
        if (query.kind !== "text") throw new Error(`places does not support ${query.kind} queries`);
        ctx.signal?.throwIfAborted();
        const sightings: Sighting[] = [];
        let pageToken: string | undefined;
        for (let page = 1; page <= options.maxPagesPerQuery; page++) {
          // The first page was reserved by the budget guard; every further page is a request of its own.
          if (page > 1) ctx.reserve(1);
          const data = await fetchPage(requestBody(query, options, pageToken), ctx);
          for (const place of data.places ?? []) sightings.push(toSighting(place, query.area.place.key, query.text));
          pageToken = data.nextPageToken;
          if (!pageToken) break;
        }
        return { sightings, unnamed: sightings.filter((sighting) => sighting.name === undefined).length };
      };
      const result = queue.then(run, run);
      queue = result.catch(() => undefined);
      return result;
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const marketOf = (markets: readonly Market[], place: Place) => markets.find((market) => market.countries.includes(place.country));

/** Wording for a place: its market's placesWording in each of the place's languages. */
export function wordingFor(markets: readonly Market[], place: Place): string[] {
  const wording = marketOf(markets, place)?.placesWording ?? {};
  return [...new Set(place.languages.flatMap((language) => wording[language] ?? []))];
}

export const placesFactory: ProviderFactory = (config: Config, env) => {
  const keyName = config.app.providers.places.requiredEnv ?? "GOOGLE_PLACES_API_KEY";
  const apiKey = env[keyName]?.trim();
  // buildProviders only calls this when the key is set; this guards direct use.
  if (!apiKey) throw new Error(`${keyName} is not set`);
  return createPlacesProvider({
    ...config.app.places,
    apiKey,
    userAgent: config.app.fetch.userAgent,
    wordingFor: (place) => wordingFor(config.markets, place),
    regionCodeFor: (place) => marketOf(config.markets, place)?.countryCodes[place.country]?.toLowerCase(),
  });
};
