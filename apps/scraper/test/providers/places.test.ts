import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, startRun, type Db } from "@anazvara/database";
import { bboxAreas, findPlace, loadConfig, type Place } from "@anazvara/shared";
import { discover } from "../../src/discover/discover.js";
import { BudgetGuard, withBudget } from "../../src/providers/budget.js";
import { mapsUrl, planPlacesQueries, PlacesError, requestBody, toSighting, wordingFor } from "../../src/providers/places.js";
import type { ProviderContext, ProviderQuery } from "../../src/providers/types.js";
import { fakeProvider } from "./fake.js";
import { fakeFetch, json } from "./overpass.js";
import { ERROR_429, PAGE_1, PAGE_2, TEST_KEY, testPlaces } from "./placesFetch.js";

const config = loadConfig();
const goa = findPlace(config.places, "goa") as Place;
const [goaArea] = bboxAreas(config.places, goa);
const query: Extract<ProviderQuery, { kind: "text" }> = { kind: "text", text: "concept store in Mapusa, Goa", area: goaArea! };
const free: ProviderContext = { reserve: () => undefined };
const bodyOf = (init: RequestInit) => JSON.parse(init.body as string) as Record<string, unknown>;

describe("planPlacesQueries", () => {
  test("one query per Goa neighbourhood and wording from markets.json", () => {
    const wording = wordingFor(config.markets, goa);
    expect(wording).toEqual([
      "multi brand boutique",
      "designer boutique",
      "concept store",
      "women's clothing boutique",
      "fashion boutique",
      "designer store",
    ]);
    const queries = planPlacesQueries([goaArea!], () => wording);
    expect(queries).toHaveLength(goa.neighbourhoods.length * wording.length);
    expect(queries[0]).toEqual({ kind: "text", text: `multi brand boutique in ${goa.neighbourhoods[0]}, Goa`, area: goaArea });
  });

  test("a place without neighbourhoods is searched by its own name; no wording, no queries", () => {
    const city = { ...goa, name: "Panaji", neighbourhoods: [] };
    expect(planPlacesQueries([{ ...goaArea!, place: city }], () => ["concept store"]).map((q) => q.kind === "text" && q.text)).toEqual([
      "concept store in Panaji",
    ]);
    expect(planPlacesQueries([goaArea!], () => [])).toEqual([]);
  });
});

describe("requestBody, toSighting and mapsUrl", () => {
  test("the body biases to the place's bbox, in its language and region", () => {
    const [south, west, north, east] = goa.bbox;
    expect(requestBody(query, { pageSize: 20, regionCodeFor: () => "in" })).toEqual({
      textQuery: "concept store in Mapusa, Goa",
      pageSize: 20,
      languageCode: "en",
      regionCode: "in",
      locationBias: { rectangle: { low: { latitude: south, longitude: west }, high: { latitude: north, longitude: east } } },
    });
    expect(requestBody(query, { pageSize: 20, regionCodeFor: () => undefined }, "tok")).toMatchObject({ pageToken: "tok" });
  });

  test("a result becomes a sighting: place id, Maps URL without the name, coordinates, name in memory", () => {
    const place = { id: "ChIJabc", displayName: { text: " Kaju Tree Studio " }, location: { latitude: 15.59, longitude: 73.81 } };
    expect(toSighting(place, "goa", "q")).toEqual({
      source: "places",
      externalId: "ChIJabc",
      placeKey: "goa",
      query: "q",
      url: "https://www.google.com/maps/search/?api=1&query=ChIJabc&query_place_id=ChIJabc",
      name: "Kaju Tree Studio",
      lat: 15.59,
      lng: 73.81,
      raw: {},
    });
    expect(toSighting({ id: "ChIJx" }, "goa", "q")).not.toHaveProperty("name");
    expect(mapsUrl("a b")).toContain("query_place_id=a%20b");
  });

  test("the website (Enterprise field) rides along in memory; no website, no property", () => {
    expect(toSighting({ id: "ChIJabc", websiteUri: " https://kajutree.example/ " }, "goa", "q")).toMatchObject({
      externalId: "ChIJabc",
      website: "https://kajutree.example/",
    });
    expect(toSighting({ id: "ChIJabc" }, "goa", "q")).not.toHaveProperty("website");
    expect(toSighting({ id: "ChIJabc", websiteUri: "  " }, "goa", "q")).not.toHaveProperty("website");
  });
});

