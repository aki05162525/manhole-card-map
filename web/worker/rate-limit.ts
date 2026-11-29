import type { Context } from "./app";
import { HttpError } from "./http";
import { columns, first } from "./rows";
import { DAY, JST, MINUTE } from "./time";

// AZ-7: one rolling-minute quota of 60 for every write a user makes, records,
// friends and settings (name, seal, passkey label, recovery codes) alike.
// Signing in or out, recovering, adding or removing a passkey and deleting
// the account are left out, so a spent quota never keeps a user from taking
// back or closing the account. The table keeps its receipt-era name
// (migration 0002).
// An atomic conditional INSERT enforces it across Worker instances; at most
// 60 events per user survive, and deletion cascades.
export async function limitWrites(context: Context, user: string) {
  const db = context.env.DB;
  const cutoff = context.now - MINUTE;
  const [, inserted] = await db.batch([
    db
      .prepare(
        "DELETE FROM records_write_events WHERE user_id = ? AND written_at <= ?",
      )
      .bind(user, cutoff),
    db
      .prepare(
        "INSERT INTO records_write_events (id, user_id, written_at) SELECT ?, ?, ? WHERE (SELECT count(*) FROM records_write_events WHERE user_id = ? AND written_at > ?) < 60 RETURNING id",
      )
      .bind(crypto.randomUUID(), user, context.now, user, cutoff),
  ]);
  if (inserted.results.length === 0)
    throw new HttpError("rate_limited", { "Retry-After": "60" });
}

// AZ-7: 20 friend requests per Japanese calendar day. One counter row per
// user holds the latest day; a new day resets it, while a late request from
// an earlier day counts against the latest one instead of rolling it back.
export async function limitFriendRequests(context: Context, user: string) {
  const start = Math.floor((context.now + JST) / DAY) * DAY - JST;
  const row = await first(
    context.env.DB.prepare(
      "INSERT INTO rate_limits (user_id, kind, window_start, count) VALUES (?, 'friend-request', ?, 1) ON CONFLICT (user_id, kind) DO UPDATE SET count = CASE WHEN excluded.window_start > window_start THEN 1 ELSE count + 1 END, window_start = max(window_start, excluded.window_start) RETURNING count",
    ).bind(user, start),
    columns({ count: "integer" }),
  );
  if (row!.count > 20)
    throw new HttpError("rate_limited", {
      "Retry-After": String(Math.ceil((start + DAY - context.now) / 1000)),
    });
}
