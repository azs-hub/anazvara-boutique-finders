import { describe, expect, test } from "vitest";
import type { ScoringConfig } from "@anazvara/scoring";
import { assessShop, hasContact, signalsFrom } from "../../src/qualify/assess.js";
import { PROMPT_VERSION, unknownFacts, type Facts, type Qualification } from "../../src/qualify/facts.js";

const scoring: ScoringConfig = {
  weights: { women: 20, multiBrand: 20, independent: 10, aesthetic: 20, price: 15, craftNaturalSustainable: 10, contact: 5 },
  signalCredit: { yes: 1, unknown: 0.5, no: 0 },
  proofRequired: ["multiBrand"],
  highRequires: ["multiBrand"],
  thresholds: { fit: { high: 70, medium: 45 } },
};

function qualification(overrides: Partial<Facts> = {}, textSufficient = true): Qualification {
  return { promptVersion: PROMPT_VERSION, textHash: "h", textSufficient, facts: { ...unknownFacts(), ...overrides }, downgraded: [] };
}
const yes = { answer: "yes" as const, quote: "q" };
const no = { answer: "no" as const, quote: "q" };

describe("assessShop", () => {
  test("scores a shop with judged text", () => {
    const facts = { sellsFashionOrLifestyle: yes, multiBrand: yes, womenswearOrLifestyle: yes, craftOrEthical: yes, chainOrSingleBrand: no };
    const result = assessShop(qualification(facts), { instagram: "bloom" }, scoring);
    expect(result).toMatchObject({ kind: "scored", fit: "high", flags: [] });
  });

  test("flags a chain from the chain-or-single-brand fact, caps the score, and keeps the shop", () => {
    const result = assessShop(qualification({ sellsFashionOrLifestyle: yes, chainOrSingleBrand: yes }), { instagram: "x" }, scoring);
    expect(result).toMatchObject({ kind: "scored", fit: "low", flags: ["chain"] });
    expect(result.kind === "scored" && result.score).toBeLessThanOrEqual(30);
  });

  test("a judged text with no sign of goods is kept for review, not scored", () => {
    expect(assessShop(qualification({ craftOrEthical: yes }), { instagram: "bakery" }, scoring)).toEqual({
      kind: "review",
      hasInstagram: true,
      reason: "no sign of goods",
    });
    expect(assessShop(qualification({}), {}, scoring)).toEqual({ kind: "no contact" });
  });

  test("keeps a shop without usable text for review when it has a contact, Instagram flagged", () => {
    expect(assessShop(undefined, { instagram: "@bloom" }, scoring)).toEqual({ kind: "review", hasInstagram: true, reason: "no site text" });
    expect(assessShop(qualification({}, false), { phone: "+91 98220 12345" }, scoring)).toEqual({ kind: "review", hasInstagram: false, reason: "no site text" });
  });

  test("drops a shop with neither text nor contact", () => {
    expect(assessShop(undefined, { instagram: " ", phone: null }, scoring)).toEqual({ kind: "no contact" });
  });
});

describe("signalsFrom", () => {
  test("inverts chain into independent, reads aesthetic from cotton/linen, and price from luxury", () => {
    const signals = signalsFrom(qualification({ chainOrSingleBrand: no }), {});
    expect(signals).toMatchObject({ independent: "yes", chain: "no", aesthetic: "unknown", price: "unknown", hasContact: false });
    expect(signalsFrom(qualification({ chainOrSingleBrand: yes }), {}).independent).toBe("no");
    expect(signalsFrom(qualification(), {}).independent).toBe("unknown");
    expect(signalsFrom(qualification({ cottonBlockPrintOrLinen: yes, luxuryOrBridal: yes }), {})).toMatchObject({ aesthetic: "yes", price: "no" });
    expect(signalsFrom(qualification(), {}).price).toBe("unknown");
  });
});

test("hasContact ignores blanks", () => {
  expect(hasContact({ email: "a@b.c" })).toBe(true);
  expect(hasContact({ website: "  " })).toBe(false);
});
