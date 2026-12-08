import type { Config } from "@anazvara/shared";
import { createPoliteFetch } from "./politeFetch.js";
import { createRobotsChecker } from "./robots.js";
import { readSite, type SiteRead } from "./readSite.js";

/** What discover needs to read one shop site. */
export type SiteReader = (url: string, signal?: AbortSignal) => Promise<SiteRead>;

export interface SiteReaderOptions {
  /** Tests give a fake fetch: nothing here touches the network on its own. */
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * The real site reader: one polite fetch (identifiable User-Agent, one request at a time, delay per
 * host, timeout, byte cap) shared by the pages and the robots.txt checks, so the delay covers both.
 * robots.txt is always respected (project rule), whatever config.fetch.respectRobots says.
 */
export function createSiteReader(settings: Config["app"]["fetch"], options: SiteReaderOptions = {}): SiteReader {
  const fetchPage = createPoliteFetch({
    userAgent: settings.userAgent,
    minDelayPerHostMs: settings.minDelayPerHostMs,
    timeoutMs: settings.timeoutMs,
    maxBytes: settings.maxBytes,
    ...(options.fetch !== undefined && { fetch: options.fetch }),
    ...(options.sleep !== undefined && { sleep: options.sleep }),
  });
  const robots = createRobotsChecker(fetchPage, settings.userAgent);
  return (url, signal) => readSite(url, { robots, fetchPage }, signal);
}
