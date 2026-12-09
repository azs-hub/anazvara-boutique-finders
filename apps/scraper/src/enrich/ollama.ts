/**
 * Minimal Ollama client. Ollama is a local LLM server (no internet access): we send it text, it
 * answers with JSON that must follow a schema. `fetch` is injected so tests never touch the network.
 */

export interface OllamaSettings {
  /** e.g. http://localhost:11434 */
  host: string;
  model: string;
  temperature: number;
  timeoutMs: number;
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export type OllamaChat = (messages: readonly ChatMessage[], schema: object, signal?: AbortSignal) => Promise<unknown>;

export class OllamaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OllamaError";
  }
}

export function createOllamaChat(settings: OllamaSettings, fetchImpl: typeof fetch = fetch): OllamaChat {
  const url = `${settings.host.replace(/\/+$/, "")}/api/chat`;
  return async (messages, schema, signal) => {
    const timeout = AbortSignal.timeout(settings.timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        body: JSON.stringify({
          model: settings.model,
          messages,
          stream: false,
          think: false,
          format: schema,
          options: { temperature: settings.temperature },
        }),
      });
    } catch (error) {
      throw new OllamaError(`Cannot reach Ollama at ${settings.host}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      throw new OllamaError(`Ollama answered HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const body: unknown = await response.json();
    const content = (body as { message?: { content?: unknown } }).message?.content;
    if (typeof content !== "string") throw new OllamaError("Ollama answer has no message content");
    try {
      return JSON.parse(content) as unknown;
    } catch {
      throw new OllamaError("Ollama answer is not valid JSON");
    }
  };
}
