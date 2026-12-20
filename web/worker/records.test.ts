import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "./app";
import type { Env } from "./env";
import { limitWrites } from "./rate-limit";
import { routes } from "./routes";
import { columns, first } from "./rows";
import { checkedAnswers } from "./test-answers";
import { countCalls, startWorker } from "./test-harness";

vi.mock(import("../../data/card-ids.json"), () => ({
  default: {
    ids: ["13-100-A001", "13-100-B001", "old"],
    aliases: { old: "13-100-A001" },
    excluded: { removed: "withdrawn" },
  },
}));
const card = "13-100-A001";
const origin = "https://manhole-techo.com";
let running: Awaited<ReturnType<typeof startWorker>>;
let env: Env;
let now: number;
let logs: string[];
const app = checkedAnswers(
  createApp({
    routes,
    clock: () => now,
    log: (line) => logs.push(line),
  }),
);
const tokens = {
  normal: "a".repeat(43),
  recovery: "b".repeat(43),
  other: "c".repeat(43),
};
beforeAll(async () => {
  running = await startWorker({ dev: true });
  env = {
    ...(await running.worker.getEnv()),
    ALLOWED_ORIGIN: origin,
    RP_ID: "manhole-techo.com",
  };
  await env
    .DB!.prepare(
      "INSERT INTO users (id, display_name, created_at) VALUES ('one', 'One', 0), ('two', 'Two', 0)",
    )
    .run();
});
afterAll(() => running.close());
beforeEach(async () => {
  now = Date.UTC(2026, 10, 10, 15); // November 11 in Japan.
  logs = [];
  for (const table of ["records", "sessions"])
    await env.DB!.prepare(`DELETE FROM ${table}`).run();
  await env.DB!.prepare("DELETE FROM records_write_events").run();
  for (const [kind, token] of Object.entries(tokens)) {
    await env
      .DB!.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)")
      .bind(
        createHash("sha256").update(token).digest("hex"),
        kind === "other" ? "two" : "one",
        kind === "recovery" ? "recovery" : "normal",
        now,
        now + 86400000 * 30,
        now,
      )
      .run();
  }
});
async function call(
  method = "GET",
  id: string | null = card,
  body?: unknown,
  token: string | null = tokens.normal,
) {
  const response = await app(
    new Request(origin + "/api/me/records" + (id === null ? "" : "/" + id), {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(token ? { Cookie: "__Host-session=" + token } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  );
  return response;
}
const seed = async (id = card, user = "one", memo = "private memo") => {
  await env
    .DB!.prepare("INSERT INTO records VALUES (?, ?, '2026-11-10', ?, 1)")
    .bind(user, id, memo)
    .run();
};
const rows = async () =>
  (
    await env
      .DB!.prepare("SELECT * FROM records ORDER BY user_id, card_id")
      .all()
  ).results;

test.each(["GET", "PUT", "DELETE"])(
  "requires a normal session for %s",
  async (method) => {
    expect(
      (await call(method, card, method === "PUT" ? {} : undefined, null))
        .status,
    ).toBe(401);
    expect(
      (
        await call(
          method,
          card,
          method === "PUT" ? {} : undefined,
          tokens.recovery,
        )
      ).status,
    ).toBe(403);
  },
);
test("also protects the list", async () => {
  expect((await call("GET", null, undefined, null)).status).toBe(401);
  expect((await call("GET", null, undefined, tokens.recovery)).status).toBe(
    403,
  );
});
test("reads the list and the session in one round trip to D1", async () => {
  await seed();
  await seed(card, "two");
  const counter = countCalls(env.DB!);
  const response = await app(
    new Request(origin + "/api/me/records", {
      headers: { Cookie: "__Host-session=" + tokens.normal },
    }),
    { ...env, DB: counter.db },
  );
  expect(await response.json()).toEqual([
    { cardId: card, receivedOn: "2026-11-10" },
  ]);
  expect(counter.calls).toBe(1);
  expect(JSON.parse(logs.at(-1)!).user).toBe("one");
});
test("reads a record and the session in one round trip to D1", async () => {
  await seed();
  await seed("13-100-B001", "two", "their memo");
  const counter = countCalls(env.DB!);
  const read = (id: string) =>
    app(
      new Request(origin + "/api/me/records/" + id, {
        headers: { Cookie: "__Host-session=" + tokens.normal },
      }),
      { ...env, DB: counter.db },
    );
  expect(await (await read(card)).json()).toEqual({
    cardId: card,
    receivedOn: "2026-11-10",
    memo: "private memo",
    updatedAt: 1,
  });
  expect(counter.calls).toBe(1);
  // Another user's record is not this user's.
  expect((await read("13-100-B001")).status).toBe(404);
  expect(counter.calls).toBe(2);
});
test("an expired session reads no record and leaves the cookies", async () => {
  await seed();
  now += 86400000 * 30;
  const response = await call();
  expect(response.status).toBe(401);
  expect(response.headers.getSetCookie()).toEqual([]);
});
test("an expired session reads no list, loses its row and leaves the cookies", async () => {
  await seed();
  now += 86400000 * 30;
  const response = await call("GET", null);
  expect(response.status).toBe(401);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(
    (
      await env
        .DB!.prepare(
          "SELECT 1 FROM sessions WHERE user_id = 'one' AND kind = 'normal'",
        )
        .all()
    ).results,
  ).toEqual([]);
});
test("isolates reads and writes by the session user", async () => {
  await seed(card, "two");
  expect(await (await call("GET", null)).json()).toEqual([]);
  expect((await call()).status).toBe(404);
  expect(
    (await call("PUT", card, { memo: "mine", user_id: "two" })).status,
  ).toBe(400);
  expect((await call("PUT", card, { memo: "mine" })).status).toBe(200);
  expect((await call("DELETE")).status).toBe(204);
  expect(await rows()).toEqual([
    expect.objectContaining({ user_id: "two", memo: "private memo" }),
  ]);
});
test("PUT and DELETE are idempotent and list omits the memo", async () => {
  const body = { receivedOn: "2026-11-11", memo: "secret" };
  for (let n = 0; n < 2; n++) {
    const response = await call("PUT", card, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      cardId: card,
      receivedOn: body.receivedOn,
      updatedAt: now,
    });
  }
  expect(await rows()).toHaveLength(1);
  expect(await (await call("GET", null)).json()).toEqual([
    { cardId: card, receivedOn: body.receivedOn },
  ]);
  expect(await (await call()).json()).toEqual({
    cardId: card,
    ...body,
    updatedAt: now,
  });
  expect(logs.join("")).not.toContain("secret");
  for (let n = 0; n < 2; n++) expect((await call("DELETE")).status).toBe(204);
});
test("preserves omitted fields and clears explicit nulls", async () => {
  await seed();
  expect((await call("PUT", card, {})).status).toBe(200);
  expect(await (await call()).json()).toMatchObject({
    receivedOn: "2026-11-10",
    memo: "private memo",
  });
  expect(
    (await call("PUT", card, { receivedOn: null, memo: null })).status,
  ).toBe(200);
  expect(await (await call()).json()).toMatchObject({
    receivedOn: null,
    memo: null,
  });
});
test("concurrent partial updates keep each other's fields", async () => {
  await seed();
  for (let day = 11; day < 31; day++) {
    const [date, memo] = await Promise.all([
      call("PUT", card, { receivedOn: `2026-10-${day}` }),
      call("PUT", card, { memo: `memo ${day}` }),
    ]);
    expect([date.status, memo.status]).toEqual([200, 200]);
    expect(await rows()).toEqual([
      expect.objectContaining({
        received_on: `2026-10-${day}`,
        memo: `memo ${day}`,
      }),
    ]);
  }
});
test("canonicalizes new and stored alias records", async () => {
  expect((await call("PUT", "old", {})).status).toBe(200);
  expect(await rows()).toEqual([expect.objectContaining({ card_id: card })]);
  await call("DELETE");
  await seed("old");
  expect(await (await call("GET", null)).json()).toEqual([
    { cardId: card, receivedOn: "2026-11-10" },
  ]);
  expect(await (await call()).json()).toMatchObject({
    cardId: card,
    memo: "private memo",
  });
  expect((await call("PUT", card, { memo: "updated" })).status).toBe(200);
  expect(await rows()).toEqual([
    expect.objectContaining({ card_id: card, memo: "updated" }),
  ]);
  expect((await call("DELETE", "old")).status).toBe(204);
  expect(await rows()).toEqual([]);
});
test("keeps alias collisions in the list and refuses destructive ambiguity", async () => {
  await seed("old", "one", "old secret");
  await seed();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await (await call("GET", null)).json()).toEqual([
      { cardId: card, receivedOn: "2026-11-10" },
      { cardId: card, receivedOn: "2026-11-10" },
    ]);
    expect(warning).not.toHaveBeenCalled();
    expect(logs.map((line) => JSON.parse(line))).toEqual([
      {
        route: "GET /api/me/records",
        status: 200,
        ms: 0,
        events: ["record_alias_collision"],
        user: "one",
      },
    ]);
    for (const method of ["GET", "PUT", "DELETE"])
      expect(
        (await call(method, card, method === "PUT" ? {} : undefined)).status,
      ).toBe(409);
    expect(await rows()).toHaveLength(2);
  } finally {
    warning.mockRestore();
  }
});
test("rejects new excluded cards but permits existing edits and cancellation", async () => {
  expect((await call("PUT", "removed", {})).status).toBe(404);
  await seed("removed");
  expect((await call("PUT", "removed", { memo: "edited" })).status).toBe(200);
  expect(await (await call("GET", "removed")).json()).toMatchObject({
    memo: "edited",
  });
  expect((await call("DELETE", "removed")).status).toBe(204);
  expect((await call("DELETE", "removed")).status).toBe(204);
});
test.each(["GET", "PUT", "DELETE"])(
  "unknown card returns 404 for %s",
  async (method) => {
    expect(
      (await call(method, "unknown", method === "PUT" ? {} : undefined)).status,
    ).toBe(404);
  },
);
// The calendar and length rules are tested in src/contract; these check
// what the API adds: unset fields, types, and Japan's date from its clock.
test.each([null, undefined])("accepts unset fields as %s", async (value) => {
  expect(
    (await call("PUT", card, { receivedOn: value, memo: value })).status,
  ).toBe(200);
});
test.each([
  [{ receivedOn: "" }, "invalid_received_on"],
  [{ receivedOn: 1 }, "invalid_received_on"],
  [{ receivedOn: true }, "invalid_received_on"],
  [{ receivedOn: "2026-02-29" }, "invalid_received_on"],
  [{ memo: 1 }, "invalid_memo"],
  [{ memo: "a".repeat(501) }, "invalid_memo"],
])("rejects %j", async (body, code) => {
  const response = await call("PUT", card, body);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: code });
});
test("uses Japan's date at the midnight boundary", async () => {
  now--;
  expect((await call("PUT", card, { receivedOn: "2026-11-11" })).status).toBe(
    400,
  );
  now++;
  expect((await call("PUT", card, { receivedOn: "2026-11-11" })).status).toBe(
    200,
  );
});
test.each([[[]], [null], ["text"], [{ receivedOn: [] }], [{ extra: true }]])(
  "rejects invalid body %j",
  async (body) => {
    expect((await call("PUT", card, body)).status).toBe(400);
  },
);
test("replaces an expired write event in one D1 round trip", async () => {
  const db = env.DB!;
  await db
    .prepare(
      "INSERT INTO records_write_events (id, user_id, written_at) VALUES ('expired', 'one', ?)",
    )
    .bind(now - 60000)
    .run();
  const counter = countCalls(db);
  await limitWrites(
    {
      request: new Request(origin),
      env: { ...env, DB: counter.db },
      now,
      params: {},
      body: null,
      cookies: [],
      events: [],
    },
    "one",
  );
  expect(
    (
      await db
        .prepare(
          "SELECT written_at FROM records_write_events WHERE user_id = 'one'",
        )
        .all()
    ).results,
  ).toEqual([{ written_at: now }]);
  expect(counter.calls).toBe(1);
});
test("limits combined PUT/DELETE writes per user in a rolling minute", async () => {
  for (let n = 0; n < 60; n++) {
    now += 500;
    expect(
      (await call(n % 2 ? "PUT" : "DELETE", card, n % 2 ? {} : undefined))
        .status,
    ).toBe(n % 2 ? 200 : 204);
  }
  const before = await rows();
  expect((await call("DELETE")).status).toBe(429);
  expect(await rows()).toEqual(before);
  expect((await call()).status).toBe(200);
  expect((await call("PUT", card, {}, tokens.other)).status).toBe(200);
  now += 30000;
  expect((await call("DELETE")).status).toBe(429);
  now += 500;
  expect((await call("DELETE")).status).toBe(204);
});
test("enforces the quota across concurrent requests", async () => {
  const responses = await Promise.all(
    Array.from({ length: 65 }, () => call("PUT", card, {})),
  );
  expect(responses.filter((response) => response.status === 200)).toHaveLength(
    60,
  );
  expect(responses.filter((response) => response.status === 429)).toHaveLength(
    5,
  );
});

