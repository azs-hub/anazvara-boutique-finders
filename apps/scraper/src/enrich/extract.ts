import { load, type CheerioAPI } from "cheerio";
import { instagramHandle } from "../providers/normalize.js";

/**
 * Reads a shop homepage (HTML text, no network) and returns what the shop says about itself:
 * its name, Instagram handle and phone. Pure: the same HTML always gives the same answer.
 * Nothing here is stored; the caller decides (main spec 7.1: only data from the shop's own site).
 */

export type NameSource = "json-ld" | "og:site_name" | "title";

export interface NameCandidate {
  source: NameSource;
  value: string;
}

export interface SiteInfo {
  /** Best name, or null when the page gives none worth trusting. */
  name: string | null;
  nameSource: NameSource | null;
  /** Every candidate found, best first, so a person can review a doubtful name. */
  candidates: NameCandidate[];
  instagram: string | null;
  phone: string | null;
  /**
   * What the page says, for judging the shop later: the meta description, then the visible text
   * (main content when the page has one), at most MAX_TEXT_LENGTH characters. Only the shop's own
   * words, so it may be stored (decision 2026-12-07).
   */
  text?: string;
}

/** About 1,000 words: enough to tell a curated boutique from a souvenir stall, small enough to store. */
export const MAX_TEXT_LENGTH = 4000;

const MAX_NAME_LENGTH = 80;
const BUSINESS_TYPES = new Set(["organization", "localbusiness", "store", "clothingstore", "onlinestore", "website"]);
// Words of title boilerplate. Deliberately short: a brand name such as "1st Look Collection" must survive.
const GENERIC = /\b(home|homepage|welcome|official site|official website|online|shopping|buy|free shipping|new arrivals|contact us|about us)\b/i;
// Page chrome that is never a shop name, whichever tag it comes from (JSON-LD, og:site_name, title).
const NOT_A_NAME =
  /\b(social media( links?)?|link ?tree|link in bio|instagram|facebook|whatsapp|log ?in|sign ?in|my account|your cart|checkout|page not found|404|untitled|just a moment|access denied|coming soon|under construction)\b/i;
const SEPARATORS = /\s+[|\-–—:·•]\s+|\s*\|\s*/;
const TLD_PARTS = new Set(["www", "com", "in", "co", "org", "net", "shop", "store", "online"]);

// Some pages double-encode ("Suits &amp;amp; Couture"), so the text still holds entities after parsing.
const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", "#39": "'", nbsp: " " };
const squash = (text: string) =>
  text
    .replace(/&(amp|quot|apos|#39|nbsp);/gi, (_, entity: string) => ENTITIES[entity.toLowerCase()] ?? "")
    .replace(/\s+/g, " ")
    .trim();
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function usable(value: string | undefined): string | undefined {
  const text = value === undefined ? "" : squash(value);
  return text.length > 0 && text.length <= MAX_NAME_LENGTH && !NOT_A_NAME.test(text) ? text : undefined;
}

/** The `name` of every Organization / LocalBusiness / Store / WebSite in the page's JSON-LD blocks. */
function jsonLdNames($: CheerioAPI): string[] {
  const names: string[] = [];
  const visit = (node: unknown, depth: number): void => {
    if (depth > 4 || typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    const types = [record["@type"]].flat().filter((type): type is string => typeof type === "string");
    if (types.some((type) => BUSINESS_TYPES.has(type.toLowerCase())) && typeof record.name === "string") {
      const name = usable(record.name);
      if (name) names.push(name);
    }
    visit(record["@graph"], depth + 1);
  };
  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      visit(JSON.parse($(element).text()), 0);
    } catch {
      // Broken JSON-LD is common; the other candidates still work.
    }
  });
  return names;
}

/** The name from a <title> such as "Home - Rang | Sarees online": split, drop boilerplate, prefer the domain's name. */
export function nameFromTitle(title: string, host: string): string | undefined {
  const segments = title
    .split(SEPARATORS)
    .map(squash)
    .filter((segment) => segment.length > 0 && !GENERIC.test(segment) && !NOT_A_NAME.test(segment));
  if (segments.length === 0) return undefined;
  const hostKey = letters(host.replace(/^www\./, "").split(".").filter((part) => !TLD_PARTS.has(part)).join(""));
  const matching = segments.find((segment) => letters(segment).length >= 3 && hostKey.includes(letters(segment)));
  return usable(matching ?? segments[0]);
}

function firstInstagram($: CheerioAPI): string | null {
  for (const element of $("a[href*='instagram.com']").toArray()) {
    const handle = instagramHandle($(element).attr("href"));
    if (handle) return handle;
  }
  return null;
}

function firstPhone($: CheerioAPI): string | null {
  for (const element of $("a[href^='tel:']").toArray()) {
    let raw = $(element).attr("href")?.slice(4) ?? "";
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Keep the raw text.
    }
    const phone = squash(raw.replace(/[^\d+()\-\s]/g, ""));
    if (phone.replace(/\D/g, "").length >= 7) return phone;
  }
  return null;
}

/** The page's own words: meta description first, then the main (or whole) body without scripts and menus. */
export function pageText($: CheerioAPI): string {
  const description = squash($('meta[name="description"]').attr("content") ?? $('meta[property="og:description"]').attr("content") ?? "");
  const body = $("main").length > 0 ? $("main").first() : $("body").first();
  const clone = body.clone();
  clone.find("script, style, noscript, svg, iframe, nav, template").remove();
  // Block elements end a sentence: "Home" then "About" must not become "HomeAbout".
  clone.find("p, li, h1, h2, h3, h4, h5, h6, div, br, section, tr").after(" ");
  const visible = squash(clone.text());
  const text = [description, visible].filter((part) => part !== "").join("\n");
  if (text.length <= MAX_TEXT_LENGTH) return text;
  const cut = text.slice(0, MAX_TEXT_LENGTH);
  const space = cut.lastIndexOf(" ");
  return (space > MAX_TEXT_LENGTH * 0.8 ? cut.slice(0, space) : cut).trimEnd();
}

export function extractSiteInfo(html: string, pageUrl: string): SiteInfo {
  const $ = load(html);
  let host = "";
  try {
    host = new URL(pageUrl).hostname;
  } catch {
    // No host: the title heuristic just falls back to the first segment.
  }

  const candidates: NameCandidate[] = [];
  for (const value of jsonLdNames($)) candidates.push({ source: "json-ld", value });
  const siteName = usable($('meta[property="og:site_name"]').attr("content"));
  if (siteName) candidates.push({ source: "og:site_name", value: siteName });
  const fromTitle = nameFromTitle($("title").first().text(), host);
  if (fromTitle) candidates.push({ source: "title", value: fromTitle });

  const best = candidates[0];
  return {
    name: best?.value ?? null,
    nameSource: best?.source ?? null,
    candidates,
    instagram: firstInstagram($),
    phone: firstPhone($),
    text: pageText($),
  };
}
