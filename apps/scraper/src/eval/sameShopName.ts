/**
 * Whether the name a list shows is the reference's name. First, naive version:
 * equal after lower-casing and trimming. Challenge: make it tolerate what real names do
 * ("Villa Mor - The Village Shop" vs "Villa Mor", "Saltylulla & Co The Shop" vs "saltylulla").
 */
export function sameShopName(reference: string, listed: string): boolean {
  return reference.trim().toLowerCase() === listed.trim().toLowerCase();
}
