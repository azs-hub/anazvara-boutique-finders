import { readFileSync } from "node:fs";
import { createPoliteFetch, type PoliteFetchOptions } from "../../src/enrich/politeFetch.js";

export const ROBOTS_SHOP = readFileSync(new URL("../fixtures/robots-shop.txt", import.meta.url), "utf8");

export const html = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
export const plain = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain" } });

export interface SiteFetch {
  fetch: typeof fetch;
  /** URLs asked for, in order. */
  requests: string[];
}

/**
 * A fake web: each URL answers with its route. An unknown URL is a 404;
 * a route that throws is a network failure.
 */
export function siteFetch(routes: Record<string, () => Response>): SiteFetch {
  const requests: string[] = [];
  const fetchFn: typeof fetch = (input) => {
    const url = input instanceof Request ? input.url : input.toString();
    requests.push(url);
    const route = routes[url];
    try {
      return Promise.resolve(route ? route() : plain("not found", 404));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  return { fetch: fetchFn, requests };
}

export interface TestClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  waits: number[];
}

/** A clock that only moves when the code sleeps, so waits are exact. */
export function testClock(start = 1_000_000): TestClock {
  let time = start;
  const waits: number[] = [];
  return {
    now: () => time,
    sleep: (ms) => {
      waits.push(ms);
      time += ms;
      return Promise.resolve();
    },
    waits,
  };
}

export const USER_AGENT = "AnazvaraStockistFinder/0.1";

export function testPoliteFetch(fetchFn: typeof fetch, clock = testClock(), options: Partial<PoliteFetchOptions> = {}) {
  return createPoliteFetch({
    userAgent: USER_AGENT,
    minDelayPerHostMs: 1000,
    timeoutMs: 15_000,
    maxBytes: 1024,
    fetch: fetchFn,
    sleep: clock.sleep,
    now: clock.now,
    ...options,
  });
}
