import { describe, expect, test } from "vitest";
import { FetchError, readCapped, webUrl } from "../../src/enrich/politeFetch.js";
import { html, siteFetch, testClock, testPoliteFetch, USER_AGENT } from "./sites.js";

const HOME = "https://shop.example/";
const ABOUT = "https://shop.example/pages/about";
const OTHER = "https://other.example/";

describe("webUrl", () => {
  test("keeps http and https only", () => {
    expect(webUrl("https://shop.example/a")?.href).toBe("https://shop.example/a");
    expect(webUrl("http://shop.example")?.href).toBe("http://shop.example/");
    expect(webUrl("mailto:hello@shop.example")).toBeUndefined();
    expect(webUrl("javascript:alert(1)")).toBeUndefined();
    expect(webUrl("not a url")).toBeUndefined();
  });
});

describe("readCapped", () => {
  const stream = (...chunks: string[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });

  test("reads the whole body under the cap", async () => {
    const { bytes, truncated } = await readCapped(stream("abc", "def"), 10);
    expect(new TextDecoder().decode(bytes)).toBe("abcdef");
    expect(truncated).toBe(false);
  });

  test("stops at the cap, even inside a chunk", async () => {
    const { bytes, truncated } = await readCapped(stream("abc", "def", "ghi"), 5);
    expect(new TextDecoder().decode(bytes)).toBe("abcde");
    expect(truncated).toBe(true);
  });

  test("no body is an empty page", async () => {
    expect(await readCapped(null, 5)).toEqual({ bytes: new Uint8Array(), truncated: false });
  });
});

describe("createPoliteFetch", () => {
  test("sends the identifiable User-Agent and returns status, type and body", async () => {
    let sent: Headers | undefined;
    const fetchFn: typeof fetch = (_input, init) => {
      sent = new Headers(init?.headers);
      return Promise.resolve(html("<title>Shop</title>"));
    };
    const page = await testPoliteFetch(fetchFn)(HOME);

    expect(sent?.get("user-agent")).toBe(USER_AGENT);
    expect(page).toEqual({
      url: HOME,
      finalUrl: HOME,
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: "<title>Shop</title>",
      truncated: false,
    });
  });

  test("waits 1 s between two requests to the same host, not between hosts", async () => {
    const { fetch } = siteFetch({ [HOME]: () => html("home"), [ABOUT]: () => html("about"), [OTHER]: () => html("other") });
    const clock = testClock();
    const get = testPoliteFetch(fetch, clock);

    await get(HOME);
    await get(OTHER);
    await get(ABOUT);

    expect(clock.waits).toEqual([1000]);
  });

  test("no wait once the delay has passed by itself", async () => {
    const { fetch } = siteFetch({ [HOME]: () => html("home"), [ABOUT]: () => html("about") });
    const clock = testClock();
    const get = testPoliteFetch(fetch, clock);
    await get(HOME);
    await clock.sleep(5000);
    clock.waits.length = 0;

    await get(ABOUT);

    expect(clock.waits).toEqual([]);
  });

  test("one request at a time, even when called in parallel", async () => {
    let active = 0;
    let most = 0;
    const fetchFn: typeof fetch = async () => {
      active++;
      most = Math.max(most, active);
      await Promise.resolve();
      active--;
      return html("ok");
    };
    const get = testPoliteFetch(fetchFn);

    await Promise.all([get(HOME), get(OTHER), get(ABOUT)]);

    expect(most).toBe(1);
  });

  test("cuts the body at maxBytes and says so", async () => {
    const { fetch } = siteFetch({ [HOME]: () => html("x".repeat(5000)) });
    const page = await testPoliteFetch(fetch)(HOME);

    expect(page.body).toHaveLength(1024);
    expect(page.truncated).toBe(true);
  });

  test("refuses a URL that is not http(s), without sending anything", async () => {
    const { fetch, requests } = siteFetch({});

    await expect(testPoliteFetch(fetch)("ftp://shop.example/")).rejects.toThrow(FetchError);
    expect(requests).toEqual([]);
  });

  test("a failure or a timeout gives a FetchError whose message has no URL", async () => {
    const failing = siteFetch({
      [HOME]: () => {
        throw new TypeError("fetch failed for https://shop.example/");
      },
    });
    const error = await testPoliteFetch(failing.fetch)(HOME).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FetchError);
    expect((error as Error).message).not.toContain("shop.example");

    const never: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const timedOut = await testPoliteFetch(never, testClock(), { timeoutMs: 10 })(HOME).catch((caught: unknown) => caught);
    expect(timedOut).toBeInstanceOf(FetchError);
    expect((timedOut as Error).message).toBe("no answer within 10 ms");
  });

  test("one failing site does not block the next request", async () => {
    const { fetch } = siteFetch({
      [HOME]: () => {
        throw new TypeError("fetch failed");
      },
      [OTHER]: () => html("other"),
    });
    const get = testPoliteFetch(fetch);

    await expect(get(HOME)).rejects.toThrow(FetchError);
    await expect(get(OTHER)).resolves.toMatchObject({ status: 200, body: "other" });
  });
});
