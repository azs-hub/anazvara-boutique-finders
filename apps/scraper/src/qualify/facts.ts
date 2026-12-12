import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChatMessage, OllamaChat } from "../enrich/ollama.js";

/** Bump when the prompt or the facts change: older answers are then asked again. */
export const PROMPT_VERSION = 4;
/** Below this many characters a homepage says too little to judge (often a JavaScript-only site). */
export const MIN_TEXT_LENGTH = 200;

/** Facts we ask about. Each is judged from the site text only; the tier is computed later by our rules. */
export const FACT_NAMES = [
  "sellsFashionOrLifestyle",
  "multiBrand",
  "chainOrSingleBrand",
  "womenswearOrLifestyle",
  "craftOrEthical",
  "touristSouvenir",
  "luxuryOrBridal",
  "cottonBlockPrintOrLinen",
] as const;
export type FactName = (typeof FACT_NAMES)[number];

const FACT_QUESTIONS: Record<FactName, string> = {
  sellsFashionOrLifestyle: "Is it a shop that sells clothing, accessories, jewellery, textiles or home and lifestyle goods to customers (not a restaurant, salon, studio, directory or news site)?",
  multiBrand: "Does the shop sell several brands or designers made by other people (a multi-brand boutique or concept store)? Answer yes also when the text names at least two different designers or brands it sells; quote the part that names them.",
  chainOrSingleBrand: "Is it a chain, a franchise, or a shop selling only its own single brand?",
  womenswearOrLifestyle: "Does it sell womenswear, or a fashion and lifestyle mix?",
  craftOrEthical: "Does it say it sells handmade, artisan, block-print, ethical, sustainable or slow-fashion products?",
  touristSouvenir: "Does it look like a cheap souvenir or beachwear shop for tourists?",
  luxuryOrBridal: "Is it a luxury, couture, bridal or wedding-wear shop (for example wedding couture, bridal lehengas, luxury designer labels)?",
  cottonBlockPrintOrLinen: "Does it say it sells clothing (dresses, tops, kurtas, shirts, co-ords) made of cotton, linen or other natural fabric, or with block-print or hand-printed fabric? Bed linen, towels and other home textiles do not count.",
};

export type Answer = "yes" | "no" | "unknown";
export interface Fact {
  answer: Answer;
  /** Words copied from the site text that justify a "yes" or a "no". Empty when unknown. */
  quote: string;
}
export type Facts = Record<FactName, Fact>;

export interface Qualification {
  promptVersion: number;
  textHash: string;
  /** False when the text was too short: no model call was made and every fact is unknown. */
  textSufficient: boolean;
  facts: Facts;
  /** Answers changed to "unknown" because their quote is not in the text. */
  downgraded: FactName[];
}

const factSchema = z.object({ answer: z.enum(["yes", "no", "unknown"]), quote: z.string() });
const answerSchema = z.object(Object.fromEntries(FACT_NAMES.map((name) => [name, factSchema])) as Record<FactName, typeof factSchema>);

/** JSON schema sent to Ollama (structured output): the model can only answer in this shape. */
export const OLLAMA_SCHEMA = z.toJSONSchema(answerSchema) as object;

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function squashed(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

export function unknownFacts(): Facts {
  return Object.fromEntries(FACT_NAMES.map((name) => [name, { answer: "unknown", quote: "" }])) as Facts;
}

export function buildMessages(text: string): ChatMessage[] {
  const questions = FACT_NAMES.map((name) => `- ${name}: ${FACT_QUESTIONS[name]}`).join("\n");
  return [
    {
      role: "system",
      content:
        "You read the text of a shop website and answer questions about the shop. " +
        "Use only the text. Answer yes only when the text says it directly; otherwise answer unknown. " +
        "For yes, give a short quote copied exactly from the text that says it directly; for unknown leave the quote empty. " +
        "Never invent a quote. Do not use copyright lines, menus, slogans or greetings as a quote. " +
        "If the text only hints at the answer, answer unknown.",
    },
    { role: "user", content: `Questions:\n${questions}\n\nWebsite text:\n"""\n${text}\n"""` },
  ];
}

/**
 * Checks the model answer. Pure function. Only a "yes" with a quote found in the text is kept: a small
 * model can make up a quote. A "no" is never kept (it said nothing useful in the first real run), so
 * it becomes "unknown": the text not saying something is not proof that it is false.
 */
export function checkAnswer(raw: unknown, text: string): { facts: Facts; downgraded: FactName[] } {
  const parsed = answerSchema.parse(raw);
  const haystack = squashed(text);
  const facts = unknownFacts();
  const downgraded: FactName[] = [];
  for (const name of FACT_NAMES) {
    const { answer, quote } = parsed[name];
    if (answer !== "yes") continue;
    const needle = squashed(quote);
    if (needle.length >= 3 && haystack.includes(needle)) facts[name] = { answer, quote: quote.trim() };
    else downgraded.push(name);
  }
  return { facts, downgraded };
}

export async function qualifyText(text: string, chat: OllamaChat, signal?: AbortSignal): Promise<Qualification> {
  const textHash = hashText(text);
  if (text.trim().length < MIN_TEXT_LENGTH) {
    return { promptVersion: PROMPT_VERSION, textHash, textSufficient: false, facts: unknownFacts(), downgraded: [] };
  }
  const { facts, downgraded } = checkAnswer(await chat(buildMessages(text), OLLAMA_SCHEMA, signal), text);
  return { promptVersion: PROMPT_VERSION, textHash, textSufficient: true, facts, downgraded };
}
