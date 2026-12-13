import { businesses, openDb, startRun } from "@anazvara/database";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { getBusinessDetail } from "../server/utils/businessDetail.js";
import { PatchError, parseBusinessPatch } from "../server/utils/businessPatch.js";
import { isIsoDate } from "../server/utils/dateText.js";
import { addOutreach, parseOutreachInput } from "../server/utils/outreach.js";

describe("isIsoDate", () => {
  test.each(["2026-12-13", "2028-02-29"])("accepts %s", (day) => expect(isIsoDate(day)).toBe(true));
  test.each(["2026-02-30", "2026-13-01", "13/12/2026", "2026-1-5", "", "2026-12-13T10:00"])("rejects %s", (day) =>
    expect(isIsoDate(day)).toBe(false),
  );
});

describe("nextFollowUp in a business patch", () => {
  test("accepts a day, null and an empty string (cleared)", () => {
    expect(parseBusinessPatch({ nextFollowUp: "2026-12-20" })).toEqual({ nextFollowUp: "2026-12-20" });
    expect(parseBusinessPatch({ nextFollowUp: null })).toEqual({ nextFollowUp: null });
    expect(parseBusinessPatch({ nextFollowUp: "" })).toEqual({ nextFollowUp: null });
  });
  test.each([["a wrong day", "2026-02-30"], ["a number", 5], ["text", "next week"]])("rejects %s", (_label, value) => {
    expect(() => parseBusinessPatch({ nextFollowUp: value })).toThrow(PatchError);
  });
});

describe("parseOutreachInput", () => {
  const base = { contactedAt: "2026-12-13", channel: "instagram" };

  test("defaults to outbound with no outcome and no note", () => {
    expect(parseOutreachInput(base)).toEqual({ ...base, direction: "outbound", outcome: null, note: null });
  });

  test("keeps every field and trims the note", () => {
    expect(parseOutreachInput({ ...base, direction: "inbound", outcome: "replied", note: " They asked for a catalogue " })).toEqual({
      ...base,
      direction: "inbound",
      outcome: "replied",
      note: "They asked for a catalogue",
    });
  });

  test.each([
    ["no date", { channel: "email" }],
    ["a wrong date", { ...base, contactedAt: "2026-02-30" }],
    ["no channel", { contactedAt: "2026-12-13" }],
    ["an unknown channel", { ...base, channel: "carrier pigeon" }],
    ["an unknown direction", { ...base, direction: "sideways" }],
    ["an unknown outcome", { ...base, outcome: "ghosted" }],
    ["a note that is not text", { ...base, note: 4 }],
    ["a note that is too long", { ...base, note: "a".repeat(2001) }],
    ["an unknown field", { ...base, businessId: 3 }],
    ["not an object", "hello"],
  ])("rejects %s", (_label, body) => {
    expect(() => parseOutreachInput(body)).toThrow(PatchError);
  });
});

describe("addOutreach and getBusinessDetail", () => {
  let db: ReturnType<typeof openDb>;
  let id: number;
  const input = (contactedAt: string, note: string | null = null) =>
    ({ contactedAt, channel: "email", direction: "outbound", outcome: null, note }) as const;

  beforeEach(() => {
    db = openDb(":memory:");
    const run = startRun(db, { command: "find", city: "goa" });
    id = db
      .insert(businesses)
      .values({ name: "Shop", firstSeenRun: run.id, updatedAt: "2026-12-01T00:00:00.000Z" })
      .returning({ id: businesses.id })
      .get().id;
  });

  test("adds a line and sets last_contacted", () => {
    const result = addOutreach(db, id, input("2026-12-10", "hello"));
    expect(result?.lastContacted).toBe("2026-12-10");
    expect(result?.entry).toMatchObject({ businessId: id, channel: "email", note: "hello" });
    expect(db.select().from(businesses).where(eq(businesses.id, id)).get()?.lastContacted).toBe("2026-12-10");
  });

  test("last_contacted is the newest date, even when an older contact is added later", () => {
    addOutreach(db, id, input("2026-12-12"));
    const result = addOutreach(db, id, input("2026-12-05"));
    expect(result?.lastContacted).toBe("2026-12-12");
  });

  test("returns undefined and writes nothing for an unknown business", () => {
    expect(addOutreach(db, 9999, input("2026-12-10"))).toBeUndefined();
  });

  test("the detail lists the contacts newest first, with the run city", () => {
    addOutreach(db, id, input("2026-12-05", "first"));
    addOutreach(db, id, input("2026-12-12", "second"));
    const detail = getBusinessDetail(db, id);
    expect(detail).toMatchObject({ id, name: "Shop", runCity: "goa" });
    expect(detail?.outreach.map((line) => line.note)).toEqual(["second", "first"]);
  });

  test("no detail for an unknown business", () => {
    expect(getBusinessDetail(db, 9999)).toBeUndefined();
  });
});
