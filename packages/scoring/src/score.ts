/**
 * Rule-based shop score (0-100). Pure code, no AI and no network: the same signals and the same
 * config always give the same score, and every point can be traced to a criterion.
 */

export type Answer = "yes" | "no" | "unknown";

/** What we know about a shop, one answer per criterion. Weights come from config/app.json. */
export interface ShopSignals {
  womenswear: Answer;
  multiBrand: Answer;
  /** Independent shop: the opposite of "chain or single brand". */
  independent: Answer;
  aesthetic: Answer;
  price: Answer;
  craftNaturalSustainable: Answer;
  /** True when we hold an Instagram, email, phone or website for the shop. */
  hasContact: boolean;
  /** Red flags from the brand profile: when "yes", the shop is excluded. */
  chain: Answer;
  souvenir: Answer;
}

export interface ScoringConfig {
  weights: Record<Criterion, number>;
  signalCredit: Record<Answer, number>;
  thresholds: { fit: { high: number; medium: number } };
}

export const CRITERIA = ["women", "multiBrand", "independent", "aesthetic", "price", "craftNaturalSustainable", "contact"] as const;
export type Criterion = (typeof CRITERIA)[number];

/** Highest score an excluded shop can keep. It stays in the data, but never reaches fit high or medium. */
export const EXCLUDED_SCORE_CAP = 30;

export interface CriterionResult {
  criterion: Criterion;
  answer: Answer;
  points: number;
  max: number;
}

export type ScoredFit = "high" | "medium" | "low" | "exclude";

export interface ShopScore {
  score: number;
  fit: ScoredFit;
  /** Why the shop is excluded ("chain", "souvenir"), empty otherwise. */
  excludedBy: ("chain" | "souvenir")[];
  breakdown: CriterionResult[];
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function scoreShop(signals: ShopSignals, config: ScoringConfig): ShopScore {
  const answers: Record<Criterion, Answer> = {
    women: signals.womenswear,
    multiBrand: signals.multiBrand,
    independent: signals.independent,
    aesthetic: signals.aesthetic,
    price: signals.price,
    craftNaturalSustainable: signals.craftNaturalSustainable,
    contact: signals.hasContact ? "yes" : "no",
  };
  const breakdown = CRITERIA.map((criterion) => ({
    criterion,
    answer: answers[criterion],
    points: round1(config.weights[criterion] * config.signalCredit[answers[criterion]]),
    max: config.weights[criterion],
  }));
  const raw = round1(breakdown.reduce((sum, item) => sum + item.points, 0));

  const excludedBy: ("chain" | "souvenir")[] = [];
  if (signals.chain === "yes") excludedBy.push("chain");
  if (signals.souvenir === "yes") excludedBy.push("souvenir");
  if (excludedBy.length > 0) return { score: Math.min(raw, EXCLUDED_SCORE_CAP), fit: "exclude", excludedBy, breakdown };

  const { high, medium } = config.thresholds.fit;
  return { score: raw, fit: raw >= high ? "high" : raw >= medium ? "medium" : "low", excludedBy, breakdown };
}
