/**
 * Backfill: corrects 0-ticket household chore awards that were given 0
 * due to the time-decay floor() bug in the Household service.
 *
 * The old ticket formula used Math.floor on fractional elapsed days, so a
 * daily chore completed even slightly before the 24h mark got 0 tickets.
 * A sibling's recent completion of the same chore also zeroed out other
 * children (the anchor was across ALL children). Both are now fixed
 * (calendar-day logic + per-child tracking in the deployed Household service).
 *
 * This script finds those 0-ticket awards in the local Postgres
 * tickets.awards table and corrects them to the chore's base_tickets — but
 * only when the child had NOT already completed the same chore earlier on
 * the same London calendar day (same-day duplicates legitimately earned 0).
 *
 * Usage:
 *   # Dry run (shows what would change, writes nothing):
 *   DATABASE_URL=postgres://... npx tsx packages/local/scripts/backfill-zero-tickets.ts
 *
 *   # Apply changes:
 *   DATABASE_URL=postgres://... npx tsx packages/local/scripts/backfill-zero-tickets.ts --apply
 *
 * Optional: set HOUSEHOLD_URL (e.g. http://localhost:43126) to query the
 * Household API for current ticket values, which confirms base_tickets for
 * chores not yet done today.
 */
import pg from "pg";

const apply = process.argv.includes("--apply");
const householdUrl = process.env.HOUSEHOLD_URL?.trim().replace(/\/$/, "") || null;

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const pool = new pg.Pool({ connectionString: url, max: 4 });

/**
 * Extracts the chore_id from a Household task_id.
 *
 * The Household service uses two formats:
 *   - Routine chores: "chores#routine-brush-morning-hannah"
 *     (child embedded as -{child_id} suffix)
 *   - Non-routine chores: "chores#dust-hall-0"
 *     (no child suffix; child_id is in the awards row)
 *
 * Strips the "chores#" prefix and the "-{childId}" suffix (if present).
 */
function choreIdFromTaskId(taskId: string, childId: string): string {
  const rest = taskId.startsWith("chores#") ? taskId.slice(7) : taskId;
  const suffix = `-${childId}`;
  return rest.endsWith(suffix) ? rest.slice(0, -suffix.length) : rest;
}

/** London calendar date (YYYY-MM-DD) for a timestamp. */
function londonDate(ts: Date): string {
  return ts.toLocaleDateString("sv-SE", { timeZone: "Europe/London" });
}

interface Award {
  id: number;
  child_id: string;
  task_id: string;
  task_completion: string;
  completed_at: Date;
  tickets: number;
}

