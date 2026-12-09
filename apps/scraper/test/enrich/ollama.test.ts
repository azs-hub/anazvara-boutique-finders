import { describe, expect, test } from "vitest";
import { createOllamaChat, OllamaError } from "../../src/enrich/ollama.js";

const settings = { host: "http://ollama.test:11434/", model: "m", temperature: 0, timeoutMs: 1000 };
const messages = [{ role: "user" as const, content: "hi" }];

describe("createOllamaChat", () => {
  test("posts to /api/chat with the schema as format and returns the parsed content", async () => {
    let seen: { url: string; body: Record<string, unknown> } | undefined;
    const fakeFetch = ((url: string, init: RequestInit) => {
      seen = { url, body: JSON.parse(init.body as string) as Record<string, unknown> };
      return Promise.resolve(new Response(JSON.stringify({ message: { content: '{"a":1}' } })));
    }) as unknown as typeof fetch;
    const result = await createOllamaChat(settings, fakeFetch)(messages, { type: "object" });
    expect(result).toEqual({ a: 1 });
    expect(seen?.url).toBe("http://ollama.test:11434/api/chat");
    expect(seen?.body).toMatchObject({ model: "m", stream: false, think: false, format: { type: "object" }, options: { temperature: 0 } });
  });

  test("explains an unreachable server, an HTTP error and bad JSON", async () => {
    const down = (() => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    await expect(createOllamaChat(settings, down)(messages, {})).rejects.toThrow(/Cannot reach Ollama/);
    const http = (() => Promise.resolve(new Response("nope", { status: 500 }))) as unknown as typeof fetch;
    await expect(createOllamaChat(settings, http)(messages, {})).rejects.toThrow(OllamaError);
    const bad = (() => Promise.resolve(new Response(JSON.stringify({ message: { content: "not json" } })))) as unknown as typeof fetch;
    await expect(createOllamaChat(settings, bad)(messages, {})).rejects.toThrow(/not valid JSON/);
  });
});
