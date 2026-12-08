import { normalize } from "../resolve/chains.js";
import { nameSimilarity } from "../resolve/match.js";
import { websiteDomain } from "../resolve/signals.js";
import type { SearchHit } from "./siteSearch.js";

/** The shop we look for. Its name may come from Maps: it is only compared here, never stored. */
export interface ShopToMatch {
  name: string;
  city: string;
}

// Words after the shop's own name in a domain ("co" in rang.co.in).
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu"]);
// Separators that cut a page title into pieces: "Sutra Boutique | Handloom, Assagao" gives 3 pieces.
const TITLE_SEPARATORS = /\s+[|\-–—:·•]\s+|\s*[|,]\s*/;

/** "https://www.sutraboutique.in/" gives "sutraboutique"; "shop.rang.co.in" gives "rang". */
function domainLabel(host: string): string {
  const parts = host.split(".");
  parts.pop();
  while (parts.length > 1 && SECOND_LEVEL.has(parts[parts.length - 1]!)) parts.pop();
  return parts[parts.length - 1] ?? "";
}

const mentionsCity = (text: string, city: string) => city !== "" && ` ${text} `.includes(` ${city} `);

/**
 * Whether a search hit is the shop's own website. Strict on purpose (decision 2026-12-08, rule A):
 * a wrong site costs more than a missed one. All three must hold:
 * 1. the host is not a shared one (Instagram, Justdial, a marketplace...);
 * 2. the domain's name, or a piece of the page title, is almost the shop's name
 *    (similarity of at least `minSimilarity`; "Sutra Bridal Boutique" is not "Sutra Boutique");
 * 3. the title or the text extract names the city.
 */
export function matchesShop(shop: ShopToMatch, hit: SearchHit, sharedDomains: readonly string[], minSimilarity = 0.9): boolean {
  const name = normalize(shop.name);
  const city = normalize(shop.city);
  if (name === "" || city === "") return false;

  const host = websiteDomain(hit.url, sharedDomains);
  if (host === undefined) return false;

  const similar = (candidate: string) => {
    const text = normalize(candidate);
    return text !== "" && nameSimilarity(name, text) >= minSimilarity;
  };
  const nameMatches = similar(domainLabel(host)) || hit.title.split(TITLE_SEPARATORS).some(similar);
  if (!nameMatches) return false;

  return mentionsCity(normalize(hit.title), city) || mentionsCity(normalize(hit.snippet), city);
}
