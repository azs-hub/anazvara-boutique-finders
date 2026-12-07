import { FetchError, webUrl, type PoliteFetch } from "./politeFetch.js";
import type { RobotsChecker } from "./robots.js";
import { extractSiteInfo, type SiteInfo } from "./extract.js";

/**
 * Reads one shop homepage: robots.txt first, then one polite fetch, then extraction.
 * Homepage only for now (config fetch.maxPagesPerSite allows more later). Reasons never contain the
 * URL: a shop's address may come from Places (main spec 7.1).
 */

export type SiteRead =
  | { status: "read"; info: SiteInfo }
  | { status: "blocked"; reason: string }
  | { status: "failed"; reason: string };

export interface SiteReaderDeps {
  robots: RobotsChecker;
  fetchPage: PoliteFetch;
}

export async function readSite(url: string, deps: SiteReaderDeps, signal?: AbortSignal): Promise<SiteRead> {
  const target = webUrl(url);
  if (!target) return { status: "failed", reason: "not an http(s) URL" };

  const verdict = await deps.robots.check(target.href, signal);
  if (!verdict.allowed) return { status: "blocked", reason: verdict.reason };

  let page;
  try {
    page = await deps.fetchPage(target.href, signal);
  } catch (error) {
    if (signal?.aborted) throw error;
    return { status: "failed", reason: error instanceof FetchError ? error.message : "request failed" };
  }

  // A redirect to another site is read only if that site's robots.txt allows it too. The page was
  // already downloaded by then (politeFetch follows redirects), so the data is simply not used.
  const final = webUrl(page.finalUrl);
  if (final && final.origin !== target.origin) {
    const finalVerdict = await deps.robots.check(final.href, signal);
    if (!finalVerdict.allowed) return { status: "blocked", reason: `redirect: ${finalVerdict.reason}` };
  }

  if (page.status < 200 || page.status > 299) return { status: "failed", reason: `HTTP ${page.status}` };
  if (page.contentType !== null && !/html/i.test(page.contentType)) return { status: "failed", reason: "not an HTML page" };

  return { status: "read", info: extractSiteInfo(page.body, page.finalUrl) };
}
