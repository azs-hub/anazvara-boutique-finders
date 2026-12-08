import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { createSiteReader } from "../../src/enrich/siteReader.js";

const settings = loadConfig().app.fetch;
const html = `<html><head><title>Rang Studio</title></head><body><a href="https://instagram.com/rang.studio">ig</a></body></html>`;

/** A fake web: robots.txt and one page, recording every request. */
function fakeWeb(robots: string) {
  const requests: { url: string; userAgent: string | null }[] = [];
  const fetchFake = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    requests.push({ url, userAgent: new Headers(init?.headers).get("user-agent") });
    const body = url.endsWith("/robots.txt") ? robots : html;
    const type = url.endsWith("/robots.txt") ? "text/plain" : "text/html";
    return Promise.resolve(new Response(body, { status: 200, headers: { "content-type": type } }));
  }) as typeof fetch;
  return { fetch: fetchFake, requests };
}

describe("createSiteReader", () => {
  test("asks robots.txt first, then reads the page with our User-Agent", async () => {
    const web = fakeWeb("User-agent: *\nAllow: /");
    const read = createSiteReader(settings, { fetch: web.fetch, sleep: () => Promise.resolve() });

    const result = await read("https://rang.example/");

    expect(result).toMatchObject({ status: "read", info: { name: "Rang Studio", instagram: "rang.studio" } });
    expect(web.requests.map((request) => request.url)).toEqual(["https://rang.example/robots.txt", "https://rang.example/"]);
    expect(web.requests.every((request) => request.userAgent === settings.userAgent)).toBe(true);
  });

  test("a site that disallows us is never fetched", async () => {
    const web = fakeWeb("User-agent: *\nDisallow: /");
    const read = createSiteReader(settings, { fetch: web.fetch, sleep: () => Promise.resolve() });

    const result = await read("https://rang.example/");

    expect(result.status).toBe("blocked");
    expect(web.requests.map((request) => request.url)).toEqual(["https://rang.example/robots.txt"]);
  });
});
