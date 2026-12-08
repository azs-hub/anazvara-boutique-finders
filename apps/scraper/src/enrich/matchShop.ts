import { normalize } from "../resolve/chains.js";
import { nameSimilarity } from "../resolve/match.js";
import { instagramHandle } from "../providers/normalize.js";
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

/** Why a hit is not the shop's site, from the one closest to a match (city missing) to the furthest. */
export type MissReason = "city missing" | "name differs" | "shared site" | "no name or city";

const MISS_ORDER: readonly MissReason[] = ["city missing", "name differs", "shared site", "no name or city"];

/** The closest miss among several hits (the one a person would look at first). */
export function closestMiss(reasons: readonly MissReason[]): MissReason | undefined {
  return MISS_ORDER.find((reason) => reasons.includes(reason));
}

/**
 * Why a search hit is not the shop's own website, or undefined when it is. Strict on purpose
 * (decision 2026-12-08, rule A): a wrong site costs more than a missed one. All three must hold:
 * 1. the host is not a shared one (Instagram, Justdial, a marketplace...);
 * 2. the domain's name, or a piece of the page title, is almost the shop's name
 *    (similarity of at least `minSimilarity`; "Sutra Bridal Boutique" is not "Sutra Boutique");
 * 3. the title or the text extract names the city.
 */
export function whyNotShopSite(shop: ShopToMatch, hit: SearchHit, sharedDomains: readonly string[], minSimilarity = 0.9): MissReason | undefined {
  const name = normalize(shop.name);
  const city = normalize(shop.city);
  if (name === "" || city === "") return "no name or city";

  const host = websiteDomain(hit.url, sharedDomains);
  if (host === undefined) return "shared site";

  const similar = (candidate: string) => {
    const text = normalize(candidate);
    return text !== "" && nameSimilarity(name, text) >= minSimilarity;
  };
  if (!(similar(domainLabel(host)) || hit.title.split(TITLE_SEPARATORS).some(similar))) return "name differs";

  return mentionsCity(normalize(hit.title), city) || mentionsCity(normalize(hit.snippet), city) ? undefined : "city missing";
}

export function matchesShop(shop: ShopToMatch, hit: SearchHit, sharedDomains: readonly string[], minSimilarity = 0.9): boolean {
  return whyNotShopSite(shop, hit, sharedDomains, minSimilarity) === undefined;
}

/** What an Instagram search hit says about a shop: the account and the name shown in its title. */
export interface InstagramMatch {
  handle: string;
  /** The name Instagram shows, only when it is almost the shop's name. Never Google's own spelling. */
  name?: string;
}

/**
 * Whether a hit is the shop's Instagram profile (decision 2026-12-08, option A). Same strictness
 * as for a site: the name shown in the title ("Sutra Boutique (@sutra.boutique) • Instagram") or
 * the account name is almost the shop's name, AND the city is in the title or the extract.
 * Only the account name is kept; Instagram itself is never fetched.
 */
export function instagramMatch(shop: ShopToMatch, hit: SearchHit, minSimilarity = 0.9): InstagramMatch | undefined {
  const handle = instagramHandle(hit.url);
  const name = normalize(shop.name);
  const city = normalize(shop.city);
  if (handle === undefined || name === "" || city === "") return undefined;

  const shown = hit.title.split(/\s*\(@/)[0]?.trim() ?? "";
  const similar = (candidate: string) => {
    const text = normalize(candidate);
    return text !== "" && nameSimilarity(name, text) >= minSimilarity;
  };
  if (!(similar(shown) || similar(handle))) return undefined;
  if (!(mentionsCity(normalize(hit.title), city) || mentionsCity(normalize(hit.snippet), city))) return undefined;
  return { handle, ...(shown !== "" && similar(shown) && { name: shown }) };
}