async function main(): Promise<void> {
  console.log(
    apply
      ? "Backfill mode: APPLYING changes to Postgres"
      : "Dry-run mode: no writes (pass --apply to make changes)"
  );
  console.log();

  // 1. Find all household chore awards (not just 0s) so we can infer base_tickets.
  const allHouseholdAwards = await pool.query<Award>(`
    SELECT id, child_id, task_id, task_completion, completed_at, tickets
    FROM tickets.awards
    WHERE source = 'household' AND task_id LIKE 'chores#%'
    ORDER BY child_id, task_id, completed_at
  `);

  console.log(`Found ${allHouseholdAwards.rows.length} household chore award(s) total.`);

  // Group by chore_id
  const byChore = new Map<string, Award[]>();
  for (const a of allHouseholdAwards.rows) {
    const cid = choreIdFromTaskId(a.task_id, a.child_id);
    const list = byChore.get(cid) ?? [];
    list.push(a);
    byChore.set(cid, list);
  }

  // 2. Infer base_tickets for each chore from the most common non-zero value.
  const baseTicketsByChore = new Map<string, number>();
  for (const [choreId, awards] of byChore) {
    const nonZero = awards.filter((a) => a.tickets > 0);
    if (nonZero.length === 0) {
      baseTicketsByChore.set(choreId, 1); // default: most daily habits are 1 ticket
      console.log(`  ⚠ ${choreId}: no non-zero awards found — assuming base = 1`);
    } else {
      // Most common non-zero value
      const counts = new Map<number, number>();
      for (const a of nonZero) counts.set(a.tickets, (counts.get(a.tickets) ?? 0) + 1);
      let bestVal = 1, bestCount = 0;
      for (const [val, count] of counts) {
        if (count > bestCount) { bestVal = val; bestCount = count; }
      }
      baseTicketsByChore.set(choreId, bestVal);
    }
  }

  // 3. Optionally query the Household API for live ticket values (confirms base_tickets).
  if (householdUrl) {
    console.log(`\nQuerying Household API at ${householdUrl} for ticket values…`);
    try {
      const children = await pool.query<{ id: string; display_name: string }>(
        `SELECT id, display_name FROM core.people WHERE role = 'child' ORDER BY sort_order`
      );
      for (const child of children.rows) {
        try {
          const res = await fetch(`${householdUrl}/api/kid/chores?child=${encodeURIComponent(child.id)}`, {
            headers: { "x-household-child": child.id, accept: "application/json" },
            signal: AbortSignal.timeout(4000),
          });
          if (!res.ok) { console.log(`  ${child.display_name}: Household returned ${res.status}`); continue; }
          const body = await res.json() as Record<string, unknown>;
          // The API may return rooms[].chores[] or a flat chores[] array.
          const choreLists: Array<Record<string, unknown>>[] = [];
          if (Array.isArray(body.rooms)) {
            for (const room of body.rooms as Array<Record<string, unknown>>) {
              if (Array.isArray(room.chores)) choreLists.push(room.chores as Array<Record<string, unknown>>);
            }
          }
          if (Array.isArray(body.chores)) choreLists.push(body.chores as Array<Record<string, unknown>>);
          for (const choreList of choreLists) {
            for (const chore of choreList) {
              const id = String(chore.id ?? "");
              const tickets = Number(chore.tickets ?? 0);
              if (id && tickets > 0) {
                // Chore not done today → tickets = base_tickets
                const inferred = baseTicketsByChore.get(id);
                if (inferred && inferred !== tickets) {
                  console.log(`  ${child.display_name} · ${id}: API says ${tickets}, inferred ${inferred} — using API value`);
                  baseTicketsByChore.set(id, tickets);
                } else if (!inferred) {
                  // New chore not in our awards data — add it
                  baseTicketsByChore.set(id, tickets);
                }
              }
            }
          }
        } catch (e) {
          console.log(`  ${child.display_name}: ${e instanceof Error ? e.message : "query failed"}`);
        }
      }
    } catch (e) {
      console.log(`  Could not query children: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 4. Print chore summary.
  console.log("\nChore summary:");
  for (const [choreId, awards] of byChore) {
    const zeros = awards.filter((a) => a.tickets === 0).length;
    const base = baseTicketsByChore.get(choreId)!;
    const children = new Set(awards.map((a) => a.child_id));
    console.log(`  ${choreId}: ${awards.length} award(s), ${zeros} at 0 tickets, base = ${base}, ${children.size} child(ren)`);
  }
  console.log();

  // 5. Find 0-ticket awards where the child had no prior same-day completion.
  const fixes: { award: Award; baseTickets: number; choreId: string }[] = [];
  let skippedSameDay = 0;

  for (const [choreId, awards] of byChore) {
    const base = baseTicketsByChore.get(choreId)!;
    // Sort by child then by time so we can check for prior same-day completions.
    awards.sort((a, b) =>
      a.child_id.localeCompare(b.child_id) || a.completed_at.getTime() - b.completed_at.getTime()
    );
    for (let i = 0; i < awards.length; i++) {
      const award = awards[i];
      if (award.tickets !== 0) continue;

      // Check for a prior completion by the same child on the same London calendar day.
      const awardDay = londonDate(award.completed_at);
      const hasPriorSameDay = awards
        .slice(0, i)
        .some((a) => a.child_id === award.child_id && londonDate(a.completed_at) === awardDay);

      if (hasPriorSameDay) {
        skippedSameDay++;
      } else {
        fixes.push({ award, baseTickets: base, choreId });
      }
    }
  }

  console.log(`Backfill plan:`);
  console.log(`  ${fixes.length} award(s) to fix (0 → base_tickets)`);
  console.log(`  ${skippedSameDay} same-day duplicate(s) correctly left at 0`);
  console.log();

  // 6. Print the details.
  for (const fix of fixes) {
    const child = fix.award.child_id;
    const ts = fix.award.completed_at.toISOString();
    console.log(`  ${child} · ${fix.choreId} · ${ts} · 0 → ${fix.baseTickets} ticket(s)`);
  }
  console.log();

  if (fixes.length === 0) {
    console.log("Nothing to backfill.");
    await pool.end();
    return;
  }

  // 7. Apply (if --apply).
  if (!apply) {
    console.log("Dry run complete. Re-run with --apply to write these changes.");
    await pool.end();
    return;
  }

  console.log("Applying fixes…");
  let applied = 0;
  for (const fix of fixes) {
    await pool.query(
      `UPDATE tickets.awards SET tickets = $1 WHERE id = $2`,
      [fix.baseTickets, fix.award.id]
    );
    applied++;
    if (applied % 25 === 0) console.log(`  …${applied}/${fixes.length}`);
  }

  console.log();
  console.log(`Done. Updated ${applied} award(s).`);
  console.log("Affected children's ticket balances will reflect the correction immediately.");

  // 8. Print updated balances.
  const balances = await pool.query<{ child_id: string; earned: number; spent: number; spendable: number }>(`
    SELECT child_id, earned, spent, spendable FROM tickets.balances ORDER BY child_id
  `);
  if (balances.rows.length) {
    console.log("\nUpdated balances:");
    for (const b of balances.rows) {
      console.log(`  ${b.child_id}: ${b.spendable} spendable (${b.earned} earned, ${b.spent} spent)`);
    }
  }

  await pool.end();
}

main().catch((err) => {
  console.error(err);
  pool.end().finally(() => process.exit(1));
});
