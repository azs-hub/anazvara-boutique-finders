import { z } from "zod";
import { fieldMaskTier, PLACES_TIERS } from "./placesTiers.js";

export const PROVIDER_NAMES = ["osm", "searxng", "places", "exa", "tavily"] as const;
export const PLACE_TYPES = ["city", "region", "country"] as const;

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be a lowercase slug");
const snakeCase = z.string().regex(/^[a-z][a-z0-9_]*$/, "must be snake_case");
const language = z.string().regex(/^[a-z]{2}$/, "must be a two-letter language code");
const currency = z.string().regex(/^[A-Z]{3}$/, "must be a three-letter currency code");
const label = z.string().trim().min(1);
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);
const positiveInt = z.number().int().positive();
const score = z.number().min(0).max(100);

/** Case and spacing are ignored when matching place names. */
export function normalizePlaceName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function repeated(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((value) => seen.size === seen.add(value).size);
}

const uniqueStrings = <T extends z.ZodType<string>>(item: T) =>
  z.array(item).refine((values) => repeated(values).length === 0, "must not contain duplicates");

// Order is [south, west, north, east].
export const bboxSchema = z
  .tuple([latitude, longitude, latitude, longitude])
  .refine(
    ([south, west, north, east]) => south < north && west < east,
    "bbox must be [south, west, north, east] with south < north and west < east",
  );

export const placeSchema = z.strictObject({
  key: slug,
  name: label,
  type: z.enum(PLACE_TYPES),
  country: label,
  bbox: bboxSchema,
  aliases: z.array(label),
  neighbourhoods: z.array(label),
  languages: uniqueStrings(language).min(1),
  currency,
});

// findPlace needs every key, name and alias to point at exactly one place.
export const placesFileSchema = z
  .strictObject({ places: z.array(placeSchema).min(1) })
  .superRefine(({ places }, ctx) => {
    const owners = new Map<string, string>();
    places.forEach((place, index) => {
      const names = new Set([place.key, place.name, ...place.aliases].map(normalizePlaceName));
      for (const name of names) {
        const owner = owners.get(name);
        if (owner !== undefined) {
          ctx.addIssue({
            code: "custom",
            message: `"${name}" is used by both ${owner} and ${place.key}`,
            path: ["places", index],
          });
        }
        owners.set(name, place.key);
      }
    });
  });

const queryFamilySchema = z.strictObject({
  // Sampled families run on a few areas only, not as a full sweep of every area.
  sampled: z.boolean(),
  terms: z.array(label).min(1),
});

export const marketSchema = z
  .strictObject({
    key: slug,
    name: label,
    countries: uniqueStrings(label).min(1),
    // Country name (as in places.json) → ISO 3166-1 alpha-2 code, e.g. "India" → "IN".
    // Chain exclusion terms are scoped by this code.
    countryCodes: z.record(label, z.string().regex(/^[A-Z]{2}$/, "must be a two-letter country code")),
    currency,
    signals: uniqueStrings(snakeCase).min(1),
    // Language code → family name → terms. A location is appended to each term.
    queryVocabulary: z
      .record(language, z.record(snakeCase, queryFamilySchema))
      .refine((vocabulary) => Object.keys(vocabulary).length > 0, "needs at least one language"),
    // Store-type wording for Google Places Text Search, per language: sent as
    // "<wording> in <neighbourhood>, <place>". Optional: a market without it gets no Places queries.
    placesWording: z.record(language, uniqueStrings(label).min(1)).optional(),
  })
  .refine(
    ({ countries, countryCodes }) =>
      countries.length === Object.keys(countryCodes).length && countries.every((country) => country in countryCodes),
    { message: "countryCodes must have exactly one code per entry in countries", path: ["countryCodes"] },
  );

export const marketsFileSchema = z
  .strictObject({ markets: z.array(marketSchema).min(1) })
  .refine(
    ({ markets }) => repeated(markets.map((market) => market.key)).length === 0,
    "market keys must be unique",
  );

const priceBound = z.union([z.number().positive(), z.literal("TODO")]);

const priceBandSchema = z
  .strictObject({ currency, min: priceBound, max: priceBound })
  .refine(
    ({ min, max }) => typeof min !== "number" || typeof max !== "number" || min <= max,
    "min must not exceed max",
  );