// The deployed Worker and real registry run inside workerd here; the
// alias/exclusion cases above use the Vitest registry fixture.
test("serves records through the bundled Worker with local D1", async () => {
  // The bundled Worker reads the real clock, not the test's fixed `now`.
  await env
    .DB!.prepare("UPDATE sessions SET created_at = ?1, expires_at = ?2")
    .bind(Date.now(), Date.now() + 86400000 * 30)
    .run();
  const headers = {
    Origin: (await running.worker.getEnv()).ALLOWED_ORIGIN,
    "Content-Type": "application/json",
    Cookie: "__Host-session=" + tokens.normal,
  };
  const response = await running.harness.fetch("/api/me/records/" + card, {
    method: "PUT",
    headers,
    body: JSON.stringify({ memo: "runtime memo", receivedOn: "2024-02-29" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    cardId: card,
    receivedOn: "2024-02-29",
    updatedAt: expect.any(Number),
  });
  const record = await running.harness.fetch("/api/me/records/" + card, {
    headers,
  });
  expect(await record.json()).toMatchObject({ memo: "runtime memo" });
  const list = await running.harness.fetch("/api/me/records", { headers });
  expect(list.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await list.json()).toEqual([
    { cardId: card, receivedOn: "2024-02-29" },
  ]);
});

test("removes quota rows when an account is deleted", async () => {
  expect((await call("PUT", card, {}, tokens.other)).status).toBe(200);
  await env.DB!.prepare("DELETE FROM users WHERE id = 'two'").run();
  expect(
    (await first(
      env.DB!.prepare(
        "SELECT count(*) AS n FROM records_write_events WHERE user_id = 'two'",
      ),
      columns({ n: "integer" }),
    ))!.n,
  ).toBe(0);
  await env
    .DB!.prepare(
      "INSERT INTO users (id, display_name, created_at) VALUES ('two', 'Two', 0)",
    )
    .run();
});
