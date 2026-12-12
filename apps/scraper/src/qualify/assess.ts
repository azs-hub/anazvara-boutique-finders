import { scoreShop, type Answer, type ScoringConfig, type ShopScore, type ShopSignals } from "@anazvara/scoring";
import type { Qualification } from "./facts.js";

/** How we can reach a shop. Any one of them is enough to contact it. */
export interface ShopContact {
  instagram?: string | null;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
}

export type Assessment =
  /** Site text was judged by Ollama and the rules gave a score. */
  | ({ kind: "scored" } & ShopScore)
  /**
   * Kept for a human look, with a way to reach the shop. Instagram ones first.
   * "no site text": nothing usable to judge. "no sign of goods": text judged, but nothing says it sells
   * clothing, accessories or lifestyle goods (a bakery, a tattoo studio, a directory...).
   */
  | { kind: "review"; hasInstagram: boolean; reason: "no site text" | "no sign of goods" }
  /** No usable site text and no way to reach the shop. */
  | { kind: "no contact" };

const present = (value: string | null | undefined): boolean => value !== undefined && value !== null && value.trim() !== "";

export function hasContact(contact: ShopContact): boolean {
  return [contact.instagram, contact.email, contact.phone, contact.website].some(present);
}

function opposite(answer: Answer): Answer {
  return answer === "yes" ? "no" : answer === "no" ? "yes" : "unknown";
}

/**
 * Turns Ollama's facts into the signals the score reads. "Independent" is the opposite of
 * "chain or single brand". The aesthetic signal is "cotton, block print or linen". Price is not asked: a luxury or bridal shop counts as "no" (outside the brand's range), anything else stays unknown. This lowers the score by the price points; it does not cap it like a chain flag.
 */
export function signalsFrom(qualification: Qualification, contact: ShopContact): ShopSignals {
  const { facts } = qualification;
  return {
    womenswear: facts.womenswearOrLifestyle.answer,
    multiBrand: facts.multiBrand.answer,
    independent: opposite(facts.chainOrSingleBrand.answer),
    aesthetic: facts.cottonBlockPrintOrLinen.answer,
    price: facts.luxuryOrBridal.answer === "yes" ? "no" : "unknown",
    craftNaturalSustainable: facts.craftOrEthical.answer,
    hasContact: hasContact(contact),
    chain: facts.chainOrSingleBrand.answer,
    souvenir: facts.touristSouvenir.answer,
  };
}

/** Pure decision for one shop. Without judged text there is no score, only "review" or "no contact". */
export function assessShop(qualification: Qualification | undefined, contact: ShopContact, scoring: ScoringConfig): Assessment {
  const hasInstagram = present(contact.instagram);
  if (qualification === undefined || !qualification.textSufficient) {
    return hasContact(contact) ? { kind: "review", hasInstagram, reason: "no site text" } : { kind: "no contact" };
  }
  if (qualification.facts.sellsFashionOrLifestyle.answer !== "yes") {
    return hasContact(contact) ? { kind: "review", hasInstagram, reason: "no sign of goods" } : { kind: "no contact" };
  }
  return { kind: "scored", ...scoreShop(signalsFrom(qualification, contact), scoring) };
}
