import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { BudgetExceededError } from "../../src/providers/budget.js";
import {
  createSiteSearch,
  MAX_HITS,
  parseSearxngResults,
  unresponsiveEngines,
  SiteSearchError,
  type SiteSearchOptions,
} from "../../src/enrich/siteSearch.js";

// Written by hand in the shape SearXNG documents; replace it with a real answer when you can:
// curl -s "http://localhost:8888/search?q=<shop>&format=json" > apps/scraper/test/fixtures/searxng-results.json
const ANSWER = JSON.parse(
  readFileSync(new URL("../fixtures/searxng-results.json", import.meta.url), "utf8"),
) as unknown;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(handler: (url: URL) => Response) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const fn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? new URL(input.url) : new URL(input);
    calls.push({ url, init });
    return Promise.resolve(handler(url));
  }) as typeof fetch;
  return { fetch: fn, calls };
}

function setup(overrides: Partial<SiteSearchOptions> = {}, handler: (url: URL) => Response = () => json(ANSWER)) {
  const web = fakeFetch(handler);
  const events: string[] = [];
  const search = createSiteSearch({
    baseUrl: "http://localhost:8888",
    userAgent: "StockistFinderTest/1.0",
    timeoutMs: 5000,
    minDelayMs: 1000,
    reserve: () => events.push("reserve"),
    sleep: () => Promise.resolve(),
    ...overrides,
    fetch: (...args) => {
      events.push("fetch");
      return web.fetch(...args);
    },
  });
  return { search, web, events };
}

describe("parseSearxngResults", () => {
  test("keeps the usable hits up to the limit, with the SearXNG content as snippet", () => {
    const hits = parseSearxngResults(ANSWER, 3);
    expect(hits.map((hit) => hit.url)).toEqual([
      "https://sutraboutique.example/",
      "https://www.instagram.com/sutra.boutique/",
      "https://www.justdial.com/Goa/Sutra-Boutique-Assagao",
    ]);
    expect(hits[0]).toEqual({
      url: "https://sutraboutique.example/",
      title: "Sutra Boutique | Handloom and linen, Assagao, Goa",
      snippet: "Sutra Boutique is a multi-brand boutique in Assagao, Goa, with handloom, linen and block print clothing.",
    });
  });

  test("looks at up to MAX_HITS results by default, skipping the ones without a web address", () => {
    const hits = parseSearxngResults(ANSWER);
    expect(hits.length).toBeGreaterThan(3);
    expect(hits.length).toBeLessThanOrEqual(MAX_HITS);
    expect(hits.every((hit) => hit.url.startsWith("http"))).toBe(true);
  });

  test("returns nothing for an answer that is not a result list", () => {
    expect(parseSearxngResults(null)).toEqual([]);
    expect(parseSearxngResults({ results: "no" })).toEqual([]);
    expect(parseSearxngResults({})).toEqual([]);
  });
});

describe("createSiteSearch", () => {
  test("reserves the budget before sending the request", async () => {
    const { search, events } = setup();
    await search("Sutra Boutique Assagao");
    expect(events).toEqual(["reserve", "fetch"]);
  });

  test("asks the JSON endpoint with the query and an identifiable User-Agent", async () => {
    const { search, web } = setup();
    await search("Sutra Boutique Assagao");

    const { url, init } = web.calls[0]!;
    expect(url.origin + url.pathname).toBe("http://localhost:8888/search");
    expect(url.searchParams.get("q")).toBe("Sutra Boutique Assagao");
    expect(url.searchParams.get("format")).toBe("json");
    expect((init?.headers as Record<string, string>)["User-Agent"]).toBe("StockistFinderTest/1.0");
  });

  test("sends nothing when the budget refuses", async () => {
    const refusal = new BudgetExceededError("searxng", "daily", 1000, 1000);
    const { search, web } = setup({
      reserve: () => {
        throw refusal;
      },
    });
    await expect(search("anything")).rejects.toBe(refusal);
    expect(web.calls).toHaveLength(0);
  });

  test("pauses between two searches so they are at least minDelayMs apart", async () => {
    const waits: number[] = [];
    let clock = 10_000;
    const { search } = setup({
      now: () => clock,
      sleep: (ms) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    await search("first");
    clock += 300;
    await search("second");
    expect(waits).toEqual([700]);
  });

  test("fails with a clear error, without the query, on an HTTP error", async () => {
    const { search } = setup({}, () => json({}, 429));
    const failure = await search("Secret Shop Name").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SiteSearchError);
    expect((failure as Error).message).toBe("SearXNG answered HTTP 429");
  });

  test("explains the likely cause when the answer is not JSON", async () => {
    const { search } = setup({}, () => new Response("<html>nope</html>", { status: 200 }));
    await expect(search("x")).rejects.toThrow(/json format enabled/);
  });

  test("rejects a SEARXNG_URL that is not an http(s) URL, before reserving", async () => {
    const { search, events } = setup({ baseUrl: "not a url" });
    await expect(search("x")).rejects.toBeInstanceOf(SiteSearchError);
    expect(events).toEqual([]);
  });
});

describe("engines that refuse us", () => {
  const refusing = { results: [], unresponsive_engines: [["brave", "too many requests"], ["duckduckgo", "timeout"]] };

  test("unresponsiveEngines lists the engines and why, nothing else", () => {
    expect(unresponsiveEngines(refusing)).toEqual(["brave: too many requests", "duckduckgo: timeout"]);
    expect(unresponsiveEngines({ results: [] })).toEqual([]);
    expect(unresponsiveEngines(null)).toEqual([]);
  });

  test("an empty answer from refusing engines is an error, so the run can stop instead of counting misses", async () => {
    const { search } = setup({}, () => json(refusing));

    await expect(search("Secret Shop Goa")).rejects.toThrow("SearXNG engines unavailable: brave: too many requests, duckduckgo: timeout");
    await expect(search("Secret Shop Goa")).rejects.not.toThrow(/Secret Shop/);
  });

  test("results found while some engine refused are kept", async () => {
    const answer = { ...refusing, results: [{ url: "https://a.example/", title: "A", content: "x" }] };
    const { search } = setup({}, () => json(answer));

    await expect(search("a")).resolves.toHaveLength(1);
  });
});