export const profileSchema = z.strictObject({
  aestheticSummary: label,
  closestBrands: z.array(label),
  priceBands: z.record(slug, priceBandSchema),
});

const providerSchema = z
  .strictObject({
    enabled: z.boolean(),
    // Environment variable the provider cannot run without (API key or URL).
    requiredEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).nullable(),
    costPerCallUsd: z.number().min(0),
    dailyLimit: positiveInt,
    monthlyLimit: positiveInt,
  })
  .refine(({ dailyLimit, monthlyLimit }) => dailyLimit <= monthlyLimit, "dailyLimit must not exceed monthlyLimit")
  .refine(
    ({ costPerCallUsd, requiredEnv }) => costPerCallUsd === 0 || requiredEnv !== null,
    "a paid provider must name the API key it requires in requiredEnv",
  );

const CRITERIA = ["women", "multiBrand", "independent", "aesthetic", "price", "craftNaturalSustainable", "contact"] as const;

const weightsSchema = z
  .strictObject({
    women: z.number().min(0),
    multiBrand: z.number().min(0),
    independent: z.number().min(0),
    aesthetic: z.number().min(0),
    price: z.number().min(0),
    craftNaturalSustainable: z.number().min(0),
    contact: z.number().min(0),
  })
  .refine(
    (weights) => Object.values(weights).reduce((sum, weight) => sum + weight, 0) === 100,
    "scoring weights must add up to 100",
  );

const unitInterval = z.number().min(0).max(1);

