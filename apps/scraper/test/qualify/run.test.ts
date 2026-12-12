import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, qualifications, startRun, type Db } from "@anazvara/database";
import { saveSightings } from "../../src/discover/saveSightings.js";
import type { OllamaChat } from "../../src/enrich/ollama.js";
import { FACT_NAMES } from "../../src/qualify/facts.js";
import { qualifyBusinesses, SITE_TEXT_BUDGET, siteTextOf } from "../../src/qualify/run.js";

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

const TEXT = "Bloom is a boutique with handmade block-print dresses from small Indian designers. ".repeat(4);

/** A business with an OSM sighting and, when `text` is given, a website sighting carrying it. */
function addShop(name: string, text?: string): number {
  const id = db.insert(businesses).values({ name, firstSeenRun: runId, updatedAt: "2026-12-09" }).returning({ id: businesses.id }).get().id;
  const sightings = [
    { source: "osm" as const, externalId: `${name}-osm`, placeKey: "goa", name, raw: {} },
    ...(text === undefined ? [] : [{ source: "website" as const, externalId: `${name}-web`, placeKey: "goa", name, raw: { text } }]),
  ];
  for (const sightingId of saveSightings(db, runId, sightings).ids) {
    db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(id, sightingId);
  }
  return id;
}

/** One more website page (sighting) for a business. */
function addPage(businessId: number, key: string, text: string): void {
  const { ids } = saveSightings(db, runId, [{ source: "website" as const, externalId: key, placeKey: "goa", name: key, raw: { text } }]);
  db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(businessId, ids[0]);
}

function fakeChat(): { chat: OllamaChat; calls: () => number } {
  let calls = 0;
  const reply = Object.fromEntries(FACT_NAMES.map((name) => [name, { answer: "unknown", quote: "" }]));
  reply.craftOrEthical = { answer: "yes", quote: "handmade block-print dresses" };
  return { chat: () => Promise.resolve((calls += 1, reply)), calls: () => calls };
}

describe("qualifyBusinesses", () => {
  test("reads the site text of a business", () => {
    const id = addShop("Bloom", TEXT);
    expect(siteTextOf(db, id)).toBe(TEXT);
    expect(siteTextOf(db, addShop("Plain"))).toBeUndefined();
  });

  test("reads every page of a shop, longest first, without duplicates", () => {
    const home = "Shop top designers: Nitika Gujral, Abraham and Thakore, Archana Kochhar.";
    const store = "Book a personal styling appointment at the Bandra store. ".repeat(3);
    const id = addShop("Aza", store);
    addPage(id, "aza-home", home);
    addPage(id, "aza-copy", store);
    expect(siteTextOf(db, id)).toBe(`${store}\n\n${home}`);
  });

  test("shares the budget between pages, and a single page is kept whole", () => {
    const whole = "x".repeat(SITE_TEXT_BUDGET - 100);
    expect(siteTextOf(db, addShop("One", whole))).toBe(whole);
    const id = addShop("Two", "a".repeat(SITE_TEXT_BUDGET));
    addPage(id, "two-b", "b".repeat(SITE_TEXT_BUDGET));
    const text = siteTextOf(db, id) ?? "";
    expect(text).toBe(`${"a".repeat(SITE_TEXT_BUDGET / 2)}\n\n${"b".repeat(SITE_TEXT_BUDGET / 2)}`);
  });

  test("asks once, saves the answer, and reuses it while the text is the same", async () => {
    const id = addShop("Bloom", TEXT);
    const { chat, calls } = fakeChat();
    const first = await qualifyBusinesses(db, { placeKey: "goa", model: "m", chat });
    expect(first.map((r) => r.outcome)).toEqual(["asked"]);
    expect(db.select().from(qualifications).all()).toHaveLength(1);
    const second = await qualifyBusinesses(db, { placeKey: "goa", model: "m", chat });
    expect(second.map((r) => r.outcome)).toEqual(["cached"]);
    expect(calls()).toBe(1);
    // A different model is a different question.
    await qualifyBusinesses(db, { placeKey: "goa", model: "other", chat });
    expect(calls()).toBe(2);
    expect(id).toBeGreaterThan(0);
  });

  test("skips shops without text, honours --limit, and keeps going after a failure", async () => {
    addShop("NoText");
    addShop("A", TEXT);
    addShop("B", `${TEXT} B`);
    addShop("C", `${TEXT} C`);
    let n = 0;
    const flaky: OllamaChat = () => {
      n += 1;
      return n === 1 ? Promise.reject(new Error("busy")) : fakeChat().chat([], {});
    };
    const results = await qualifyBusinesses(db, { placeKey: "goa", model: "m", chat: flaky, limit: 2 });
    expect(results.map((r) => [r.name, r.outcome])).toEqual([
      ["NoText", "no text"],
      ["A", "failed"],
      ["B", "asked"],
      ["C", "not asked"],
    ]);
  });
});
