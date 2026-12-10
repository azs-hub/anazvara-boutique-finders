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
  /** Red flags from the brand profile. A "yes" flags the shop and caps its score; it is never dropped. */
  chain: Answer;
  souvenir: Answer;
}

export interface ScoringConfig {
  weights: Record<Criterion, number>;
  signalCredit: Record<Answer, number>;
  /** Criteria where "unknown" earns no points. */
  proofRequired: readonly Criterion[];
  /** Criteria that must be "yes" for fit high. */
  highRequires: readonly Criterion[];
  thresholds: { fit: { high: number; medium: number } };
}

export const CRITERIA = ["women", "multiBrand", "independent", "aesthetic", "price", "craftNaturalSustainable", "contact"] as const;
export type Criterion = (typeof CRITERIA)[number];

/** Highest score a flagged shop can keep, so it never reaches fit high or medium. A person still sees it. */
export const FLAGGED_SCORE_CAP = 30;

export interface CriterionResult {
  criterion: Criterion;
  answer: Answer;
  points: number;
  max: number;
}

export type ScoredFit = "high" | "medium" | "low";

export interface ShopScore {
  score: number;
  fit: ScoredFit;
  /** Red flags found ("chain", "souvenir"), empty otherwise. The score is capped when there is one. */
  flags: ("chain" | "souvenir")[];
  breakdown: CriterionResult[];
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

function creditFor(criterion: Criterion, answer: Answer, config: ScoringConfig): number {
  return answer === "unknown" && config.proofRequired.includes(criterion) ? 0 : config.signalCredit[answer];
}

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
    points: round1(config.weights[criterion] * creditFor(criterion, answers[criterion], config)),
    max: config.weights[criterion],
  }));
  const raw = round1(breakdown.reduce((sum, item) => sum + item.points, 0));

  const flags: ("chain" | "souvenir")[] = [];
  if (signals.chain === "yes") flags.push("chain");
  if (signals.souvenir === "yes") flags.push("souvenir");
  const score = flags.length > 0 ? Math.min(raw, FLAGGED_SCORE_CAP) : raw;

  const { high, medium } = config.thresholds.fit;
  const proven = config.highRequires.every((criterion) => answers[criterion] === "yes");
  const fit = score >= high && proven ? "high" : score >= medium ? "medium" : "low";
  return { score, fit, flags, breakdown };
}
