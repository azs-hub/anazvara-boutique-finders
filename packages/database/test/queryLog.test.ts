import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDb, type Db } from "../src/client.js";
import { doneQueryTexts, markQueryDone, type QueryKey } from "../src/queryLog.js";
import { startRun } from "../src/runs.js";
import { queryLog } from "../src/schema.js";

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});

afterEach(() => {
  db.$client.close();
});

const key = (extra: Partial<QueryKey> = {}): QueryKey => ({
  provider: "places",
  placeKey: "goa",
  queryText: "concept store in Assagao, Goa",
  tier: "enterprise",
  ...extra,
});
const scope = { provider: "places", placeKey: "goa", tier: "enterprise" };
const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-09T08:00:00.000Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);

describe("query log", () => {
  test("remembers a finished query for the same provider, place and tier", () => {
    markQueryDone(db, key(), runId, now);
    expect(doneQueryTexts(db, scope, daysAgo(30))).toEqual(new Set(["concept store in Assagao, Goa"]));
  });

  test("a query done at the Pro tier does not count as done at the Enterprise tier", () => {
    markQueryDone(db, key({ tier: "pro" }), runId, now);
    expect(doneQueryTexts(db, scope, daysAgo(30)).size).toBe(0);
    expect(doneQueryTexts(db, { ...scope, tier: "pro" }, daysAgo(30)).size).toBe(1);
  });

  test("does not mix providers or places", () => {
    markQueryDone(db, key({ provider: "searxng" }), runId, now);
    markQueryDone(db, key({ placeKey: "mumbai" }), runId, now);
    expect(doneQueryTexts(db, scope, daysAgo(30)).size).toBe(0);
  });

  test("ignores a query finished before the cut-off date", () => {
    markQueryDone(db, key(), runId, daysAgo(40));
    expect(doneQueryTexts(db, scope, daysAgo(30)).size).toBe(0);
    expect(doneQueryTexts(db, scope, daysAgo(60)).size).toBe(1);
  });

  test("marking a query twice keeps one row and refreshes its date and run", () => {
    const secondRun = startRun(db, { command: "find", city: "goa" }).id;
    markQueryDone(db, key(), runId, daysAgo(40));
    markQueryDone(db, key(), secondRun, now);

    const rows = db.select().from(queryLog).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ runId: secondRun, doneAt: now.toISOString() });
    expect(doneQueryTexts(db, scope, daysAgo(30)).size).toBe(1);
  });
});