describe("Places provider", () => {
  test("sends one POST with the key and field mask in headers, never in the URL", async () => {
    const { fetch, requests } = fakeFetch(() => json(PAGE_2));
    const { provider } = testPlaces(fetch);

    const result = await provider.search(query, free);

    expect(result).toEqual({ sightings: [expect.objectContaining({ externalId: "ChIJ-hand-written-no-name" })], unnamed: 1 });
    expect(requests).toHaveLength(1);
    const { url, init } = requests[0]!;
    expect(url).toBe("https://places.googleapis.com/v1/places:searchText");
    expect(url).not.toContain(TEST_KEY);
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("x-goog-api-key")).toBe(TEST_KEY);
    expect(headers.get("x-goog-fieldmask")).toBe("places.id,places.displayName,places.location,places.websiteUri,nextPageToken");
    expect(headers.get("user-agent")).toBe("TestAgent/1.0");
    expect(bodyOf(init)).toMatchObject({ textQuery: query.text, pageSize: 20, regionCode: "in" });
  });

  test("pagination: follows nextPageToken up to maxPagesPerQuery, reserving each extra page", async () => {
    const { fetch, requests } = fakeFetch(() => json(PAGE_1), () => json(PAGE_2));
    const { provider } = testPlaces(fetch, { maxPagesPerQuery: 3 });
    const reserved: number[] = [];

    const result = await provider.search(query, { reserve: (calls) => reserved.push(calls) });

    expect(result.sightings.map((sighting) => sighting.externalId)).toEqual([
      "ChIJ-hand-written-saree-centre",
      "ChIJ-hand-written-zudio",
      "ChIJ-hand-written-kaju-tree",
      "ChIJ-hand-written-no-name",
    ]);
    expect(requests).toHaveLength(2);
    expect(reserved).toEqual([1]);
    const [first, second] = requests.map((request) => bodyOf(request.init));
    expect(first).not.toHaveProperty("pageToken");
    // Google requires every other parameter to stay the same.
    expect(second).toEqual({ ...first, pageToken: "hand-written-page-token-2" });
  });

  test("with maxPagesPerQuery 1 (the config default) the next page is not fetched", async () => {
    const { fetch, requests } = fakeFetch(() => json(PAGE_1));
    const result = await testPlaces(fetch).provider.search(query, free);
    expect(requests).toHaveLength(1);
    expect(result.sightings).toHaveLength(3);
  });

  test("a page the budget refuses is not sent", async () => {
    const { fetch, requests } = fakeFetch(() => json(PAGE_1), () => json(PAGE_2));
    const { provider } = testPlaces(fetch, { maxPagesPerQuery: 3 });
    const refuse = () => {
      throw new Error("daily limit reached");
    };
    await expect(provider.search(query, { reserve: refuse })).rejects.toThrow("daily limit reached");
    expect(requests).toHaveLength(1);
  });

  test("429 with Retry-After: waits, reserves the retry, then uses its result", async () => {
    const { fetch, requests } = fakeFetch(() => json(ERROR_429, 429, { "Retry-After": "9" }), () => json(PAGE_2));
    const { provider, waits } = testPlaces(fetch);
    const reserved: number[] = [];

    const result = await provider.search(query, { reserve: (calls) => reserved.push(calls) });

    expect(result.sightings).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(waits).toEqual([9_000]);
    expect(reserved).toEqual([1]);
  });

  test("429 twice fails with Google's message, and the key is not in it", async () => {
    const { fetch, requests } = fakeFetch(() => json(ERROR_429, 429));
    const { provider, waits } = testPlaces(fetch);

    const error = await provider.search(query, free).then(
      () => new Error("expected a failure"),
      (caught: unknown) => caught as Error,
    );

    expect(error).toBeInstanceOf(PlacesError);
    expect(error.message).toBe("Places returned HTTP 429: RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).");
    expect(error.message).not.toContain(TEST_KEY);
    expect(requests).toHaveLength(2);
    expect(waits).toEqual([30_000]);
  });

  test("other errors are not retried", async () => {
    const body = { error: { code: 400, message: "Invalid field mask", status: "INVALID_ARGUMENT" } };
    const { fetch, requests } = fakeFetch(() => json(body, 400));
    await expect(testPlaces(fetch).provider.search(query, free)).rejects.toThrow("HTTP 400: INVALID_ARGUMENT: Invalid field mask");
    expect(requests).toHaveLength(1);
  });

  test("refuses area queries", async () => {
    const { fetch } = fakeFetch(() => json(PAGE_2));
    await expect(testPlaces(fetch).provider.search({ kind: "area", area: goaArea! }, free)).rejects.toThrow(/does not support area/);
  });
});

describe("Places in discover, with the budget guard", () => {
  let db: Db;

  beforeEach(() => {
    db = openDb(":memory:");
  });

  afterEach(() => {
    db.$client.close();
  });

  test("the budget stops Places cleanly after its limit and the other providers still run", async () => {
    const limits = structuredClone(config.app.providers);
    limits.places.dailyLimit = 2;
    const guard = new BudgetGuard(db, limits);
    const { fetch, requests } = fakeFetch(() => json(PAGE_2));
    const places = withBudget(testPlaces(fetch).provider, guard);
    const osm = withBudget(fakeProvider("osm", { supports: ["area"] }), guard);
    const runId = startRun(db, { command: "find", city: "goa" }).id;

    const { stats } = await discover(db, runId, [places, osm], config.places, goa);

    expect(requests).toHaveLength(2);
    expect(stats[0]).toMatchObject({ provider: "places", queriesDone: 2, calls: 2, budgetStop: "places: daily limit reached (2 of 2 calls used)" });
    expect(stats[0]!.queries).toBe(goa.neighbourhoods.length * 6);
    expect(stats[1]).toMatchObject({ provider: "osm", queriesDone: 1 });
    expect(stats[1]).not.toHaveProperty("error");
    expect(guard.usage("places").dailyCalls).toBe(2);
  });
});
