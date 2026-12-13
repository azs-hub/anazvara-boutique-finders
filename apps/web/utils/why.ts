/**
 * Turns the "Why this score" text written by the scraper (whyText in apps/scraper/src/export/priorityCsv.ts)
 * into lines a person can read. The scraper writes one string like
 *   `FLAG possible chain (...); multiBrand: yes "quote"; unknown: independent`
 * and nothing else changes it, so the front takes it apart again instead of asking the scraper for a new format.
 * Anything it does not recognise stays as a plain note: nothing is ever dropped.
 */
export type WhyItem =
  | { kind: "fact"; label: string; answer: "yes" | "no"; quote: string; tone: "good" | "bad" }
  | { kind: "flag"; text: string }
  | { kind: "unknown"; labels: string[] }
  | { kind: "note"; text: string };

// Facts asked to the model. For these, "yes" is a warning, not a plus.
const FACT_LABELS: Record<string, { label: string; tone: "good" | "bad" }> = {
  sellsFashionOrLifestyle: { label: "Sells fashion or lifestyle", tone: "good" },
  multiBrand: { label: "Several brands", tone: "good" },
  womenswearOrLifestyle: { label: "Women's wear or lifestyle", tone: "good" },
  craftOrEthical: { label: "Craft or ethical", tone: "good" },
  cottonBlockPrintOrLinen: { label: "Cotton, block print or linen", tone: "good" },
  luxuryOrBridal: { label: "Luxury or bridal", tone: "bad" },
  chainOrSingleBrand: { label: "Chain or single brand", tone: "bad" },
  touristSouvenir: { label: "Tourist souvenirs", tone: "bad" },
};

/** "cottonBlockPrint" -> "Cotton block print". Used for names this file does not know. */
export function humanize(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Split only where a new part starts, because a quote may itself contain "; ".
const PART_START = /; (?=(?:FLAG |unknown: |[A-Za-z]+: (?:yes|no) "))/;
const FACT = /^([A-Za-z]+): (yes|no) "([\s\S]*)"$/;

export function parseWhy(text: string | null): WhyItem[] {
  if (!text || text.trim() === "") return [];
  return text.split(PART_START).map((part): WhyItem => {
    const fact = FACT.exec(part);
    if (fact) {
      const [, name = "", answer = "yes", quote = ""] = fact;
      const known = FACT_LABELS[name];
      return {
        kind: "fact",
        label: known?.label ?? humanize(name),
        answer: answer === "no" ? "no" : "yes",
        quote,
        tone: known?.tone ?? "good",
      };
    }
    if (part.startsWith("FLAG ")) return { kind: "flag", text: part.slice(5) };
    if (part.startsWith("unknown: ")) {
      const names = part.slice(9).split(",").map((name) => name.trim()).filter(Boolean);
      return { kind: "unknown", labels: names.map((name) => FACT_LABELS[name]?.label ?? humanize(name)) };
    }
    return { kind: "note", text: part };
  });
}
