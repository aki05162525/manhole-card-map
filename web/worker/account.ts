import type { AccountPage, RecoveryCodes } from "../src/contract/private-api";
import type { Route } from "./app";
import {
  credentialsOf,
  insertCredential,
  passkeyAccount,
  profile,
  profileRow,
  profileSql,
  toProfile,
} from "./credentials";
import { HttpError, json } from "./http";
import { field, readDisplayName, readName, readSeal } from "./input";
import { forgetRecovery, issuedMark } from "./issued-mark";
import { limitWrites } from "./rate-limit";
import { replaceCodes } from "./recovery-codes";
import { columns, first, rows } from "./rows";
import {
  endSession,
  ME,
  promoteRecovery,
  readAsUser,
  requireRecentAuth,
  requireSession,
} from "./session";
import { lastChanged, recordChange } from "./tombstones";
import { registrationOptions, verifyRegistration } from "./webauthn";

const passkeyRow = columns({
  id: "text",
  label: "text",
  created_at: "integer",
  last_used_at: "integer?",
});

export const accountRoutes: Route[] = [
  {
    // Everything the account page shows, in one round trip to D1.
    method: "GET",
    path: "/api/account",
    handle: async (context) => {
      const {
        results: [profiles, passkeys],
      } = await readAsUser(
        context,
        [profileSql(ME)],
        [
          `SELECT id, label, created_at, last_used_at FROM credentials WHERE user_id = ${ME} ORDER BY created_at, rowid`,
        ],
      );
      const [row] = rows(profileRow, profiles);
      return json({
        profile: toProfile(context, row),
        passkeys: rows(passkeyRow, passkeys).map((passkey) => ({
          id: passkey.id,
          label: passkey.label,
          createdAt: passkey.created_at,
          lastUsedAt: passkey.last_used_at,
        })),
      } satisfies AccountPage);
    },
  },
  {
    method: "PATCH",
    path: "/api/me",
    handle: async (context) => {
      const { userId } = await requireSession(context);
      const { DB } = context.env;
      // One of the two at a time, as the settings send them.
      const chosen = field(context.body, "seal");
      let update;
      if (chosen === undefined) {
        const displayName = readDisplayName(field(context.body, "displayName"));
        update = DB.prepare(
          "UPDATE users SET display_name = ? WHERE id = ?",
        ).bind(displayName, userId);
      } else {
        const seal = readSeal(chosen);
        update = DB.prepare(
          "UPDATE users SET seal_frame = ?, seal_ink = ?, seal_char = ? WHERE id = ?",
        ).bind(seal.frame, seal.ink, seal.char, userId);
      }
      // A refused value spends none of the quota (AZ-7).
      await limitWrites(context, userId);
      await update.run();
      return json(await profile(context, userId));
    },
  },
  {
    method: "DELETE",
    path: "/api/me",
    // One batch removes every row of the user, both sides of a relation
    // included, without relying on ON DELETE CASCADE alone (PR-4).
    handle: async (context) => {
      const { userId } = await requireRecentAuth(context);
      const { DB } = context.env;
      const statements = [
        ["sessions", "user_id"],
        ["credentials", "user_id"],
        ["recovery_codes", "user_id"],
        ["records", "user_id"],
        ["records_write_events", "user_id"],
        ["rate_limits", "user_id"],
        ["invites", "user_id"],
        ["friend_requests", "from_user_id", "to_user_id"],
        ["friendships", "user_a", "user_b"],
        ["blocks", "blocker_id", "blocked_id"],
        ["users", "id"],
      ].map(([table, ...columns]) =>
        DB.prepare(
          `DELETE FROM ${table} WHERE ${columns.map((column) => column + " = ?1").join(" OR ")}`,
        ).bind(userId),
      );
      await recordChange(context, "account", userId, null, (mark) =>
        DB.batch([...mark(), ...statements]),
      );
      await endSession(context);
      forgetRecovery(context);
      return json({ ok: true, ...passkeyAccount(context, userId) });
    },
  },
  // The only routes a recovery session may use (AU-9).
  {
    method: "POST",
    path: "/api/passkeys/register/options",
    handle: async (context) => {
      const { userId, kind } = await requireSession(context, {
        allowRecovery: true,
      });
      if (kind !== "recovery") await requireRecentAuth(context);
      const [credentials, user] = await Promise.all([
        credentialsOf(context, userId),
        first(
          context.env.DB.prepare(
            "SELECT display_name FROM users WHERE id = ?",
          ).bind(userId),
          columns({ display_name: "text" }),
        ),
      ]);
      if (!user) throw new HttpError("unauthorized");
      if (credentials.length >= 10 && kind !== "recovery")
        throw new HttpError("passkey_limit");
      return json(
        await registrationOptions(context, "passkey", {
          id: userId,
          name: user.display_name,
          credentials,
        }),
      );
    },
  },
  {
    method: "POST",
    path: "/api/passkeys/register/verify",
    body: "webauthn",
    handle: async (context) => {
      const session = await requireSession(context, { allowRecovery: true });
      if (session.kind !== "recovery") await requireRecentAuth(context);
      const { userId, credential, provider, spend } = await verifyRegistration(
        context,
        field(context.body, "response"),
        "passkey",
      );
      if (userId !== session.userId) throw new HttpError("invalid_credential");
      const recovering = session.kind === "recovery";
      const insert = await insertCredential(
        context,
        userId,
        credential,
        provider,
        { limit: !recovering },
      );
      await spend();
      // After recovery the new passkey counts as the latest verification,
      // so a leaked passkey can be removed right away (AU-11).
      if (recovering) {
        await promoteRecovery(context, session, [insert]);
        forgetRecovery(context);
      } else if (!(await insert.first())) throw new HttpError("passkey_limit");
      return json({
        ...(await profile(context, userId)),
        // The session the recovery's registration began (PF-5).
        ...(recovering && { sessionMark: issuedMark(context) }),
      });
    },
  },
  {
    method: "PATCH",
    path: "/api/passkeys/:id",
    handle: async (context) => {
      const { userId } = await requireSession(context);
      const label = readName(field(context.body, "label"), 30, "invalid_label");
      await limitWrites(context, userId);
      const updated = await context.env.DB.prepare(
        "UPDATE credentials SET label = ? WHERE id = ? AND user_id = ? RETURNING id",
      )
        .bind(label, context.params.id, userId)
        .first();
      if (!updated) throw new HttpError("not_found");
      return json({ ok: true });
    },
  },
  {
    method: "DELETE",
    path: "/api/passkeys/:id",
    handle: async (context) => {
      const { userId } = await requireRecentAuth(context);
      const id = context.params.id;
      const { DB } = context.env;
      const owned = await first(
        DB.prepare(
          "SELECT (SELECT count(*) FROM credentials WHERE user_id = ?1) AS total FROM credentials WHERE id = ?2 AND user_id = ?1",
        ).bind(userId, id),
        columns({ total: "integer" }),
      );
      if (!owned) throw new HttpError("not_found");
      if (owned.total <= 1) throw new HttpError("last_passkey");
      // Lost to a concurrent deletion when nothing comes back: the record
      // is dropped so a replay never removes the passkey that remains. The
      // mark uses the same condition as the DELETE, in the same batch.
      const deletable =
        "id = ? AND user_id = ? AND (SELECT count(*) FROM credentials WHERE user_id = ?) > 1";
      const deleted = await recordChange(
        context,
        "credential",
        id,
        null,
        async (mark) =>
          lastChanged(
            await DB.batch([
              ...mark(
                `EXISTS (SELECT 1 FROM credentials WHERE ${deletable})`,
                id,
                userId,
                userId,
              ),
              DB.prepare(
                `DELETE FROM credentials WHERE ${deletable} RETURNING id`,
              ).bind(id, userId, userId),
            ]),
          ),
      );
      if (!deleted) throw new HttpError("last_passkey");
      return json({ ok: true });
    },
  },
  {
    method: "POST",
    path: "/api/recovery-codes",
    handle: async (context) => {
      const { userId } = await requireRecentAuth(context);
      await limitWrites(context, userId);
      const { codes, statements } = await replaceCodes(context.env.DB, userId);
      await context.env.DB.batch(statements);
      return json({ recoveryCodes: codes } satisfies RecoveryCodes);
    },
  },
];
