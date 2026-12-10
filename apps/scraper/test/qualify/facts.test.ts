import { describe, expect, test } from "vitest";
import type { OllamaChat } from "../../src/enrich/ollama.js";
import { checkAnswer, FACT_NAMES, MIN_TEXT_LENGTH, qualifyText, unknownFacts } from "../../src/qualify/facts.js";

const TEXT = "Welcome to Bloom, a boutique with handmade block-print dresses from small Indian designers. ".repeat(4);

function answer(overrides: Record<string, { answer: string; quote: string }> = {}) {
  const base = Object.fromEntries(FACT_NAMES.map((name) => [name, { answer: "unknown", quote: "" }]));
  return { ...base, ...overrides };
}

describe("checkAnswer", () => {
  test("keeps a yes whose quote is in the text, ignoring case and spacing", () => {
    const { facts, downgraded } = checkAnswer(
      answer({ craftOrEthical: { answer: "yes", quote: "HANDMADE  block-print dresses" } }),
      TEXT,
    );
    expect(facts.craftOrEthical.answer).toBe("yes");
    expect(downgraded).toEqual([]);
  });

  test("turns a yes with an invented quote into unknown", () => {
    const { facts, downgraded } = checkAnswer(answer({ multiBrand: { answer: "yes", quote: "we stock 40 brands" } }), TEXT);
    expect(facts.multiBrand).toEqual({ answer: "unknown", quote: "" });
    expect(downgraded).toEqual(["multiBrand"]);
  });

  test("turns a no into unknown, even with a quote that is in the text", () => {
    const { facts, downgraded } = checkAnswer(answer({ touristSouvenir: { answer: "no", quote: "handmade block-print dresses" } }), TEXT);
    expect(facts.touristSouvenir).toEqual({ answer: "unknown", quote: "" });
    expect(downgraded).toEqual([]);
  });

  test("rejects an answer that does not follow the schema", () => {
    expect(() => checkAnswer({ multiBrand: "yes" }, TEXT)).toThrow();
  });
});

describe("qualifyText", () => {
  test("does not call the model when the text is too short", async () => {
    const chat: OllamaChat = () => Promise.reject(new Error("should not be called"));
    const result = await qualifyText("x".repeat(MIN_TEXT_LENGTH - 1), chat);
    expect(result.textSufficient).toBe(false);
    expect(result.facts).toEqual(unknownFacts());
  });

  test("asks the model and checks the quotes", async () => {
    const chat: OllamaChat = () => Promise.resolve(answer({ craftOrEthical: { answer: "yes", quote: "handmade block-print dresses" } }));
    const result = await qualifyText(TEXT, chat);
    expect(result.textSufficient).toBe(true);
    expect(result.facts.craftOrEthical.quote).toBe("handmade block-print dresses");
  });
});
