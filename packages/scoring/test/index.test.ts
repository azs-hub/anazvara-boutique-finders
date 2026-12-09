import { describe, expect, it } from "vitest";
import { EXCLUDED_SCORE_CAP, scoreShop, type ScoringConfig, type ShopSignals } from "../src/index.js";

// Same numbers as config/app.json.
const config: ScoringConfig = {
  weights: { women: 20, multiBrand: 20, independent: 10, aesthetic: 20, price: 15, craftNaturalSustainable: 10, contact: 5 },
  signalCredit: { yes: 1, unknown: 0.5, no: 0 },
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
    expect(result).toMatchObject({ score: 100, fit: "high", excludedBy: [] });
    expect(result.breakdown).toHaveLength(7);
  });

  it("gives half credit to unknown and nothing to no", () => {
    const result = scoreShop({ ...allYes, multiBrand: "unknown", womenswear: "no" }, config);
    expect(result.score).toBe(100 - 20 - 10); // women: -20, multiBrand: -10
    expect(result.breakdown.find((item) => item.criterion === "multiBrand")).toEqual({
      criterion: "multiBrand",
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
    expect(result.score).toBe(47.5); // 95 * 0.5, contact 0
    expect(result.fit).toBe("medium");
  });

  it("uses the fit thresholds: high from 70, medium from 45, else low", () => {
    expect(scoreShop({ ...allYes, aesthetic: "no", price: "no" }, config)).toMatchObject({ score: 65, fit: "medium" });
    expect(scoreShop({ ...allYes, aesthetic: "no", price: "no", womenswear: "no", multiBrand: "no" }, config)).toMatchObject({
      score: 25,
      fit: "low",
    });
  });

  it("excludes a chain or a souvenir shop and caps its score", () => {
    const chain = scoreShop({ ...allYes, chain: "yes" }, config);
    expect(chain).toMatchObject({ score: EXCLUDED_SCORE_CAP, fit: "exclude", excludedBy: ["chain"] });
    expect(scoreShop({ ...allYes, chain: "yes", souvenir: "yes" }, config).excludedBy).toEqual(["chain", "souvenir"]);
  });

  it("keeps a low score below the cap as it is when excluded", () => {
    const result = scoreShop({ ...allYes, souvenir: "yes", womenswear: "no", multiBrand: "no", aesthetic: "no" }, config);
    expect(result.score).toBe(EXCLUDED_SCORE_CAP);
    expect(scoreShop({ ...allYes, souvenir: "yes", womenswear: "no", multiBrand: "no", aesthetic: "no", price: "no", craftNaturalSustainable: "no", independent: "no" }, config).score).toBe(5);
  });

  it("does not exclude on unknown", () => {
    expect(scoreShop({ ...allYes, chain: "unknown", souvenir: "unknown" }, config).fit).toBe("high");
  });
});