export const appSchema = z.strictObject({
  providers: z.record(z.enum(PROVIDER_NAMES), providerSchema),
  fetch: z.strictObject({
    userAgent: label,
    respectRobots: z.literal(true),
    minDelayPerHostMs: z.number().int().min(1000),
    timeoutMs: positiveInt,
    maxBytes: positiveInt,
    maxPagesPerSite: positiveInt,
  }),
  // SearXNG forwards each search to public engines (Brave, DuckDuckGo...) that refuse a fast sender
  // ("too many requests"). Least time between two searches, in milliseconds.
  siteSearch: z.strictObject({
    minDelayMs: z.number().int().min(1000),
  }),
  // OpenStreetMap Overpass. The User-Agent is fetch.userAgent (OSM usage policy asks for one).
  osm: z.strictObject({
    overpassUrl: z.url(),
    // Values of the OSM `shop` tag to collect. Nothing else is filtered: later stages decide.
    shopValues: uniqueStrings(z.string().regex(/^[a-z_]+$/, "must be an OSM tag value")).min(1),
    // Also sent to Overpass as the query's [timeout:…], in seconds.
    timeoutMs: z.number().int().min(1000),
    // Wait before the one retry after a 429 or 504 that has no Retry-After header.
    retryDelayMs: z.number().int().min(0),
  }),
  // Google Places API (New), Text Search. The wording sent per neighbourhood is per market and
  // language in markets.json (placesWording). Off unless providers.places.enabled and the key is set.
  places: z.strictObject({
    endpoint: z.url(),
    // Fields asked for. Google bills the highest tier among them (see placesTiers.ts):
    // id + displayName + location is Pro, adding websiteUri makes it Enterprise.
    fieldMask: uniqueStrings(z.string().regex(/^(places\.[a-zA-Z]+|nextPageToken)$/, "must be a Places field")).min(1),
    // The tier the field mask is billed at, written out so a change of tier is a visible
    // decision. Loading fails if the field mask needs another tier.
    tier: z.enum(PLACES_TIERS),
    // Price per request for each tier (USD, Google's list price). providers.places.costPerCallUsd
    // must equal the price of the declared tier.
    tierCostsUsd: z.strictObject({ idsOnly: z.number().min(0), pro: z.number().min(0), enterprise: z.number().min(0) }),
    // Results per page (Google allows 1 to 20) and pages per query (Google returns at most 60 results).
    pageSize: z.number().int().min(1).max(20),
    maxPagesPerQuery: z.number().int().min(1).max(3),
    timeoutMs: positiveInt,
    // Wait before the one retry after a 429 or 503 that has no Retry-After header.
    retryDelayMs: z.number().int().min(0),
    // Coordinates from Places may be cached for at most 30 days (main spec 7.1).
    coordinateTtlDays: z.number().int().min(1).max(30),
  }),
  // Matching sightings into businesses (merge step, part 2).
  resolve: z
    .strictObject({
      // Similar name AND within this distance (or the same address) is a MEDIUM match.
      maxDistanceM: z.number().positive(),
      // A shared hard identifier (domain, Instagram, phone, place id) does not merge two shops
      // whose locations are further apart than this: they are logged as branches instead.
      maxBranchDistanceM: z.number().positive(),
      // Name similarity is 1 - edit distance / longer length, on the normalized names with spaces
      // removed. A MEDIUM merge needs at least mergeNameSimilarity (near-identical names); from
      // possibleNameSimilarity on, a pair is only logged as a possible match.
      mergeNameSimilarity: unitInterval,
      possibleNameSimilarity: unitInterval,
      // Phones are compared on their last this-many digits, so "+91 98220 12345" and
      // "098220 12345" are equal. Shorter phones are ignored (too short to identify a shop).
      phoneMatchDigits: z.number().int().min(6),
      // Hosts that are not a shop's own website (social networks, link pages). A website on
      // one of these, or a subdomain of one, is not used as a domain to match on.
      sharedDomains: uniqueStrings(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "must be a lowercase host name")),
    })
    .refine(({ maxDistanceM, maxBranchDistanceM }) => maxDistanceM < maxBranchDistanceM, {
      message: "maxDistanceM must be less than maxBranchDistanceM",
    })
    .refine(({ mergeNameSimilarity, possibleNameSimilarity }) => possibleNameSimilarity <= mergeNameSimilarity, {
      message: "possibleNameSimilarity must not exceed mergeNameSimilarity",
    }),
  // The model and host come from OLLAMA_MODEL and OLLAMA_HOST in .env.
  llm: z.strictObject({
    provider: z.literal("ollama"),
    temperature: z.number().min(0),
    maxRetries: z.number().int().min(0),
    maxInputTokens: positiveInt,
    timeoutMs: positiveInt,
  }),
  scoring: z.strictObject({
    weights: weightsSchema,
    signalCredit: z.strictObject({ yes: unitInterval, unknown: unitInterval, no: unitInterval }),
    // Criteria where "unknown" earns no points: no proof, no credit (e.g. multiBrand).
    proofRequired: z.array(z.enum(CRITERIA)),
    // Criteria that must be "yes" for fit high: a shop without them stays at medium at best.
    highRequires: z.array(z.enum(CRITERIA)),
    thresholds: z.strictObject({
      priority: z
        .strictObject({ top: score, high: score, medium: score, mediumStoreUnknown: score })
        .refine(({ top, high, medium }) => top > high && high > medium, "needs top > high > medium"),
      fit: z
        .strictObject({ high: score, medium: score })
        .refine(({ high, medium }) => high > medium, "needs high > medium"),
      priceMatchTolerance: z.number().min(0),
    }),
  }),
}).superRefine(({ places, providers }, ctx) => {
  const mask = fieldMaskTier(places.fieldMask);
  if ("unknownFields" in mask) {
    ctx.addIssue({
      code: "custom",
      path: ["places", "fieldMask"],
      message: `no known billing tier for ${mask.unknownFields.join(", ")}: add it to placesTiers.ts first`,
    });
  } else if (mask.tier !== places.tier) {
    ctx.addIssue({
      code: "custom",
      path: ["places", "tier"],
      message: `the field mask is billed at tier "${mask.tier}", not "${places.tier}"`,
    });
  }
  const price = places.tierCostsUsd[places.tier];
  if (providers.places && providers.places.costPerCallUsd !== price) {
    ctx.addIssue({
      code: "custom",
      path: ["providers", "places", "costPerCallUsd"],
      message: `must be ${price}, the price of tier "${places.tier}" in places.tierCostsUsd`,
    });
  }
});

export type Place = z.infer<typeof placeSchema>;
export type PlaceType = (typeof PLACE_TYPES)[number];
export type Market = z.infer<typeof marketSchema>;
export type AnazvaraProfile = z.infer<typeof profileSchema>;
export type AppConfig = z.infer<typeof appSchema>;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export interface Config {
  app: AppConfig;
  places: Place[];
  markets: Market[];
  profile: AnazvaraProfile;
}
