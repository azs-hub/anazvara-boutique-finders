import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { businesses, openDb, qualifications, startRun, type Db } from "@anazvara/database";
import type { ScoringConfig } from "@anazvara/scoring";
import { saveSightings } from "../../src/discover/saveSightings.js";
import { priorityCsv, priorityRowsForExport } from "../../src/export/priorityCsv.js";
import type { ChainTerm } from "../../src/resolve/chains.js";
import { PROMPT_VERSION, unknownFacts, type Facts } from "../../src/qualify/facts.js";

const scoring: ScoringConfig = {
  weights: { women: 20, multiBrand: 20, independent: 10, aesthetic: 20, price: 15, craftNaturalSustainable: 10, contact: 5 },
  signalCredit: { yes: 1, unknown: 0.5, no: 0 },
  proofRequired: ["multiBrand"],
  highRequires: ["multiBrand"],
  thresholds: { fit: { high: 70, medium: 45 } },
};

let db: Db;
let runId: number;

beforeEach(() => {
  db = openDb(":memory:");
  runId = startRun(db, { command: "find", city: "goa" }).id;
});
afterEach(() => {
  db.$client.close();
});

function addShop(name: string, fields: Partial<typeof businesses.$inferInsert> = {}, facts?: Partial<Facts>, textSufficient = true): number {
  const id = db.insert(businesses).values({ name, firstSeenRun: runId, updatedAt: "2026-12-09", ...fields }).returning({ id: businesses.id }).get().id;
  const { ids } = saveSightings(db, runId, [{ source: "osm", externalId: name, placeKey: "goa", name, raw: {} }]);
  db.$client.prepare("UPDATE sightings SET business_id = ? WHERE id = ?").run(id, ids[0]);
  if (facts !== undefined) {
    db.insert(qualifications)
      .values({
        businessId: id,
        model: "m",
        json: { promptVersion: PROMPT_VERSION, textHash: "h", textSufficient, facts: { ...unknownFacts(), ...facts }, downgraded: [] },
        createdAt: "2026-12-09",
      })
      .run();
  }
  return id;
}
const yes = (quote: string) => ({ answer: "yes" as const, quote });
const no = (quote: string) => ({ answer: "no" as const, quote });
const shop = { sellsFashionOrLifestyle: yes("clothes") };

describe("priorityRowsForExport", () => {
  test("orders A, B, C, then the shops to check; keeps flagged chains (capped, in C); leaves out unreachable shops", () => {
    addShop("Beta", { instagram: "beta" }, { ...shop, multiBrand: yes("many designers"), womenswearOrLifestyle: no("men only") });
    addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers"), womenswearOrLifestyle: yes("women"), craftOrEthical: yes("handmade"), chainOrSingleBrand: no("independent") });
    addShop("Gamma", { instagram: "gamma" }, { ...shop, womenswearOrLifestyle: no("men only"), multiBrand: no("one brand"), craftOrEthical: no("mass produced") });
    addShop("PhoneOnly", { phone: "+91 98220 12345" });
    addShop("InstaOnly", { instagram: "insta" });
    addShop("Nobody");
    addShop("Chain", { instagram: "chain" }, { ...shop, chainOrSingleBrand: yes("franchise") });
    addShop("Bakery", { instagram: "bake" }, { craftOrEthical: yes("artisanal bakery") });

    const rows = priorityRowsForExport(db, "goa", "Goa", scoring);
    expect(rows.map((row) => [row.name, row.tier])).toEqual([
      ["Alpha", "A"],
      ["Beta", "B"],
      ["Chain", "C"],
      ["Gamma", "C"],
      ["InstaOnly", "To check"],
      ["PhoneOnly", "To check"],
      ["Bakery", "To check"],
    ]);
    const chain = rows.find((row) => row.name === "Chain");
    expect(chain?.score).toBe(30);
    expect(chain?.why).toMatch(/^FLAG possible chain/);
    expect(rows.find((row) => row.name === "Bakery")?.why).toMatch(/no clothing or lifestyle goods/);
  });

  test("leaves out shops whose name matches a chain term, even ones saved before the term existed", () => {
    addShop("Meena Bazaar", { instagram: "mbz" }, { ...shop, multiBrand: yes("many labels") });
    addShop("Wforwoman", { instagram: "w" }, shop);
    addShop("Meena's Own Studio", { instagram: "studio" }, shop);
    addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("designers") });
    const chainTerms: ChainTerm[] = [
      { term: "meena bazaar", matchType: "word", country: "IN", active: true },
      { term: "wforwoman", matchType: "word", country: "IN", active: true },
    ];
    const leftOut: string[] = [];
    const rows = priorityRowsForExport(db, "goa", "Goa", scoring, { chainTerms, onChainLeftOut: (name, term) => leftOut.push(`${name}: ${term}`) });
    expect(rows.map((row) => row.name).sort()).toEqual(["Alpha", "Meena's Own Studio"]);
    expect(leftOut.sort()).toEqual(["Meena Bazaar: meena bazaar", "Wforwoman: wforwoman"]);
  });

  test("without chain terms every shop stays, as before", () => {
    addShop("Meena Bazaar", { instagram: "mbz" }, shop);
    expect(priorityRowsForExport(db, "goa", "Goa", scoring).map((row) => row.name)).toEqual(["Meena Bazaar"]);
  });

  test("a shop whose text was too short is to check, with no score", () => {
    addShop("Short", { phone: "+91 1" }, {}, false);
    const [row] = priorityRowsForExport(db, "goa", "Goa", scoring);
    expect(row).toMatchObject({ tier: "To check", score: null });
  });
});

describe("priorityCsv", () => {
  test("writes ranks, an empty score for shops to check, and the quotes in Why", () => {
    addShop("Alpha", { instagram: "alpha" }, { ...shop, multiBrand: yes("many designers") });
    addShop("Check", { instagram: "check" });
    const lines = priorityCsv(priorityRowsForExport(db, "goa", "Goa", scoring)).split("\r\n");
    expect(lines[0]).toBe("﻿Rank,Tier,Score,Name,City,Instagram,Email,Phone,Website,Why,Google Maps,Follow-up");
    expect(lines[1]).toMatch(/^1,[ABC],[\d.]+,Alpha,Goa,alpha,.*multiBrand: yes ""many designers""/);
    expect(lines[2]).toMatch(/^2,To check,,Check,Goa,check,/);
  });
});
