import { describe, expect, it } from "vitest";
import { FLAGGED_SCORE_CAP, scoreShop, type ScoringConfig, type ShopSignals } from "../src/index.js";

// Same numbers as config/app.json.
const config: ScoringConfig = {
  weights: { women: 20, multiBrand: 20, independent: 10, aesthetic: 20, price: 15, craftNaturalSustainable: 10, contact: 5 },
  signalCredit: { yes: 1, unknown: 0.5, no: 0 },
  proofRequired: ["multiBrand"],
  highRequires: ["multiBrand"],
  thresholds: { fit: { high: 70, medium: 45 } },
};

const allYes: ShopSignals = {
  womenswear: "yes",
  multiBrand: "yes",
  independent: "yes",
  aesthetic: "yes",
  price: "yes",
  craftNaturalSustainable: "yes",
  hasContact: true,
  chain: "no",
  souvenir: "no",
};

describe("scoreShop", () => {
  it("gives 100 and fit high when everything is a yes", () => {
    const result = scoreShop(allYes, config);
    expect(result).toMatchObject({ score: 100, fit: "high", flags: [] });
    expect(result.breakdown).toHaveLength(7);
  });

  it("gives half credit to unknown and nothing to no", () => {
    const result = scoreShop({ ...allYes, multiBrand: "unknown", womenswear: "no" }, config);
    expect(result.score).toBe(100 - 20 - 20); // women: -20, multiBrand: unknown needs proof, so -20
    expect(result.breakdown.find((item) => item.criterion === "aesthetic")).toMatchObject({ answer: "yes", points: 20 });
    expect(scoreShop({ ...allYes, aesthetic: "unknown" }, config).breakdown.find((item) => item.criterion === "aesthetic")).toEqual({
      criterion: "aesthetic",
      answer: "unknown",
      points: 10,
      max: 20,
    });
  });

  it("scores a shop we know nothing about as low, with only the contact points", () => {
    const unknown: ShopSignals = {
      womenswear: "unknown",
      multiBrand: "unknown",
      independent: "unknown",
      aesthetic: "unknown",
      price: "unknown",
      craftNaturalSustainable: "unknown",
      hasContact: false,
      chain: "unknown",
      souvenir: "unknown",
    };
    const result = scoreShop(unknown, config);
    expect(result.score).toBe(37.5); // 75 * 0.5 (multiBrand earns nothing without proof), contact 0
    expect(result.fit).toBe("low");
  });

  it("uses the fit thresholds: high from 70, medium from 45, else low", () => {
    expect(scoreShop({ ...allYes, aesthetic: "no", price: "no" }, config)).toMatchObject({ score: 65, fit: "medium" });
    expect(scoreShop({ ...allYes, aesthetic: "no", price: "no", womenswear: "no", multiBrand: "no" }, config)).toMatchObject({
      score: 25,
      fit: "low",
    });
  });

  it("flags a chain or a souvenir shop and caps its score, without dropping it", () => {
    const chain = scoreShop({ ...allYes, chain: "yes" }, config);
    expect(chain).toMatchObject({ score: FLAGGED_SCORE_CAP, fit: "low", flags: ["chain"] });
    expect(scoreShop({ ...allYes, chain: "yes", souvenir: "yes" }, config).flags).toEqual(["chain", "souvenir"]);
  });

  it("keeps a low score below the cap as it is when flagged", () => {
    const result = scoreShop({ ...allYes, souvenir: "yes", womenswear: "no", multiBrand: "no", aesthetic: "no" }, config);
    expect(result.score).toBe(FLAGGED_SCORE_CAP);
    expect(scoreShop({ ...allYes, souvenir: "yes", womenswear: "no", multiBrand: "no", aesthetic: "no", price: "no", craftNaturalSustainable: "no", independent: "no" }, config).score).toBe(5);
  });

  it("gives no points to an unknown multi-brand answer, but half credit to other unknowns", () => {
    const result = scoreShop({ ...allYes, multiBrand: "unknown", independent: "unknown" }, config);
    expect(result.breakdown.find((item) => item.criterion === "multiBrand")?.points).toBe(0);
    expect(result.breakdown.find((item) => item.criterion === "independent")?.points).toBe(5);
  });

  it("keeps a shop without proof of multi-brand at medium, even with a high score", () => {
    const result = scoreShop({ ...allYes, multiBrand: "unknown" }, config);
    expect(result.score).toBe(80);
    expect(result.fit).toBe("medium");
  });

  it("does not flag on unknown", () => {
    expect(scoreShop({ ...allYes, chain: "unknown", souvenir: "unknown" }, config).fit).toBe("high");
  });
});
