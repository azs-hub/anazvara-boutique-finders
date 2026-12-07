import robotsParser from "robots-parser";
import { type FetchedPage, type PoliteFetch, webUrl } from "./politeFetch.js";

/**
 * robots.txt check, wrapped so the rest of the code only sees isAllowed(url).
 * Prudent by decision (2026-12-07): when robots.txt cannot be fetched or
 * parsed, the site is not read. A 404 or 410 means the site has no
 * robots.txt, which RFC 9309 (2.3.1.3) treats as "everything allowed".
 */

export type RobotsRules = { kind: "allowAll" } | { kind: "disallowAll"; reason: string } | { kind: "rules"; isAllowed: (url: string) => boolean };

export type RobotsVerdict = { allowed: true } | { allowed: false; reason: string };

export interface RobotsChecker {
  /** Whether this URL may be read, and why not (for the run log; no URL in it). */
  check(url: string, signal?: AbortSignal): Promise<RobotsVerdict>;
  isAllowed(url: string, signal?: AbortSignal): Promise<boolean>;
}

const NO_ROBOTS_FILE: ReadonlySet<number> = new Set([404, 410]);

/** What one robots.txt answer allows. Pure, so every case is easy to test. */
export function rulesFrom(robotsUrl: string, page: FetchedPage, userAgent: string): RobotsRules {
  if (NO_ROBOTS_FILE.has(page.status)) return { kind: "allowAll" };
  if (page.status < 200 || page.status > 299) return { kind: "disallowAll", reason: `robots.txt HTTP ${page.status}` };
  // An HTML page served as robots.txt (a soft 404) cannot be parsed as rules.
  if (/^\s*</.test(page.body) || page.contentType?.includes("html")) return { kind: "disallowAll", reason: "robots.txt is not a robots file" };
  let robots: ReturnType<typeof robotsParser>;
  try {
    robots = robotsParser(robotsUrl, page.body);
  } catch {
    return { kind: "disallowAll", reason: "robots.txt could not be parsed" };
  }
  // undefined means the URL belongs to another site than this robots.txt: not allowed.
  return { kind: "rules", isAllowed: (url) => robots.isAllowed(url, userAgent) === true };
}

export function createRobotsChecker(fetchPage: PoliteFetch, userAgent: string): RobotsChecker {
  // One robots.txt per origin per run.
  const byOrigin = new Map<string, Promise<RobotsRules>>();

  async function load(origin: string, signal?: AbortSignal): Promise<RobotsRules> {
    const robotsUrl = `${origin}/robots.txt`;
    try {
      return rulesFrom(robotsUrl, await fetchPage(robotsUrl, signal), userAgent);
    } catch (error) {
      // A cancelled run is not a verdict on the site: forget it, so a later run asks again.
      if (signal?.aborted) {
        byOrigin.delete(origin);
        throw error;
      }
      return { kind: "disallowAll", reason: `robots.txt unreachable (${error instanceof Error ? error.message : "unknown error"})` };
    }
  }

  async function check(raw: string, signal?: AbortSignal): Promise<RobotsVerdict> {
    const url = webUrl(raw);
    if (!url) return { allowed: false, reason: "not an http(s) URL" };
    let rules = byOrigin.get(url.origin);
    if (!rules) {
      rules = load(url.origin, signal);
      byOrigin.set(url.origin, rules);
    }
    const result = await rules;
    if (result.kind === "allowAll") return { allowed: true };
    if (result.kind === "disallowAll") return { allowed: false, reason: result.reason };
    return result.isAllowed(url.href) ? { allowed: true } : { allowed: false, reason: "disallowed by robots.txt" };
  }

  return { check, isAllowed: async (url, signal) => (await check(url, signal)).allowed };
}
