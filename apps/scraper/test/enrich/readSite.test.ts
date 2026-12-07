import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { FetchedPage, PoliteFetch } from "../../src/enrich/politeFetch.js";
import { createRobotsChecker } from "../../src/enrich/robots.js";
import { readSite } from "../../src/enrich/readSite.js";
import { html, plain, ROBOTS_SHOP, siteFetch, testPoliteFetch, USER_AGENT } from "./sites.js";

const HOME = readFileSync(new URL("../fixtures/sites/shop-jsonld.html", import.meta.url), "utf8");

function page(url: string, status: number, body: string, contentType: string): FetchedPage {
  return { url, finalUrl: url, status, contentType, body, truncated: false };
}

function deps(routes: Record<string, () => Response>) {
  const web = siteFetch(routes);
  const fetchPage = testPoliteFetch(web.fetch, undefined, { maxBytes: 100_000 });
  return { web, deps: { fetchPage, robots: createRobotsChecker(fetchPage, USER_AGENT) } };
}

describe("readSite", () => {
  test("checks robots.txt first, then reads the homepage once", async () => {
    const { web, deps: d } = deps({
      "https://shop.example/robots.txt": () => plain(ROBOTS_SHOP),
      "https://shop.example/": () => html(HOME),
    });

    const result = await readSite("https://shop.example", d);

    expect(result).toMatchObject({ status: "read", info: { name: "Rang Studio", instagram: "rang.studio" } });
    expect(web.requests).toEqual(["https://shop.example/robots.txt", "https://shop.example/"]);
  });

  test("a page robots.txt disallows is never requested", async () => {
    const { web, deps: d } = deps({
      "https://shop.example/robots.txt": () => plain("User-agent: *\nDisallow: /\n"),
      "https://shop.example/": () => html(HOME),
    });

    expect(await readSite("https://shop.example/", d)).toEqual({ status: "blocked", reason: "disallowed by robots.txt" });
    expect(web.requests).toEqual(["https://shop.example/robots.txt"]);
  });

  test("prudent: an unreadable robots.txt (403) blocks the site", async () => {
    const { web, deps: d } = deps({
      "https://shop.example/robots.txt": () => plain("forbidden", 403),
      "https://shop.example/": () => html(HOME),
    });

    expect(await readSite("https://shop.example/", d)).toEqual({ status: "blocked", reason: "robots.txt HTTP 403" });
    expect(web.requests).toEqual(["https://shop.example/robots.txt"]);
  });

  test("a missing robots.txt (404) allows reading", async () => {
    const { deps: d } = deps({ "https://shop.example/": () => html(HOME) });

    expect(await readSite("https://shop.example/", d)).toMatchObject({ status: "read" });
  });

  test("failures are reported without the URL in the reason", async () => {
    const { deps: d } = deps({
      "https://shop.example/": () => html("gone", 404),
      "https://pdf.example/": () => new Response("%PDF", { headers: { "Content-Type": "application/pdf" } }),
      "https://down.example/": () => {
        throw new Error("boom https://down.example/");
      },
    });

    expect(await readSite("https://shop.example/", d)).toEqual({ status: "failed", reason: "HTTP 404" });
    expect(await readSite("https://pdf.example/", d)).toEqual({ status: "failed", reason: "not an HTML page" });
    const down = await readSite("https://down.example/", d);
    expect(down).toMatchObject({ status: "failed" });
    expect(JSON.stringify(down)).not.toContain("down.example");
    expect(await readSite("mailto:a@b.example", d)).toEqual({ status: "failed", reason: "not an http(s) URL" });
  });

  test("a redirect to a site whose robots.txt says no is not used", async () => {
    const pages: Record<string, FetchedPage> = {
      "https://a.example/robots.txt": page("https://a.example/robots.txt", 404, "", "text/plain"),
      "https://b.example/robots.txt": page("https://b.example/robots.txt", 200, "User-agent: *\nDisallow: /\n", "text/plain"),
      "https://a.example/": { ...page("https://a.example/", 200, HOME, "text/html"), finalUrl: "https://b.example/" },
    };
    const fetchPage: PoliteFetch = (url) => Promise.resolve(pages[url] ?? page(url, 404, "", "text/plain"));

    const result = await readSite("https://a.example/", { fetchPage, robots: createRobotsChecker(fetchPage, USER_AGENT) });

    expect(result).toEqual({ status: "blocked", reason: "redirect: disallowed by robots.txt" });
  });
});
