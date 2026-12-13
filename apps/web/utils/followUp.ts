/**
 * True when a follow-up is due: its day is today or already past. No follow-up (null) is never due.
 * Both days are written YYYY-MM-DD, so comparing them as text is the same as comparing the dates.
 */
export function isDue(nextFollowUp: string | null, today: string): boolean {
  if (!nextFollowUp) return false;
  return nextFollowUp <= today;
}

/** Today's date in the browser's own time zone, as YYYY-MM-DD (the "sv-SE" format is exactly that). */
export function todayText(now = new Date()): string {
  return now.toLocaleDateString("sv-SE");
}
