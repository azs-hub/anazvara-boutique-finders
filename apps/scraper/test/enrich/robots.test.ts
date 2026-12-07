import { describe, expect, test } from "vitest";
import type { FetchedPage } from "../../src/enrich/politeFetch.js";
import { createRobotsChecker, rulesFrom } from "../../src/enrich/robots.js";
import { html, plain, ROBOTS_SHOP, siteFetch, testPoliteFetch, USER_AGENT } from "./sites.js";

const ROBOTS = "https://shop.example/robots.txt";
const page = (status: number, body = "", contentType = "text/plain"): FetchedPage => ({
  url: ROBOTS,
  finalUrl: ROBOTS,
  status,
  contentType,
  body,
  truncated: false,
});

describe("rulesFrom", () => {
  test("no robots.txt (404, 410) means everything is allowed (RFC 9309)", () => {
    expect(rulesFrom(ROBOTS, page(404), USER_AGENT)).toEqual({ kind: "allowAll" });
    expect(rulesFrom(ROBOTS, page(410), USER_AGENT)).toEqual({ kind: "allowAll" });
  });

  test("prudent: any other error status blocks the site", () => {
    for (const status of [401, 403, 429, 500, 503]) {
      expect(rulesFrom(ROBOTS, page(status), USER_AGENT)).toEqual({ kind: "disallowAll", reason: `robots.txt HTTP ${status}` });
    }
  });

  test("prudent: an HTML page served as robots.txt cannot be parsed, so the site is blocked", () => {
    expect(rulesFrom(ROBOTS, page(200, "<!doctype html><title>Home</title>", "text/html"), USER_AGENT)).toMatchObject({ kind: "disallowAll" });
    expect(rulesFrom(ROBOTS, page(200, "  <html></html>"), USER_AGENT)).toMatchObject({ kind: "disallowAll" });
  });

  test("an empty robots.txt allows everything", () => {
    const rules = rulesFrom(ROBOTS, page(200, ""), USER_AGENT);
    expect(rules.kind === "rules" && rules.isAllowed("https://shop.example/pages/contact")).toBe(true);
  });

  test("applies the * group: Disallow and Allow", () => {
    const rules = rulesFrom(ROBOTS, page(200, ROBOTS_SHOP), USER_AGENT);
    if (rules.kind !== "rules") throw new Error("expected rules");

    expect(rules.isAllowed("https://shop.example/")).toBe(true);
    expect(rules.isAllowed("https://shop.example/pages/about")).toBe(true);
    expect(rules.isAllowed("https://shop.example/cart")).toBe(false);
    expect(rules.isAllowed("https://shop.example/checkout/step-1")).toBe(false);
  });

  test("a group naming our product token applies to us, other bots' groups do not", () => {
    const body = "User-agent: AnazvaraStockistFinder\nDisallow: /\n\nUser-agent: *\nAllow: /\n";
    const ours = rulesFrom(ROBOTS, page(200, body), USER_AGENT);
    expect(ours.kind === "rules" && ours.isAllowed("https://shop.example/")).toBe(false);

    const theirs = rulesFrom(ROBOTS, page(200, ROBOTS_SHOP), "BadBot/2.0");
    expect(theirs.kind === "rules" && theirs.isAllowed("https://shop.example/")).toBe(false);
  });

  test("a URL on another site is not allowed by this robots.txt", () => {
    const rules = rulesFrom(ROBOTS, page(200, ROBOTS_SHOP), USER_AGENT);
    expect(rules.kind === "rules" && rules.isAllowed("https://other.example/")).toBe(false);
  });
});

describe("createRobotsChecker", () => {
  test("reads robots.txt once per site, then checks every URL against it", async () => {
    const { fetch, requests } = siteFetch({ [ROBOTS]: () => plain(ROBOTS_SHOP) });
    const robots = createRobotsChecker(testPoliteFetch(fetch), USER_AGENT);

    expect(await robots.isAllowed("https://shop.example/")).toBe(true);
    expect(await robots.check("https://shop.example/cart")).toEqual({ allowed: false, reason: "disallowed by robots.txt" });
    expect(await robots.isAllowed("https://shop.example/pages/contact")).toBe(true);
    expect(requests).toEqual([ROBOTS]);
  });

  test("http and https are two sites, each with its own robots.txt", async () => {
    const { fetch, requests } = siteFetch({ [ROBOTS]: () => plain(ROBOTS_SHOP) });
    const robots = createRobotsChecker(testPoliteFetch(fetch), USER_AGENT);

    await robots.isAllowed("https://shop.example/");
    await robots.isAllowed("http://shop.example/");

    expect(requests).toEqual([ROBOTS, "http://shop.example/robots.txt"]);
  });

  test("no robots.txt (404): the site may be read", async () => {
    const { fetch } = siteFetch({});
    const robots = createRobotsChecker(testPoliteFetch(fetch), USER_AGENT);

    expect(await robots.check("https://shop.example/")).toEqual({ allowed: true });
  });

  test("prudent: robots.txt unreachable or a soft 404 in HTML, the site is not read; the reason has no URL", async () => {
    const { fetch } = siteFetch({
      [ROBOTS]: () => {
        throw new TypeError("getaddrinfo ENOTFOUND shop.example");
      },
      "https://soft404.example/robots.txt": () => html("<html><body>Welcome</body></html>"),
    });
    const robots = createRobotsChecker(testPoliteFetch(fetch), USER_AGENT);

    const unreachable = await robots.check("https://shop.example/");
    expect(unreachable.allowed).toBe(false);
    expect(!unreachable.allowed && unreachable.reason).toMatch(/^robots\.txt unreachable/);
    expect(JSON.stringify(unreachable)).not.toContain("shop.example");

    expect(await robots.check("https://soft404.example/")).toEqual({ allowed: false, reason: "robots.txt is not a robots file" });
  });

  test("a URL that is not http(s) is never allowed, and nothing is fetched", async () => {
    const { fetch, requests } = siteFetch({});
    const robots = createRobotsChecker(testPoliteFetch(fetch), USER_AGENT);

    expect(await robots.check("mailto:hello@shop.example")).toEqual({ allowed: false, reason: "not an http(s) URL" });
    expect(requests).toEqual([]);
  });
});
