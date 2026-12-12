/**
 * Admin reward redemptions. Pending rows stay visible however old they are.
 * Claimed history is newest first and shown in pages of CLAIMED_PAGE.
 */

export const CLAIMED_PAGE = 50;

export interface RedemptionListRow {
  redemption_id: string;
  redeemed_at: string;
  status: string;
}

function newestFirst<T extends RedemptionListRow>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      b.redeemed_at.localeCompare(a.redeemed_at) ||
      b.redemption_id.localeCompare(a.redemption_id),
  );
}

/** Pending rewards, then claimed history. Each group is newest first. */
export function splitRedemptionList<T extends RedemptionListRow>(rows: T[]): {
  pending: T[];
  claimed: T[];
} {
  return {
    pending: newestFirst(rows.filter((row) => row.status === "pending")),
    claimed: newestFirst(rows.filter((row) => row.status !== "pending")),
  };
}

/** The claimed rows to render. `shown` grows by CLAIMED_PAGE each time. */
export function claimedPage<T>(claimed: T[], shown: number): T[] {
  const count = Number.isFinite(shown) && shown > 0 ? Math.floor(shown) : CLAIMED_PAGE;
  return claimed.slice(0, count);
}
