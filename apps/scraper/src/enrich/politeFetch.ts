import { setTimeout as delay } from "node:timers/promises";

/**
 * Fetches shop web pages politely (tech spec 5.3): one request at a time,
 * at least minDelayPerHostMs between two requests to the same host, a
 * timeout, a byte cap and an identifiable User-Agent. Error messages never
 * contain the URL: a shop's address may come from Places (main spec 7.1).
 */

export interface PoliteFetchOptions {
  userAgent: string;
  minDelayPerHostMs: number;
  timeoutMs: number;
  maxBytes: number;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface FetchedPage {
  /** The URL asked for. */
  url: string;
  /** The URL after redirects. */
  finalUrl: string;
  status: number;
  contentType: string | null;
  /** At most maxBytes bytes of the body, decoded as UTF-8. */
  body: string;
  /** True when the body was cut at maxBytes. */
  truncated: boolean;
}

export type PoliteFetch = (url: string, signal?: AbortSignal) => Promise<FetchedPage>;

export class FetchError extends Error {
  override name = "FetchError";
}

/** An http(s) URL, or undefined for anything else (mailto:, javascript:, garbage). */
export function webUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Reads at most maxBytes of a body, then stops the download. */
export async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!body) return { bytes: new Uint8Array(), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - total;
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room));
      total += room;
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

const abortableSleep = (ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal });

export function createPoliteFetch(options: PoliteFetchOptions): PoliteFetch {
  const fetchFn = options.fetch ?? fetch;
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const lastRequestAt = new Map<string, number>();
  // One request at a time across all hosts.
  let queue: Promise<unknown> = Promise.resolve();

  async function fetchOne(raw: string, signal?: AbortSignal): Promise<FetchedPage> {
    const url = webUrl(raw);
    if (!url) throw new FetchError("not an http(s) URL");
    signal?.throwIfAborted();

    const last = lastRequestAt.get(url.host);
    const wait = last === undefined ? 0 : last + options.minDelayPerHostMs - now();
    if (wait > 0) await sleep(wait, signal);
    lastRequestAt.set(url.host, now());

    const timeout = AbortSignal.timeout(options.timeoutMs);
    let response: Response;
    try {
      response = await fetchFn(url, {
        headers: { "User-Agent": options.userAgent, Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1" },
        redirect: "follow",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new FetchError(`no answer within ${options.timeoutMs} ms`);
      throw new FetchError(`request failed: ${error instanceof Error ? error.name : "unknown error"}`);
    }
    const { bytes, truncated } = await readCapped(response.body, options.maxBytes);
    return {
      url: raw,
      finalUrl: response.url || url.href,
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: new TextDecoder().decode(bytes),
      truncated,
    };
  }

  return (url, signal) => {
    const run = () => fetchOne(url, signal);
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  };
}
