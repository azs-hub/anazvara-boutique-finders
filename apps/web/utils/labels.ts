// English labels shared by the list page and the Excel export.

/** An empty crm_status means "not reviewed yet" (Notion decision, 2026-12-12). */
export const NOT_REVIEWED = "Not reviewed";

export const STATUS_LABELS: Record<string, string> = {
  to_prospect: "Validated",
  contacted: "Contacted",
  followed_up: "Followed up",
  qualified: "Qualified",
  in_discussion: "In discussion",
  offer_sent: "Offer sent",
  to_recontact: "To recontact",
  lost: "Lost",
  invalid: "Rejected",
};

/** Fit high / medium / low = tier A / B / C; a "review" shop has no score and is checked by hand. */
export function tierLabel(fit: string | null, decision: string | null): string {
  if (fit === "high") return "A";
  if (fit === "medium") return "B";
  if (fit === "low") return "C";
  return decision === "review" ? "To check" : "";
}
