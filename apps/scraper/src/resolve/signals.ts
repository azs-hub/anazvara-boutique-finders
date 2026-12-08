import type { AppConfig } from "@anazvara/shared";
import { instagramHandle } from "../providers/normalize.js";
import { normalize } from "./chains.js";

/** What the matcher compares. Every list is normalized and has no duplicates. */
export interface Signals {
  /** Normalized names (normalize from chains.ts). */
  names: string[];
  /** Website hosts without "www.", shared hosts (social networks, link pages) left out. */
  domains: string[];
  instagrams: string[];
  /** The last phoneMatchDigits digits of each phone. */
  phones: string[];
  /** Google Maps place ids. */
  placeIds: string[];
  /** Normalized addresses. */
  addresses: string[];
  /** Normalized house numbers, used only to veto a merge. */
  houseNumbers: string[];
  points: { lat: number; lng: number }[];
}

export type ResolveConfig = AppConfig["resolve"];

/** What signals are read from: a sightings row. */
export interface SightingInput {
  source: string;
  externalId: string;
  name: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  website: string | null;
  instagram: string | null;
  rawJson: unknown;
}

/** What signals are read from: a businesses row, user overrides already applied. */
export interface BusinessInput {
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  websiteDomain: string | null;
  instagram: string | null;
  mapsPlaceId: string | null;
}

export const EMPTY_SIGNALS: Signals = {
  names: [],
  domains: [],
  instagrams: [],
  phones: [],
  placeIds: [],
  addresses: [],
  houseNumbers: [],
  points: [],
};

const unique = (values: readonly (string | undefined)[]): string[] => [
  ...new Set(values.filter((value): value is string => value !== undefined && value !== "")),
];

export const tagsOf = (raw: unknown): Record<string, unknown> =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

export const tagText = (tags: Record<string, unknown>, key: string): string | undefined => {
  const value = tags[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/**
 * The host of a website, lower case and without "www.", or undefined when it
 * is not a URL or is a shared host (or a subdomain of one), e.g. instagram.com.
 */
export function websiteDomain(website: string | null | undefined, sharedDomains: readonly string[]): string | undefined {
  const text = website?.trim();
  if (!text) return undefined;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  host = host.replace(/^www\./, "").replace(/\.$/, "");
  if (!host.includes(".")) return undefined;
  const shared = sharedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  return shared ? undefined : host;
}

/**
 * Each phone in a value (OSM separates several with ";"), digits only, cut to
 * its last `digits` digits so a country code or trunk 0 does not matter.
 * Phones with fewer digits are dropped.
 */
export function phoneDigits(phone: string | null | undefined, digits: number): string[] {
  if (!phone) return [];
  return unique(
    phone
      .split(/[;,/]/)
      .map((part) => part.replace(/\D/g, ""))
      .filter((value) => value.length >= digits)
      .map((value) => value.slice(-digits)),
  );
}

const point = (lat: number | null, lng: number | null) => (lat !== null && lng !== null ? [{ lat, lng }] : []);

/**
 * Signals of one sighting. A Places sighting's external id is its Maps place
 * id; so is the external id of a website sighting, which is how a site read for a
 * place is joined to it. A website on instagram.com counts as an Instagram handle.
 */
export function sightingSignals(sighting: SightingInput, config: ResolveConfig): Signals {
  const tags = tagsOf(sighting.rawJson);
  const name = sighting.name?.trim() ? normalize(sighting.name) : undefined;
  const address = sighting.address?.trim() ? normalize(sighting.address) : undefined;
  const houseNumber = tagText(tags, "addr:housenumber");
  return {
    names: unique([name]),
    domains: unique([websiteDomain(sighting.website, config.sharedDomains)]),
    instagrams: unique([
      instagramHandle(sighting.instagram ?? undefined),
      instagramHandle(sighting.website ?? undefined),
    ]),
    phones: phoneDigits(sighting.phone, config.phoneMatchDigits),
    placeIds: unique([sighting.source === "places" || sighting.source === "website" ? sighting.externalId : undefined]),
    addresses: unique([address]),
    houseNumbers: unique([houseNumber === undefined ? undefined : normalize(houseNumber)]),
    points: point(sighting.lat, sighting.lng),
  };
}

/** Signals of a business's own columns (overrides applied by the caller). */
export function businessSignals(business: BusinessInput, config: ResolveConfig): Signals {
  return {
    names: unique([normalize(business.name)]),
    domains: unique([business.websiteDomain ?? undefined]),
    instagrams: unique([instagramHandle(business.instagram ?? undefined)]),
    phones: phoneDigits(business.phone, config.phoneMatchDigits),
    placeIds: unique([business.mapsPlaceId ?? undefined]),
    addresses: unique([business.address?.trim() ? normalize(business.address) : undefined]),
    houseNumbers: [],
    points: point(business.lat, business.lng),
  };
}

/** Both sets of signals together. */
export function combineSignals(a: Signals, b: Signals): Signals {
  const samePoint = (p: { lat: number; lng: number }, q: { lat: number; lng: number }) => p.lat === q.lat && p.lng === q.lng;
  return {
    names: unique([...a.names, ...b.names]),
    domains: unique([...a.domains, ...b.domains]),
    instagrams: unique([...a.instagrams, ...b.instagrams]),
    phones: unique([...a.phones, ...b.phones]),
    placeIds: unique([...a.placeIds, ...b.placeIds]),
    addresses: unique([...a.addresses, ...b.addresses]),
    houseNumbers: unique([...a.houseNumbers, ...b.houseNumbers]),
    points: [...a.points, ...b.points.filter((p) => !a.points.some((q) => samePoint(p, q)))],
  };
}
