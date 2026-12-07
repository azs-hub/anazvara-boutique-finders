/**
 * Google bills a Places Text Search (New) request at the highest tier (SKU)
 * among the fields in its field mask. This table is Google's, read from the
 * Text Search documentation on 2026-12-07; prices per tier live in
 * config/app.json (places.tierCostsUsd), never here.
 */

export const PLACES_TIERS = ["idsOnly", "pro", "enterprise"] as const;
export type PlacesTier = (typeof PLACES_TIERS)[number];

const TEXT_SEARCH_FIELD_TIERS: Readonly<Record<string, PlacesTier>> = {
  "places.id": "idsOnly",
  "places.attributions": "idsOnly",
  "places.name": "idsOnly",
  nextPageToken: "idsOnly",
  "places.displayName": "pro",
  "places.location": "pro",
  "places.businessStatus": "pro",
  "places.formattedAddress": "pro",
  "places.googleMapsUri": "pro",
  "places.primaryType": "pro",
  "places.types": "pro",
  "places.websiteUri": "enterprise",
  "places.nationalPhoneNumber": "enterprise",
  "places.internationalPhoneNumber": "enterprise",
  "places.regularOpeningHours": "enterprise",
  "places.rating": "enterprise",
  "places.userRatingCount": "enterprise",
  "places.priceLevel": "enterprise",
};

export type FieldMaskTier = { tier: PlacesTier } | { unknownFields: string[] };

/**
 * The tier a field mask is billed at. A field missing from the table is
 * reported instead of guessed, so a new field can never be under-billed.
 */
export function fieldMaskTier(fields: readonly string[]): FieldMaskTier {
  const unknownFields = fields.filter((field) => !(field in TEXT_SEARCH_FIELD_TIERS));
  if (unknownFields.length > 0) return { unknownFields };
  const rank = (field: string) => PLACES_TIERS.indexOf(TEXT_SEARCH_FIELD_TIERS[field]!);
  const highest = Math.max(0, ...fields.map(rank));
  return { tier: PLACES_TIERS[highest]! };
}
