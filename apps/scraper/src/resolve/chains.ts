import type { ChainExclusion, MatchType } from "@anazvara/database";

/** What the matcher needs from a chain_exclusions row. */
export type ChainTerm = Pick<ChainExclusion, "term" | "matchType" | "country" | "active">;

// Straight, curly and modifier apostrophes, and the backtick and acute accent people type for them.
const APOSTROPHES = /['\u2018\u2019\u02BC`\u00B4]/g;

/**
 * A shop name or chain term in comparable form: lower case, accents removed,
 * "&" written as "and", apostrophes dropped, any other punctuation turned into
 * a space, spaces collapsed. "Levi's" → "levis", "H&M" → "h and m",
 * "U.S. Polo Assn." → "u s polo assn".
 */
export function normalize(name: string): string {
  return name
    .replace(APOSTROPHES, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Whether a normalized name matches a normalized term. Every type except
 * substring works on whole words, so "lee" never matches "leela".
 * - exact: the whole name is the term.
 * - prefix: the name starts with the term.
 * - word: the term appears anywhere in the name.
 * - substring: the term appears anywhere, even inside a word.
 */
function matchesNormalized(name: string, term: string, matchType: MatchType): boolean {
  if (term === "") return false;
  switch (matchType) {
    case "exact":
      return name === term;
    case "prefix":
      return name === term || name.startsWith(`${term} `);
    case "word":
      return ` ${name} `.includes(` ${term} `);
    case "substring":
      return name.includes(term);
  }
}

// A letter, an apostrophe and an "s" that ends the word: "Westside's", "Levi’s".
const POSSESSIVE = /(\p{L})['\u2018\u2019\u02BC]s(?![\p{L}\p{N}])/gu;

/**
 * The name with possessive "'s" endings removed, normalized, or undefined if it
 * has none. "Westside's" → "westside", while normalize gives "westsides".
 */
export function withoutPossessive(name: string): string | undefined {
  const stripped = name.replace(POSSESSIVE, "$1");
  return stripped === name ? undefined : normalize(stripped);
}

// Match types the possessive form is also tried for. Exact terms ("max", "w") must match the name as written.
const POSSESSIVE_TYPES: ReadonlySet<MatchType> = new Set(["word", "prefix"]);

interface NameForms {
  normalized: string;
  possessive: string | undefined;
}

const formsOf = (name: string): NameForms => ({ normalized: normalize(name), possessive: withoutPossessive(name) });

function matchesForms(forms: NameForms, term: string, matchType: MatchType): boolean {
  if (matchesNormalized(forms.normalized, term, matchType)) return true;
  return forms.possessive !== undefined && POSSESSIVE_TYPES.has(matchType) && matchesNormalized(forms.possessive, term, matchType);
}

/**
 * Whether a shop name matches one chain term. Both are normalized first. Word
 * and prefix terms also match the name without a possessive "'s", so
 * "Westside's" matches "westside"; "Levi's" still matches "levis".
 */
export function matchTerm(name: string, term: Pick<ChainTerm, "term" | "matchType">): boolean {
  return matchesForms(formsOf(name), normalize(term.term), term.matchType);
}

/** The terms that apply in a country: active ones, GLOBAL or for that country code. */
export function applicableTerms<T extends ChainTerm>(terms: readonly T[], countryCode: string | undefined): T[] {
  return terms.filter((term) => term.active && (term.country === "GLOBAL" || term.country === countryCode));
}

/**
 * The term a name matches, from terms already scoped with applicableTerms.
 * When several match, the longest wins (it is the most specific, e.g.
 * "lee cooper" over "lee"); among equals, the first.
 */
export function findChainMatch<T extends ChainTerm>(name: string, terms: readonly T[]): T | undefined {
  const forms = formsOf(name);
  let best: { term: T; length: number } | undefined;
  for (const term of terms) {
    const normalizedTerm = normalize(term.term);
    if (!matchesForms(forms, normalizedTerm, term.matchType)) continue;
    if (best === undefined || normalizedTerm.length > best.length) best = { term, length: normalizedTerm.length };
  }
  return best?.term;
}
