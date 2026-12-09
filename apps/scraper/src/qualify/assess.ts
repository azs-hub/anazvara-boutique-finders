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
  /** No usable site text, but a way to reach the shop: kept for a human look. Instagram ones first. */
  | { kind: "review"; hasInstagram: boolean }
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
 * "chain or single brand". Aesthetic and price are not asked yet, so they stay unknown.
 */
export function signalsFrom(qualification: Qualification, contact: ShopContact): ShopSignals {
  const { facts } = qualification;
  return {
    womenswear: facts.womenswearOrLifestyle.answer,
    multiBrand: facts.multiBrand.answer,
    independent: opposite(facts.chainOrSingleBrand.answer),
    aesthetic: "unknown",
    price: "unknown",
    craftNaturalSustainable: facts.craftOrEthical.answer,
    hasContact: hasContact(contact),
    chain: facts.chainOrSingleBrand.answer,
    souvenir: facts.touristSouvenir.answer,
  };
}

/** Pure decision for one shop. Without judged text there is no score, only "review" or "no contact". */
export function assessShop(qualification: Qualification | undefined, contact: ShopContact, scoring: ScoringConfig): Assessment {
  if (qualification === undefined || !qualification.textSufficient) {
    return hasContact(contact) ? { kind: "review", hasInstagram: present(contact.instagram) } : { kind: "no contact" };
  }
  return { kind: "scored", ...scoreShop(signalsFrom(qualification, contact), scoring) };
}
