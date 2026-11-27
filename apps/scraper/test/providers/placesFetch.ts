import { readFileSync } from "node:fs";
import { loadConfig } from "@anazvara/shared";
import { createPlacesProvider, wordingFor, type PlacesOptions } from "../../src/providers/places.js";
import type { Provider } from "../../src/providers/types.js";

const read = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");

/** Hand-written Text Search (New) responses (see fixtures/README-places.md). */
export const PAGE_1 = read("places-mapusa-page1.json");
export const PAGE_2 = read("places-mapusa-page2.json");
export const ERROR_429 = read("places-error-429.json");

export const TEST_KEY = "test-key-never-logged";

export interface TestPlaces {
  provider: Provider;
  waits: number[];
}

/** A Places provider with the real config, a test key, and sleeping that only records the wait. */
export function testPlaces(fetchFn: typeof fetch, options: Partial<PlacesOptions> = {}): TestPlaces {
  const config = loadConfig();
  const waits: number[] = [];
  const provider = createPlacesProvider({
    ...config.app.places,
    apiKey: TEST_KEY,
    userAgent: "TestAgent/1.0",
    wordingFor: (place) => wordingFor(config.markets, place),
    regionCodeFor: () => "in",
    fetch: fetchFn,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    ...options,
  });
  return { provider, waits };
}
