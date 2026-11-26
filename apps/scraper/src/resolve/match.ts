import type { ResolveConfig, Signals } from "./signals.js";

/** Levenshtein edit distance (insertions, deletions, substitutions). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * Similarity of two normalized names, 0 to 1: 1 - edit distance / longer
 * length, with spaces removed so "villa mor" and "villamor" are equal.
 */
export function nameSimilarity(a: string, b: string): number {
  const x = a.replace(/ /g, "");
  const y = b.replace(/ /g, "");
  const longest = Math.max(x.length, y.length);
  return longest === 0 ? 0 : 1 - editDistance(x, y) / longest;
}

/** Great-circle distance in metres. */
export function distanceM(p: { lat: number; lng: number }, q: { lat: number; lng: number }): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(q.lat - p.lat);
  const dLng = rad(q.lng - p.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(p.lat)) * Math.cos(rad(q.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The shortest distance between any point of one and any point of the other, or undefined. */
export function closestDistanceM(a: Signals["points"], b: Signals["points"]): number | undefined {
  let best: number | undefined;
  for (const p of a) for (const q of b) best = Math.min(best ?? Infinity, distanceM(p, q));
  return best;
}

export type Confidence = "high" | "medium";

export type Comparison =
  | { kind: "match"; confidence: Confidence; reason: string }
  // Logged for review, never merged.
  | { kind: "possible"; reason: string }
  | { kind: "none" };

const HARD_IDENTIFIERS = [
  ["domains", "website domain"],
  ["instagrams", "Instagram handle"],
  ["phones", "phone"],
  ["placeIds", "Maps place id"],
] as const satisfies readonly (readonly [keyof Signals, string])[];

const shared = (a: readonly string[], b: readonly string[]) => a.find((value) => b.includes(value));
// Both sides have values and none in common.
const disagree = (a: readonly string[], b: readonly string[]) =>
  a.length > 0 && b.length > 0 && shared(a, b) === undefined;

const metres = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/**
 * Whether two shops (sightings or businesses) are the same.
 * - HIGH: a hard identifier is equal (website domain, Instagram handle,
 *   phone, Maps place id), unless both have locations further apart than
 *   maxBranchDistanceM: then it is a possible match (branches).
 * - MEDIUM: near-identical names (mergeNameSimilarity), and within
 *   maxDistanceM or the same address, unless a hard identifier or the house
 *   number disagrees: then possible.
 * - Similar names (possibleNameSimilarity) without that: possible. Anything
 *   else: none.
 */
export function compareSignals(a: Signals, b: Signals, config: ResolveConfig): Comparison {
  const distance = closestDistanceM(a.points, b.points);

  for (const [key, label] of HARD_IDENTIFIERS) {
    const value = shared(a[key], b[key]);
    if (value === undefined) continue;
    if (distance !== undefined && distance > config.maxBranchDistanceM) {
      return { kind: "possible", reason: `same ${label} ${value}, but ${metres(distance)} apart` };
    }
    return { kind: "match", confidence: "high", reason: `same ${label} ${value}` };
  }

  const best = Math.max(0, ...a.names.flatMap((x) => b.names.map((y) => nameSimilarity(x, y))));
  if (best < config.possibleNameSimilarity) return { kind: "none" };

  const close = distance !== undefined && distance <= config.maxDistanceM;
  const sameAddress = shared(a.addresses, b.addresses) !== undefined;
  if (!close && !sameAddress) {
    const where = distance === undefined ? "no location on one side" : `${metres(distance)} apart`;
    return { kind: "possible", reason: `similar name, ${where}` };
  }
  if (best < config.mergeNameSimilarity) {
    const where = close && distance !== undefined ? `${metres(distance)} apart` : "same address";
    return { kind: "possible", reason: `names differ slightly, ${where}` };
  }

  const conflict =
    HARD_IDENTIFIERS.map(([key, label]) => (disagree(a[key], b[key]) ? label : undefined)).find(Boolean) ??
    (disagree(a.houseNumbers, b.houseNumbers) ? "house number" : undefined);
  const why = close && distance !== undefined ? `${metres(distance)} apart` : "same address";
  if (conflict !== undefined) return { kind: "possible", reason: `similar name, ${why}, but a different ${conflict}` };
  return { kind: "match", confidence: "medium", reason: `similar name, ${why}` };
}
