/**
 * Admin redemptions keep every pending row, and page claimed history.
 * Run: npx tsx tools/test-redemption-list.ts
 */
import assert from "node:assert/strict";
import { CLAIMED_PAGE, claimedPage, splitRedemptionList } from "../apps/admin/src/redemption-list.ts";

assert.equal(CLAIMED_PAGE, 50);

function row(id: string, redeemed_at: string, status: "pending" | "claimed") {
  return { redemption_id: id, redeemed_at, status, reward_id: id };
}

// Newest claimed first, then Ethan's 23 Oct Happy Meal as the 53rd row —
// the order the admin API already returns, and the slice that used to hide it.
const claimed = Array.from({ length: 52 }, (_, index) => {
  const day = String(52 - index).padStart(2, "0");
  return row(`claimed-${day}`, `2026-11-${day}T12:00:00.000Z`, "claimed");
});
const happyMeal = row("ethan-happy-meal", "2026-10-23T18:00:00.000Z", "pending");
const apiOrder = [...claimed, happyMeal];

assert.equal(apiOrder.slice(0, 50).some((item) => item.redemption_id === happyMeal.redemption_id), false);

const split = splitRedemptionList(apiOrder);
assert.deepEqual(
  split.pending.map((item) => item.redemption_id),
  ["ethan-happy-meal"],
);
assert.equal(split.claimed.length, 52);
assert.deepEqual(
  claimedPage(split.claimed, CLAIMED_PAGE).map((item) => item.redemption_id),
  claimed.slice(0, 50).map((item) => item.redemption_id),
);
assert.equal(claimedPage(split.claimed, CLAIMED_PAGE).some((item) => item.redemption_id === "claimed-02"), false);
assert.equal(claimedPage(split.claimed, CLAIMED_PAGE * 2).length, 52);
assert.equal(claimedPage(split.claimed, CLAIMED_PAGE).length < split.claimed.length, true);
assert.equal(claimedPage(split.claimed, CLAIMED_PAGE * 2).length < split.claimed.length, false);

const paper = row("paper-dec", "2026-12-01T09:00:00.000Z", "pending");
const olderFirst = splitRedemptionList([happyMeal, paper, claimed[10]]);
assert.deepEqual(
  olderFirst.pending.map((item) => item.redemption_id),
  ["paper-dec", "ethan-happy-meal"],
);
assert.deepEqual(
  olderFirst.claimed.map((item) => item.redemption_id),
  [claimed[10].redemption_id],
);

const tied = splitRedemptionList([
  row("b", "2026-10-23T18:00:00.000Z", "pending"),
  row("a", "2026-10-23T18:00:00.000Z", "pending"),
]);
assert.deepEqual(
  tied.pending.map((item) => item.redemption_id),
  ["b", "a"],
);

console.log("redemption list ok");
