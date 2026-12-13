import { businesses, openDb, startRun } from "@anazvara/database";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { PatchError, parseBusinessPatch, updateBusiness } from "../server/utils/businessPatch.js";

describe("parseBusinessPatch", () => {
  test("keeps a valid status and trims notes", () => {
    expect(parseBusinessPatch({ crmStatus: "contacted", notes: "  Sent a DM  " })).toEqual({
      crmStatus: "contacted",
      notes: "Sent a DM",
    });
  });

  test("null clears the status; empty notes become null", () => {
    expect(parseBusinessPatch({ crmStatus: null, notes: "   " })).toEqual({ crmStatus: null, notes: null });
  });

  test("only the fields sent are returned", () => {
    expect(parseBusinessPatch({ notes: "x" })).toEqual({ notes: "x" });
  });

  test.each([
    ["not an object", "contacted"],
    ["an array", []],
    ["null", null],
    ["no field", {}],
    ["an unknown status", { crmStatus: "maybe" }],
    ["a status of the wrong type", { crmStatus: 3 }],
    ["notes that are not text", { notes: 12 }],
    ["notes that are too long", { notes: "a".repeat(5001) }],
    ["a field the user cannot edit", { score: 99 }],
    ["a field that is not a CRM field", { name: "Hacked" }],
  ])("rejects %s", (_label, body) => {
    expect(() => parseBusinessPatch(body)).toThrow(PatchError);
  });
});

describe("updateBusiness", () => {
  let db: ReturnType<typeof openDb>;
  let id: number;

  beforeEach(() => {
    db = openDb(":memory:");
    const run = startRun(db, { command: "find", city: "goa" });
    id = db
      .insert(businesses)
      .values({ name: "Shop", firstSeenRun: run.id, updatedAt: "2026-12-01T00:00:00.000Z" })
      .returning({ id: businesses.id })
      .get().id;
  });

  test("writes the status and the notes, and stamps updated_at", () => {
    const now = new Date("2026-12-13T10:00:00.000Z");
    const row = updateBusiness(db, id, { crmStatus: "to_prospect", notes: "Nice linen" }, now);
    expect(row).toEqual({
      id,
      crmStatus: "to_prospect",
      notes: "Nice linen",
      nextFollowUp: null,
      lastContacted: null,
      updatedAt: now.toISOString(),
    });
  });

  test("changes only the fields in the patch and leaves the rest alone", () => {
    updateBusiness(db, id, { crmStatus: "contacted", notes: "first" });
    updateBusiness(db, id, { notes: "second" });
    const stored = db.select().from(businesses).where(eq(businesses.id, id)).get();
    expect(stored).toMatchObject({ name: "Shop", crmStatus: "contacted", notes: "second", score: null });
  });

  test("returns undefined for an unknown id", () => {
    expect(updateBusiness(db, 9999, { notes: "x" })).toBeUndefined();
  });
});
