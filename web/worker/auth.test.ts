import { createHash } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { createApp } from "./app";
import type { D1Database, Env } from "./env";
import registry from "../../data/card-ids.json";
import { reconcile } from "../scripts/deploy/reconcile-tombstones.mjs";
import { routes } from "./routes";
import { columns, first } from "./rows";
import { checkedAnswers } from "./test-answers";
import { Authenticator, UP, UV, type Device } from "./test-authenticator";
import { countCalls, startWorker, tableRows } from "./test-harness";

const origin = "https://manhole-techo.com";
const rpId = "manhole-techo.com";
const MINUTE = 60 * 1000;

let running: Awaited<ReturnType<typeof startWorker>>;
let env: Env;
let db: D1Database;
let tombstones: D1Database;
let now = 0;
const logs: string[] = [];
const app = checkedAnswers(
  createApp({
    routes,
    clock: () => now,
    log: (line) => logs.push(line),
  }),
);
beforeAll(async () => {
  running = await startWorker({ dev: true });
  const local = await running.worker.getEnv();
  env = { ...local, ALLOWED_ORIGIN: origin, RP_ID: rpId };
  db = local.DB;
  tombstones = local.TOMBSTONES;
});
afterAll(() => running.close());
const userTables = [
  "sessions",
  "credentials",
  "recovery_codes",
  "records",
  "records_write_events",
  "rate_limits",
  "invites",
  "friend_requests",
  "friendships",
  "blocks",
  "users",
  "used_challenges",
  "recovery_failures",
  "registration_counter",
  "applied_changes",
];
beforeEach(async () => {
  now = Date.UTC(2026, 10, 10, 3);
  logs.length = 0;
  await db.batch(userTables.map((table) => db.prepare("DELETE FROM " + table)));
  await tombstones.prepare("DELETE FROM tombstones").run();
});

type Body = Record<string, any>;

// One browser: keeps the session cookie between calls like a cookie jar.
class Client {
  cookie = "";
  // The readable session_mark the browser holds beside it.
  mark = "";
  readonly authenticator = new Authenticator();
  // Every challenge the server handed this client.
  readonly challenges: string[] = [];

  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const response = await app(
      new Request(origin + path, {
        method,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        headers: {
          ...(method !== "GET" && { Origin: origin }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
          ...(this.cookie && { Cookie: "__Host-session=" + this.cookie }),
          ...headers,
        },
      }),
      env,
    );
    for (const cookie of response.headers.getSetCookie())
      if (cookie.startsWith("__Host-session="))
        this.cookie = cookie.split(";")[0].slice("__Host-session=".length);
      else if (cookie.startsWith("session_mark="))
        this.mark = cookie.split(";")[0].slice("session_mark=".length);
    const json = (await response.json()) as Body;
    if (typeof json.challenge === "string")
      this.challenges.push(json.challenge);
    return { status: response.status, body: json, response };
  }

  async signUp(displayName = "マンホール好き", device: Device = {}) {
    const options = await this.call("POST", "/api/auth/register/options", {
      displayName,
    });
    expect(options.status).toBe(200);
    const credential = await this.authenticator.register(options.body, {
      origin,
      rpId,
      ...device,
    });
    const verified = await this.call("POST", "/api/auth/register/verify", {
      displayName,
      response: credential,
    });
    expect(verified.status).toBe(200);
    return verified.body;
  }

  async login(overrides: Partial<Parameters<Authenticator["login"]>[1]> = {}) {
    const options = await this.call("POST", "/api/auth/login/options");
    const response = await this.authenticator.login(options.body, {
      origin,
      rpId,
      ...overrides,
    });
    return this.call("POST", "/api/auth/login/verify", { response });
  }

  async reauth() {
    const options = await this.call("POST", "/api/auth/reauth/options");
    expect(options.status).toBe(200);
    const response = await this.authenticator.login(options.body, {
      origin,
      rpId,
    });
    return this.call("POST", "/api/auth/reauth/verify", { response });
  }

  async addPasskey(device: Device = {}) {
    const options = await this.call("POST", "/api/passkeys/register/options");
    if (options.status !== 200) return options;
    const response = await this.authenticator.register(options.body, {
      origin,
      rpId,
      ...device,
    });
    return this.call("POST", "/api/passkeys/register/verify", { response });
  }

  async userId() {
    const row = await first(
      db
        .prepare("SELECT user_id FROM sessions WHERE token_hash = ?")
        .bind(createHash("sha256").update(this.cookie).digest("hex")),
      columns({ user_id: "text" }),
    );
    return row!.user_id;
  }
}

// The value of the session_mark display cookie an answer sets.
const markSet = (response: Response) =>
  response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("session_mark="))
    ?.split(";")[0]
    .slice("session_mark=".length);

const all = async (sql: string, ...values: unknown[]) =>
  (
    await db
      .prepare(sql)
      .bind(...values)
      .all()
  ).results as Record<string, any>[];
// Every table, so a table added later is checked for leftovers too.
const dump = async () => {
  const tables = await all(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
  );
  const rows: unknown[] = [];
  for (const { name } of tables)
    rows.push(...(await all("SELECT * FROM " + name)));
  return JSON.stringify(rows);
};

describe("registration", () => {
  test("offers discoverable, verified passkeys named after the display name", async () => {
    const client = new Client();
    const { status, body } = await client.call(
      "POST",
      "/api/auth/register/options",
      { displayName: "  Cafe\u0301　" },
    );
    expect(status).toBe(200);
    expect(body.rp).toEqual({ id: rpId, name: "マンホール手帳" });
    // As stored (AZ-8), so the passkey manager shows what the account does.
    expect(body.user.name).toBe("Café");
    expect(body.user.displayName).toBe("Café");
    expect(Buffer.from(body.user.id, "base64url").length).toBeLessThanOrEqual(
      64,
    );
    expect(body.authenticatorSelection).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    expect(body.attestation).toBe("none");
    expect(body.pubKeyCredParams.map((param: Body) => param.alg)).toEqual([
      -8, -7, -257,
    ]);
    expect(Buffer.from(body.challenge, "base64url")).toHaveLength(90);
    expect(body.timeout).toBe(5 * MINUTE);
  });

  // The page shows the codes only to the session the answer began: the
  // cookies may name another by the time it is read (PF-5).
  test("names the session it began in its answer, as the display cookie does", async () => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    const verified = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(verified.status).toBe(200);
    expect(verified.body.sessionMark).toMatch(/^[0-9a-f]{16}$/);
    expect(verified.body.sessionMark).toBe(markSet(verified.response));
  });

  test("creates the account, a session and ten recovery codes", async () => {
    const client = new Client();
    const body = await client.signUp();
    expect(body.displayName).toBe("マンホール好き");
    expect(body.passkeys).toBe(1);
    expect(body.recoveryCodesRemaining).toBe(10);
    expect(body.recoveryCodes).toHaveLength(10);
    for (const code of body.recoveryCodes)
      expect(code).toMatch(
        /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/,
      );
    expect(new Set(body.recoveryCodes).size).toBe(10);
    expect(await all("SELECT kind FROM sessions")).toEqual([
      { kind: "normal" },
    ]);
    expect(await all("SELECT * FROM used_challenges")).toHaveLength(1);
    // The plain codes and the session token are only in the response.
    const stored = await dump();
    for (const code of body.recoveryCodes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replaceAll("-", ""));
    }
    expect(stored).not.toContain(client.cookie);
    const me = await client.call("GET", "/api/account");
    expect(me.body.profile).toEqual({
      displayName: "マンホール好き",
      passkeys: 1,
      recoveryCodesRemaining: 10,
      rpId,
      userId: await client.userId(),
    });
    // What the Signal API takes: the user.id of the passkey itself.
    expect(body.userId).toBe(client.authenticator.credentials[0].userHandle);
    expect(body.rpId).toBe(rpId);
    const [credential] = await all("SELECT label, user_id FROM credentials");
    expect(credential).toEqual({
      label: "パスキー 1",
      user_id: await client.userId(),
    });
  });

  test("names each passkey after the manager that keeps it", async () => {
    const client = new Client();
    await client.signUp("たろう", {
      aaguid: "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
    });
    await client.addPasskey({ aaguid: "bada5566-a7aa-401f-bd96-45619a55120d" });
    await client.addPasskey({ aaguid: "08987058-cadc-4b81-b6e1-30de50dcbe96" });
    await client.addPasskey({ aaguid: "12345678-1234-1234-1234-123456789abc" });
    await client.addPasskey();
    const { body } = await client.call("GET", "/api/account");
    expect(body.passkeys.map((passkey: Body) => passkey.label)).toEqual([
      "iCloud キーチェーン",
      "1Password",
      "Windows Hello",
      "パスキー 4",
      "パスキー 5",
    ]);
  });

  test.each([
    ["empty", ""],
    ["only spaces", "　 "],
    ["21 graphemes", "あ".repeat(21)],
    ["a newline", "a\nb"],
    ["a tab", "a\tb"],
    ["a control character", "a\u0007"],
    ["a bidi override", "a\u202Eb"],
    ["a bidi isolate", "a\u2067b"],
    ["a line separator", "a\u2028b"],
    ["a lone surrogate", "a\uD800"],
    ["a number", 1],
  ])("rejects a display name with %s", async (_, displayName) => {
    const client = new Client();
    const { status, body } = await client.call(
      "POST",
      "/api/auth/register/options",
      { displayName },
    );
    expect(status).toBe(400);
    expect(body).toEqual({ error: "invalid_display_name" });
  });

  test.each([
    ["20 graphemes", "あ".repeat(20), "あ".repeat(20)],
    [
      "ZWJ emoji counted as one",
      "👨\u200D👩\u200D👧\u200D👦".repeat(20),
      "👨\u200D👩\u200D👧\u200D👦".repeat(20),
    ],
    ["surrounding spaces", "  たろう　", "たろう"],
    ["a decomposed accent", "Cafe\u0301", "Café"],
  ])("accepts a display name with %s", async (_, input, stored) => {
    const client = new Client();
    await client.signUp(input);
    expect(
      (await client.call("GET", "/api/account")).body.profile.displayName,
    ).toBe(stored);
  });

  const expectRegistrationRejected = async (
    overrides: Partial<Parameters<Authenticator["register"]>[1]>,
    before?: () => void,
  ) => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
      ...overrides,
    });
    before?.();
    const result = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(result.status).toBe(400);
    expect(await all("SELECT * FROM users")).toEqual([]);
    expect(client.cookie).toBe("");
    return result;
  };
  test.each([
    ["another origin", { origin: "https://evil.example" }],
    ["a subdomain origin", { origin: "https://pr-1.manhole-techo.com" }],
    ["another RP ID", { rpId: "evil.example" }],
    ["no user verification", { flags: UP }],
    ["no user presence", { flags: UV }],
    ["the login type", { type: "webauthn.get" }],
    [
      "an unknown challenge",
      { challenge: Buffer.alloc(32).toString("base64url") },
    ],
  ])("rejects a registration with %s", async (_, overrides) => {
    await expectRegistrationRejected(overrides);
  });
  test("rejects a registration after five minutes", async () => {
    await expectRegistrationRejected({}, () => {
      now += 5 * MINUTE;
    });
  });

  test("consumes the challenge once", async () => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    const verify = () =>
      new Client().call("POST", "/api/auth/register/verify", {
        displayName: "a",
        response,
      });
    expect((await verify()).status).toBe(200);
    expect((await verify()).status).toBe(400);
    expect(await all("SELECT id FROM users")).toHaveLength(1);
  });

  test("rejects a login challenge for a registration", async () => {
    const client = new Client();
    const login = await client.call("POST", "/api/auth/login/options");
    const response = await client.authenticator.register(
      { challenge: login.body.challenge, user: { id: "AAAA" } },
      { origin, rpId },
    );
    const result = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(result.status).toBe(400);
  });

  test("answers 400, not 500, for a malformed response", async () => {
    const client = new Client();
    for (const response of [undefined, "x", {}, { response: {} }]) {
      const result = await client.call("POST", "/api/auth/register/verify", {
        displayName: "a",
        response,
      });
      expect(result.status).toBe(400);
    }
  });
});

describe("login", () => {
  test("offers a discoverable login with user verification", async () => {
    const { body } = await new Client().call("POST", "/api/auth/login/options");
    expect(body.rpId).toBe(rpId);
    expect(body.userVerification).toBe("required");
    expect(body.allowCredentials ?? []).toEqual([]);
    expect(Buffer.from(body.challenge, "base64url")).toHaveLength(90);
  });

  test("starts a new session that replaces a planted cookie", async () => {
    const client = new Client();
    await client.signUp();
    const planted = client.cookie;
    const result = await client.login();
    expect(result.status).toBe(200);
    expect(result.body.displayName).toBe("マンホール好き");
    expect(client.cookie).not.toBe(planted);
    expect(await all("SELECT * FROM sessions")).toHaveLength(1);
    const [credential] = await all("SELECT last_used_at FROM credentials");
    expect(credential.last_used_at).toBe(now);
  });

  test("accepts a zero counter and only logs a decrease", async () => {
    const client = new Client();
    await client.signUp();
    expect((await client.login({ counter: 0 })).status).toBe(200);
    expect((await client.login({ counter: 5 })).status).toBe(200);
    expect(
      (await all("SELECT sign_count FROM credentials"))[0].sign_count,
    ).toBe(5);
    logs.length = 0;
    expect((await client.login({ counter: 3 })).status).toBe(200);
    expect(
      logs.some((line) =>
        JSON.parse(line).events?.includes("sign_count_not_increased"),
      ),
    ).toBe(true);
    expect(
      (await all("SELECT sign_count FROM credentials"))[0].sign_count,
    ).toBe(5);
  });

  test.each([
    ["a tampered client data", { tamper: true }],
    ["another origin", { origin: "https://evil.example" }],
    ["another RP ID", { rpId: "evil.example" }],
    ["no user verification", { flags: UP }],
    ["the registration type", { type: "webauthn.create" }],
    [
      "an unknown challenge",
      { challenge: Buffer.alloc(32).toString("base64url") },
    ],
  ])("rejects a login with %s", async (_, overrides) => {
    const client = new Client();
    await client.signUp();
    const result = await client.login(overrides);
    expect(result.status).toBe(400);
    expect(await all("SELECT * FROM sessions")).toHaveLength(1);
  });

  test("reports null client data as an invalid credential", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/auth/login/options");
    const response = await client.authenticator.login(options.body, {
      origin,
      rpId,
    });
    response.response.clientDataJSON =
      Buffer.from("null").toString("base64url");
    const result = await client.call("POST", "/api/auth/login/verify", {
      response,
    });
    expect(result.status).toBe(400);
    expect(result.body).toEqual({ error: "invalid_credential" });
  });

  test("rejects a login after five minutes and on reuse", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/auth/login/options");
    const response = await client.authenticator.login(options.body, {
      origin,
      rpId,
    });
    now += 5 * MINUTE;
    expect(
      (await client.call("POST", "/api/auth/login/verify", { response }))
        .status,
    ).toBe(400);
    const fresh = await client.call("POST", "/api/auth/login/options");
    const again = await client.authenticator.login(fresh.body, {
      origin,
      rpId,
    });
    expect(
      (await client.call("POST", "/api/auth/login/verify", { response: again }))
        .status,
    ).toBe(200);
    expect(
      (await client.call("POST", "/api/auth/login/verify", { response: again }))
        .status,
    ).toBe(400);
  });

  test("rejects a credential presented for another user", async () => {
    const alice = new Client();
    const bob = new Client();
    await alice.signUp("alice");
    await bob.signUp("bob");
    const bobHandle = bob.authenticator.credentials[0].userHandle;
    const result = await alice.login({ userHandle: bobHandle });
    expect(result.status).toBe(400);
  });

  // 404 lets the browser tell the passkey manager to drop the passkey.
  test("answers 404 for a passkey that is not registered", async () => {
    const client = new Client();
    await client.signUp();
    await db.prepare("DELETE FROM credentials").run();
    const result = await client.login();
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: "unknown_credential" });
    // A challenge that does not verify still comes first.
    now += 5 * MINUTE;
    expect(
      (await client.login({ challenge: client.challenges[0] })).body,
    ).toEqual({ error: "invalid_challenge" });
  });
});

describe("logout", () => {
  test("ends the session and clears the cookies", async () => {
    const client = new Client();
    await client.signUp();
    const token = client.cookie;
    const result = await client.call("POST", "/api/auth/logout");
    expect(result.status).toBe(200);
    expect(result.response.headers.getSetCookie()).toEqual([
      "__Host-session=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax",
      "signed_in=; Max-Age=0; Path=/; Secure; SameSite=Lax",
      "session_mark=; Max-Age=0; Path=/; Secure; SameSite=Lax",
      "recovery_mark=; Max-Age=0; Path=/; Secure; SameSite=Lax",
    ]);
    expect(await all("SELECT * FROM sessions")).toEqual([]);
    client.cookie = token;
    expect((await client.call("GET", "/api/account")).status).toBe(401);
  });
});

// A request sent before another user signed in on the same browser may be
// answered after that login. Only the routes that sign in or out, delete the
// account or promote a recovery session may set cookies, so no other answer
// can sign the new user out or put the earlier one back (AU-6). A route
// added later is checked too.
describe("cookies of every other answer", () => {
  const setting = new Set([
    "POST /api/auth/register/verify",
    "POST /api/auth/login/verify",
    "POST /api/auth/logout",
    "POST /api/auth/recover",
    "DELETE /api/me",
  ]);
  const others = routes
    .filter((route) => !setting.has(route.method + " " + route.path))
    .map((route) => [route.method, route.path] as const);
  test.each(others)("%s %s sets no cookie", async (method, path) => {
    const client = new Client();
    await client.signUp();
    const session = "__Host-session=" + client.cookie;
    const target = path.replace(/:\w+/g, "x");
    // The invite lookup reads the session only for a real invite.
    let body: Record<string, unknown> | undefined =
      method === "GET" ? undefined : {};
    if (path === "/api/invite/lookup") {
      const issued = await client.call("POST", "/api/invite");
      expect(issued.status).toBe(200);
      const { url } = issued.body as { url: string };
      body = { token: new URL(url).hash.slice("#t=".length) };
    }
    const send = async (cookie: string) => {
      // A day on, so the session's expiry slides with each request.
      now += 24 * 60 * MINUTE;
      const { status, response } = await client.call(method, target, body, {
        Cookie: cookie,
      });
      expect(status).toBeLessThan(500);
      expect(response.headers.getSetCookie()).toEqual([]);
      return status;
    };
    // The cookies of today's login, and those of a session from before the
    // mark.
    const today = await send(
      `${session}; signed_in=1; session_mark=${client.mark}`,
    );
    expect(today).not.toBe(401);
    // The lookup goes as far as reading the session and the invite.
    if (path === "/api/invite/lookup") expect(today).toBe(200);
    expect(await send(`${session}; signed_in=1`)).not.toBe(401);
    // A token with no session, as one another login replaced, and one whose
    // session has expired.
    await send(`__Host-session=${"A".repeat(43)}; signed_in=1`);
    now += 30 * 24 * 60 * MINUTE;
    await send(`${session}; signed_in=1; session_mark=${client.mark}`);
  });
});

describe("recovery", () => {
  const recover = (client: Client, code: unknown) =>
    client.call("POST", "/api/auth/recover", { code });

  test("allows only passkey registration in a recovery session", async () => {
    const owner = new Client();
    const { recoveryCodes } = await owner.signUp();
    const client = new Client();
    const result = await recover(
      client,
      recoveryCodes[0].toLowerCase().replaceAll("-", " "),
    );
    expect(result.status).toBe(200);
    expect(result.response.headers.getSetCookie()).toContain(
      "signed_in=; Max-Age=0; Path=/; Secure; SameSite=Lax",
    );
    for (const [method, path, body] of [
      ["GET", "/api/account"],
      ["PATCH", "/api/me", { displayName: "x" }],
      ["DELETE", "/api/me"],
      ["PATCH", "/api/passkeys/x", { label: "x" }],
      ["DELETE", "/api/passkeys/x"],
      ["GET", "/api/me/records"],
      ["GET", "/api/me/records/13-100-A001"],
      ["PUT", "/api/me/records/13-100-A001", {}],
      ["DELETE", "/api/me/records/13-100-A001"],
      ["POST", "/api/recovery-codes"],
      ["POST", "/api/auth/reauth/options"],
      ["POST", "/api/auth/reauth/verify", { response: {} }],
    ] as const) {
      const denied = await client.call(method, path, body);
      expect(denied.status, method + " " + path).toBe(403);
      expect(denied.body).toEqual({ error: "recovery_session" });
    }
    // Registering a passkey turns it into a normal, freshly verified session
    // and ends every other session, including the owner's.
    const added = await client.addPasskey();
    expect(added.status).toBe(200);
    expect(added.response.headers.getSetCookie()).toContain(
      "signed_in=1; Max-Age=15552000; Path=/; Secure; SameSite=Lax",
    );
    expect(await all("SELECT kind, verified_at FROM sessions")).toEqual([
      { kind: "normal", verified_at: now },
    ]);
    expect((await owner.call("GET", "/api/account")).status).toBe(401);
    const passkeys = (await client.call("GET", "/api/account")).body.passkeys;
    expect(passkeys).toHaveLength(2);
    // The old, possibly leaked passkey can be removed without another prompt.
    const removed = await client.call(
      "DELETE",
      "/api/passkeys/" + passkeys[0].id,
    );
    expect(removed.status).toBe(200);
  });

  test("names the session a recovery's registration began in its answer", async () => {
    const owner = new Client();
    const { recoveryCodes } = await owner.signUp();
    const client = new Client();
    expect((await recover(client, recoveryCodes[0])).status).toBe(200);
    const added = await client.addPasskey();
    expect(added.status).toBe(200);
    expect(added.body.sessionMark).toMatch(/^[0-9a-f]{16}$/);
    expect(added.body.sessionMark).toBe(markSet(added.response));
    // A signed-in user's added passkey begins no session.
    const more = await client.addPasskey();
    expect(more.status).toBe(200);
    expect(more.body).not.toHaveProperty("sessionMark");
  });

  // A recovery session has no display cookies (AU-9): each recovery is
  // named, in the body for the tab that began it and in a readable cookie
  // of the recovery's lifetime, so a tab tells its recovery from another's.
  test("names each recovery in its answer, as its readable cookie does", async () => {
    const { recoveryCodes } = await new Client().signUp();
    const names = [];
    for (const code of recoveryCodes.slice(0, 2)) {
      const result = await recover(new Client(), code);
      expect(result.status).toBe(200);
      const set = result.response.headers
        .getSetCookie()
        .find((cookie) => cookie.startsWith("recovery_mark="));
      expect(set).toBe(
        `recovery_mark=${result.body.recoveryMark}; Max-Age=900; Path=/; Secure; SameSite=Lax`,
      );
      expect(result.body.recoveryMark).toMatch(/^[A-Za-z0-9_-]{16}$/);
      names.push(result.body.recoveryMark);
    }
    expect(names[0]).not.toBe(names[1]);
  });

  // The recovery's name lives no longer than the recovery: every answer
  // that begins a normal session or ends one clears it, so a later tab
  // never takes an old name for a recovery the browser still holds.
  test("clears the recovery's name once a session begins or ends", async () => {
    const cleared = "recovery_mark=; Max-Age=0; Path=/; Secure; SameSite=Lax";
    const named = (response: Response) =>
      response.headers
        .getSetCookie()
        .filter((cookie) => cookie.startsWith("recovery_mark="));
    const owner = new Client();
    const options = await owner.call("POST", "/api/auth/register/options", {
      displayName: "マンホール好き",
    });
    const registered = await owner.call("POST", "/api/auth/register/verify", {
      displayName: "マンホール好き",
      response: await owner.authenticator.register(options.body, {
        origin,
        rpId,
      }),
    });
    expect(named(registered.response)).toEqual([cleared]);
    const { recoveryCodes } = registered.body;
    // A recovery, then the step's registration that ends it.
    const client = new Client();
    expect(named((await recover(client, recoveryCodes[0])).response)).toEqual([
      expect.stringMatching(/^recovery_mark=[A-Za-z0-9_-]{16};/),
    ]);
    const promoted = await client.addPasskey();
    expect(promoted.status).toBe(200);
    expect(named(promoted.response)).toEqual([cleared]);
    // A normal session's passkey begins nothing and leaves the cookie.
    const more = await client.addPasskey();
    expect(more.status).toBe(200);
    expect(named(more.response)).toEqual([]);
    // A recovery given up (its logout).
    const quitter = new Client();
    await recover(quitter, recoveryCodes[1]);
    expect(
      named((await quitter.call("POST", "/api/auth/logout")).response),
    ).toEqual([cleared]);
    // A passkey login after a recovery begun in the same browser.
    await recover(client, recoveryCodes[2]);
    const login = await client.login();
    expect(login.status).toBe(200);
    expect(named(login.response)).toEqual([cleared]);
    const deleted = await client.call("DELETE", "/api/me");
    expect(deleted.status).toBe(200);
    expect(named(deleted.response)).toEqual([cleared]);
  });

  test("ends a recovery session after 15 minutes", async () => {
    const { recoveryCodes } = await new Client().signUp();
    const client = new Client();
    await recover(client, recoveryCodes[0]);
    now += 15 * MINUTE;
    expect(
      (await client.call("POST", "/api/passkeys/register/options")).status,
    ).toBe(401);
  });

  test("uses each code once, even concurrently", async () => {
    const { recoveryCodes } = await new Client().signUp();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => recover(new Client(), recoveryCodes[1])),
    );
    expect(
      results.map((result) => result.status).sort((a, b) => a - b),
    ).toEqual([200, 400, 400, 400, 400]);
    expect((await recover(new Client(), recoveryCodes[1])).status).toBe(400);
    expect((await recover(new Client(), recoveryCodes[2])).status).toBe(200);
  });

  test("rejects codes from before a reissue", async () => {
    const client = new Client();
    const { recoveryCodes: old } = await client.signUp();
    const reissued = await client.call("POST", "/api/recovery-codes");
    expect(reissued.status).toBe(200);
    expect(reissued.body.recoveryCodes).toHaveLength(10);
    expect(
      (await client.call("GET", "/api/account")).body.profile,
    ).toMatchObject({ recoveryCodesRemaining: 10 });
    for (const code of old)
      expect((await recover(new Client(), code)).status).toBe(400);
    expect(
      (await recover(new Client(), reissued.body.recoveryCodes[0])).status,
    ).toBe(200);
    expect(
      (await client.call("GET", "/api/account")).body.profile,
    ).toMatchObject({ recoveryCodesRemaining: 9 });
    const stored = await dump();
    for (const code of reissued.body.recoveryCodes)
      expect(stored).not.toContain(code.replaceAll("-", ""));
  });

  test.each([undefined, "", "short", "I".repeat(16) + "U", 12])(
    "rejects a malformed code %j",
    async (code) => {
      const result = await recover(new Client(), code);
      expect(result.status).toBe(400);
      expect(result.body).toEqual({ error: "invalid_code" });
    },
  );

  test("pauses recovery for the rest of a window after many failures", async () => {
    const { recoveryCodes } = await new Client().signUp();
    now = Math.ceil(now / (10 * MINUTE)) * 10 * MINUTE;
    for (let attempt = 0; attempt < 100; attempt++)
      expect((await recover(new Client(), "0000-0000-0000-0000")).status).toBe(
        400,
      );
    const paused = await recover(new Client(), recoveryCodes[0]);
    expect(paused.status).toBe(429);
    expect(paused.body).toEqual({ error: "recovery_paused" });
    expect(paused.response.headers.get("Retry-After")).toBe("600");
    now += 10 * MINUTE - 1;
    expect((await recover(new Client(), recoveryCodes[0])).status).toBe(429);
    now += 1;
    expect((await recover(new Client(), recoveryCodes[0])).status).toBe(200);
    expect(await all("SELECT bucket FROM recovery_failures")).toEqual([]);
  });

  test("asks the rate limiter by IP first when it is bound", async () => {
    const keys: string[] = [];
    const saved = env;
    env = {
      ...saved,
      RECOVERY_LIMITER: {
        limit: async ({ key }) => {
          keys.push(key);
          return { success: keys.length < 2 };
        },
      },
    };
    try {
      const headers = { "CF-Connecting-IP": "203.0.113.9" };
      expect(
        (
          await new Client().call(
            "POST",
            "/api/auth/recover",
            { code: "x" },
            headers,
          )
        ).status,
      ).toBe(400);
      const limited = await new Client().call(
        "POST",
        "/api/auth/recover",
        { code: "x" },
        headers,
      );
      expect(limited.status).toBe(429);
      expect(keys).toEqual(["203.0.113.9", "203.0.113.9"]);
      expect(await all("SELECT failures FROM recovery_failures")).toEqual([
        { failures: 1 },
      ]);
    } finally {
      env = saved;
    }
  });
});

describe("reauthentication", () => {
  test.each([
    ["DELETE", "/api/passkeys/first"],
    ["POST", "/api/recovery-codes"],
    ["DELETE", "/api/me"],
  ] as const)(
    "requires a passkey within five minutes for %s %s",
    async (method, path) => {
      const client = new Client();
      await client.signUp();
      expect((await client.addPasskey()).status).toBe(200);
      const first = client.authenticator.credentials[0].id;
      const target = path.replace("first", first);
      now += 5 * MINUTE + 1;
      const denied = await client.call(method, target);
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual({ error: "reauth_required" });
      expect((await client.reauth()).status).toBe(200);
      expect(await all("SELECT verified_at FROM sessions")).toEqual([
        { verified_at: now },
      ]);
      expect((await client.call(method, target)).status).toBe(200);
    },
  );

  test("rejects a stolen stale session enrolling its own passkey", async () => {
    const owner = new Client();
    await owner.signUp();
    const attacker = new Client();
    attacker.cookie = owner.cookie;
    now += 5 * MINUTE + 1;
    expect((await attacker.call("POST", "/api/recovery-codes")).status).toBe(
      403,
    );
    expect((await attacker.addPasskey()).status).toBe(403);
    expect(await all("SELECT id FROM credentials")).toHaveLength(1);
    expect((await owner.reauth()).status).toBe(200);
    expect((await owner.addPasskey()).status).toBe(200);
  });

  test("rechecks recent authentication when registration finishes", async () => {
    const client = new Client();
    await client.signUp();
    now += 5 * MINUTE - 1000;
    const options = await client.call("POST", "/api/passkeys/register/options");
    expect(options.status).toBe(200);
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    now += 1001;
    const result = await client.call("POST", "/api/passkeys/register/verify", {
      response,
    });
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "reauth_required" });
    expect(await all("SELECT id FROM credentials")).toHaveLength(1);
    expect((await client.reauth()).status).toBe(200);
    expect(
      (await client.call("POST", "/api/passkeys/register/verify", { response }))
        .status,
    ).toBe(200);
  });

  test("lists only the user's passkeys and rejects another user's", async () => {
    const alice = new Client();
    const bob = new Client();
    await alice.signUp("alice");
    await bob.signUp("bob");
    const options = await alice.call("POST", "/api/auth/reauth/options");
    expect(options.body.allowCredentials.map((item: Body) => item.id)).toEqual([
      alice.authenticator.credentials[0].id,
    ]);
    const response = await bob.authenticator.login(options.body, {
      origin,
      rpId,
    });
    expect(
      (await alice.call("POST", "/api/auth/reauth/verify", { response }))
        .status,
    ).toBe(400);
    // Bob cannot spend Alice's challenge either.
    const stolen = await bob.authenticator.login(
      (await alice.call("POST", "/api/auth/reauth/options")).body,
      { origin, rpId },
    );
    expect(
      (await bob.call("POST", "/api/auth/reauth/verify", { response: stolen }))
        .status,
    ).toBe(400);
  });

  test("answers 404 for a deleted passkey of the signed-in user", async () => {
    const client = new Client();
    await client.signUp();
    expect((await client.addPasskey()).status).toBe(200);
    const second = client.authenticator.credentials[1];
    await db
      .prepare("DELETE FROM credentials WHERE id = ?")
      .bind(second.id)
      .run();
    const options = await client.call("POST", "/api/auth/reauth/options");
    const response = await client.authenticator.login(options.body, {
      origin,
      rpId,
      credential: second,
    });
    const gone = await client.call("POST", "/api/auth/reauth/verify", {
      response,
    });
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual({ error: "unknown_credential" });
    expect((await client.reauth()).status).toBe(200);
  });

  test("rejects a reauthentication without user verification", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/auth/reauth/options");
    const response = await client.authenticator.login(options.body, {
      origin,
      rpId,
      flags: UP,
    });
    expect(
      (await client.call("POST", "/api/auth/reauth/verify", { response }))
        .status,
    ).toBe(400);
  });
});

describe("passkeys", () => {
  test("adds up to ten, excluding registered ones", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/passkeys/register/options");
    expect(
      options.body.excludeCredentials.map((item: Body) => item.id),
    ).toEqual([client.authenticator.credentials[0].id]);
    expect(options.body.user.id).toBe(
      client.authenticator.credentials[0].userHandle,
    );
    expect(options.body.user).toMatchObject({
      name: "マンホール好き",
      displayName: "マンホール好き",
    });
    for (let count = 2; count <= 10; count++)
      expect((await client.addPasskey()).status).toBe(200);
    const full = await client.call("POST", "/api/passkeys/register/options");
    expect(full.status).toBe(409);
    expect(full.body).toEqual({ error: "passkey_limit" });
    const { body } = await client.call("GET", "/api/account");
    expect(body.passkeys).toHaveLength(10);
    expect(body.passkeys[9]).toEqual({
      id: client.authenticator.credentials[9].id,
      label: "パスキー 10",
      createdAt: now,
      lastUsedAt: null,
    });
  });

  test("refuses an eleventh passkey even with an earlier challenge", async () => {
    const client = new Client();
    await client.signUp();
    for (let count = 2; count <= 9; count++) await client.addPasskey();
    const early = await client.call("POST", "/api/passkeys/register/options");
    expect((await client.addPasskey()).status).toBe(200);
    const response = await client.authenticator.register(early.body, {
      origin,
      rpId,
    });
    const late = await client.call("POST", "/api/passkeys/register/verify", {
      response,
    });
    expect(late.status).toBe(409);
    expect(await all("SELECT id FROM credentials")).toHaveLength(10);
  });

  test("renames with a label of 1 to 30 characters", async () => {
    const client = new Client();
    await client.signUp();
    const id = client.authenticator.credentials[0].id;
    for (const label of ["", "a".repeat(31), "a\nb"])
      expect(
        (await client.call("PATCH", "/api/passkeys/" + id, { label })).status,
      ).toBe(400);
    const renamed = await client.call("PATCH", "/api/passkeys/" + id, {
      label: " " + "あ".repeat(30) + " ",
    });
    expect(renamed.status).toBe(200);
    expect(
      (await client.call("GET", "/api/account")).body.passkeys[0].label,
    ).toBe("あ".repeat(30));
  });

  test("keeps the last passkey and records deletions", async () => {
    const client = new Client();
    await client.signUp();
    const [first] = client.authenticator.credentials;
    const last = await client.call("DELETE", "/api/passkeys/" + first.id);
    expect(last.status).toBe(409);
    expect(last.body).toEqual({ error: "last_passkey" });
    await client.addPasskey();
    expect(
      (await client.call("DELETE", "/api/passkeys/" + first.id)).status,
    ).toBe(200);
    expect(await all("SELECT id FROM credentials")).toEqual([
      { id: client.authenticator.credentials[1].id },
    ]);
    const recorded = await tombstones
      .prepare("SELECT kind, subject, created_at FROM tombstones")
      .all();
    expect(recorded.results).toEqual([
      { kind: "credential", subject: first.id, created_at: now },
    ]);
    expect((await client.login({ credential: first })).status).toBe(404);
  });

  test("does not touch another user's passkeys", async () => {
    const alice = new Client();
    const bob = new Client();
    await alice.signUp("alice");
    await bob.signUp("bob");
    await bob.addPasskey();
    const target = "/api/passkeys/" + bob.authenticator.credentials[0].id;
    expect((await alice.call("PATCH", target, { label: "x" })).status).toBe(
      404,
    );
    await alice.addPasskey();
    expect((await alice.call("DELETE", target)).status).toBe(404);
    expect(await all("SELECT id FROM credentials")).toHaveLength(4);
  });

  test("refuses to register the same credential twice", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/passkeys/register/options");
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    // Another account already holds this credential ID.
    const other = new Client();
    await other.signUp("other");
    await db
      .prepare("UPDATE credentials SET id = ? WHERE user_id = ?")
      .bind(response.id, await other.userId())
      .run();
    const result = await client.call("POST", "/api/passkeys/register/verify", {
      response,
    });
    expect(result.status).toBe(400);
    expect(
      await all("SELECT user_id FROM credentials WHERE id = ?", response.id),
    ).toEqual([{ user_id: await other.userId() }]);
  });
});

describe("account page", () => {
  test("shows only the caller's profile and passkeys", async () => {
    const alice = new Client();
    const bob = new Client();
    await alice.signUp("alice");
    await bob.signUp("bob");
    now += 1000;
    await bob.addPasskey();
    const { status, body } = await alice.call("GET", "/api/account");
    expect(status).toBe(200);
    expect(body).toEqual({
      profile: {
        displayName: "alice",
        passkeys: 1,
        recoveryCodesRemaining: 10,
        rpId,
        userId: await alice.userId(),
      },
      passkeys: [
        {
          id: alice.authenticator.credentials[0].id,
          label: "パスキー 1",
          createdAt: now - 1000,
          lastUsedAt: null,
        },
      ],
    });
    expect(
      (await bob.call("GET", "/api/account")).body.passkeys.map(
        ({ id }: { id: string }) => id,
      ),
    ).toEqual(bob.authenticator.credentials.map(({ id }) => id));
  });

  test("reads the session and the page in one round trip to D1", async () => {
    const client = new Client();
    await client.signUp();
    const counter = countCalls(db);
    const response = await app(
      new Request(origin + "/api/account", {
        headers: { Cookie: "__Host-session=" + client.cookie },
      }),
      { ...env, DB: counter.db },
    );
    expect(response.status).toBe(200);
    expect(counter.calls).toBe(1);
  });

  test("answers 401 without a session or after it expires", async () => {
    expect((await new Client().call("GET", "/api/account")).body).toEqual({
      error: "unauthorized",
    });
    const client = new Client();
    await client.signUp();
    now += 30 * 24 * 60 * MINUTE;
    const expired = await client.call("GET", "/api/account");
    expect(expired.status).toBe(401);
    // Another user may have signed in since on the same browser.
    expect(expired.response.headers.getSetCookie()).toEqual([]);
    expect(await all("SELECT * FROM sessions")).toEqual([]);
  });
});

describe("account", () => {
  test("changes the seal, and leaves the default one out of the answer", async () => {
    const client = new Client();
    await client.signUp();
    const seal = { frame: "cover", ink: "indigo", char: "蓋" };
    const changed = await client.call("PATCH", "/api/me", { seal });
    expect(changed.status).toBe(200);
    expect(changed.body.seal).toEqual(seal);
    // One character as a person sees it, however many code points.
    const family = { ...seal, char: "👨‍👩‍👧" };
    expect(
      (await client.call("PATCH", "/api/me", { seal: family })).body.seal,
    ).toEqual(family);
    for (const refused of [
      { ...seal, frame: "star" },
      { ...seal, ink: "gold" },
      { ...seal, char: "ふた" },
      { ...seal, char: " " },
      { ...seal, char: "\u202E" },
      { ...seal, char: "a" + "\u0301".repeat(17) },
      { frame: "cover", ink: "indigo" },
      "cover",
    ])
      expect(
        await client.call("PATCH", "/api/me", { seal: refused }),
      ).toMatchObject({ status: 400, body: { error: "invalid_seal" } });
    expect(
      (await client.call("GET", "/api/account")).body.profile.seal,
    ).toEqual(family);
    const reset = await client.call("PATCH", "/api/me", {
      seal: { frame: "double", ink: "vermilion", char: null },
    });
    expect(reset.status).toBe(200);
    expect(reset.body).not.toHaveProperty("seal");
  });
  test("changes the display name", async () => {
    const client = new Client();
    await client.signUp();
    expect(
      (await client.call("PATCH", "/api/me", { displayName: "\u202E" })).status,
    ).toBe(400);
    const changed = await client.call("PATCH", "/api/me", {
      displayName: " 新しい名前 ",
    });
    expect(changed.status).toBe(200);
    // With what signalCurrentUserDetails needs to rename the passkeys.
    expect(changed.body).toMatchObject({
      displayName: "新しい名前",
      rpId,
      userId: await client.userId(),
    });
    // A passkey added from now on carries the new name.
    const options = await client.call("POST", "/api/passkeys/register/options");
    expect(options.body.user).toMatchObject({
      name: "新しい名前",
      displayName: "新しい名前",
    });
  });

  // AZ-7: one minute's 60 writes, shared with records and friends.
  test("counts changes to the settings against the write quota", async () => {
    const owner = new Client();
    await owner.signUp("前の名前");
    const id = owner.authenticator.credentials[0].id;
    const card = "/api/me/records/" + registry.ids[0];
    let codes: string[] = [];
    const writes = [
      () => owner.call("PUT", card, {}),
      () => owner.call("POST", "/api/invite"),
      () => owner.call("PATCH", "/api/me", { displayName: "前の名前" }),
      () => owner.call("PATCH", "/api/passkeys/" + id, { label: "前の印" }),
      async () => {
        const reissued = await owner.call("POST", "/api/recovery-codes");
        codes = reissued.body.recoveryCodes;
        return reissued;
      },
    ];
    for (let n = 0; n < 60; n++)
      expect((await writes[n % writes.length]()).status, String(n)).toBe(200);
    // Each write counted once.
    expect(await all("SELECT count(*) AS n FROM records_write_events")).toEqual(
      [{ n: 60 }],
    );
    const before = await dump();
    for (const [method, path, body] of [
      ["PATCH", "/api/me", { displayName: "後の名前" }],
      [
        "PATCH",
        "/api/me",
        { seal: { frame: "cover", ink: "indigo", char: "蓋" } },
      ],
      ["PATCH", "/api/passkeys/" + id, { label: "後の印" }],
      ["POST", "/api/recovery-codes"],
      ["PUT", card, {}],
    ] as const)
      expect(
        await owner.call(method, path, body),
        method + " " + path,
      ).toMatchObject({ status: 429, body: { error: "rate_limited" } });
    expect(await dump()).toBe(before);
    // Signing out and recovering the account are never held back.
    expect((await owner.call("POST", "/api/auth/logout")).status).toBe(200);
    const recovering = new Client();
    expect(
      (await recovering.call("POST", "/api/auth/recover", { code: codes[0] }))
        .status,
    ).toBe(200);
    expect((await recovering.addPasskey()).status).toBe(200);
    now += MINUTE;
    expect(
      (await recovering.call("PATCH", "/api/me", { displayName: "後の名前" }))
        .body.displayName,
    ).toBe("後の名前");
  });

  test("deletes every row of the account and records the deletion", async () => {
    const client = new Client();
    const other = new Client();
    await client.signUp("me");
    await other.signUp("other");
    const id = await client.userId();
    const otherId = await other.userId();
    const [a, b] = [id, otherId].sort();
    await db.batch([
      db
        .prepare(
          "INSERT INTO records (user_id, card_id, updated_at) VALUES (?, 'c', 1)",
        )
        .bind(id),
      db
        .prepare(
          "INSERT INTO records_write_events (id, user_id, written_at) VALUES ('e1', ?, 1)",
        )
        .bind(id),
      db
        .prepare(
          "INSERT INTO records (user_id, card_id, updated_at) VALUES (?, 'c', 1)",
        )
        .bind(otherId),
      db
        .prepare("INSERT INTO invites (user_id, token) VALUES (?, 'i')")
        .bind(id),
      db
        .prepare(
          "INSERT INTO friend_requests (from_user_id, to_user_id, created_at) VALUES (?, ?, 1)",
        )
        .bind(otherId, id),
      db
        .prepare(
          "INSERT INTO friendships (user_a, user_b, created_at) VALUES (?, ?, 1)",
        )
        .bind(a, b),
      db
        .prepare(
          "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, 1)",
        )
        .bind(otherId, id),
    ]);
    await client.call("POST", "/api/auth/reauth/options");
    const deleted = await client.call("DELETE", "/api/me");
    expect(deleted.status).toBe(200);
    // For the signal that empties the passkey manager of this account.
    expect(deleted.body).toEqual({ ok: true, rpId, userId: id });
    expect(deleted.response.headers.getSetCookie()).toContain(
      "__Host-session=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax",
    );
    expect(await dump()).not.toContain(id);
    expect(await all("SELECT user_id FROM records")).toEqual([
      { user_id: otherId },
    ]);
    expect((await other.call("GET", "/api/account")).status).toBe(200);
    const recorded = await tombstones
      .prepare("SELECT kind, subject, created_at FROM tombstones")
      .all();
    expect(recorded.results).toEqual([
      { kind: "account", subject: id, created_at: now },
    ]);
    expect((await client.call("GET", "/api/account")).status).toBe(401);
    expect((await client.login()).status).toBe(404);
  });

  test("keeps the account when the deletion cannot be recorded", async () => {
    const client = new Client();
    await client.signUp();
    const saved = env;
    env = {
      ...saved,
      TOMBSTONES: {
        prepare: () => {
          throw new Error("unavailable");
        },
        batch: () => Promise.reject(new Error("unavailable")),
      },
    };
    try {
      expect((await client.call("DELETE", "/api/me")).status).toBe(500);
    } finally {
      env = saved;
    }
    expect(await all("SELECT id FROM users")).toHaveLength(1);
  });
});

test("keeps secrets and names out of the logs", async () => {
  const client = new Client();
  const { recoveryCodes } = await client.signUp("ログに出ない名前");
  const registerToken = client.cookie;
  await client.call("POST", "/api/auth/logout");
  await client.login();
  await client.call("PATCH", "/api/me", { displayName: "変更後の名前" });
  const { body } = await client.call("POST", "/api/recovery-codes");
  await client.call("POST", "/api/auth/recover", { code: recoveryCodes[0] });
  await client.call("POST", "/api/auth/recover", {
    code: body.recoveryCodes[0],
  });
  const { challenges } = client;
  const text = logs.join("\n");
  expect(logs.length).toBeGreaterThan(5);
  for (const secret of [
    ...recoveryCodes,
    ...body.recoveryCodes,
    ...recoveryCodes.map((code: string) => code.replaceAll("-", "")),
    registerToken,
    client.cookie,
    "ログに出ない名前",
    "変更後の名前",
    client.authenticator.credentials[0].id,
    ...challenges,
  ])
    expect(text).not.toContain(secret);
  for (const line of logs)
    expect(
      Object.keys(JSON.parse(line)).every((key) =>
        ["route", "status", "ms", "error", "user", "events"].includes(key),
      ),
    ).toBe(true);
});

// Wraps a binding so chosen statements fail, to test partial failures.
const failing = (
  database: D1Database,
  {
    sql = /$^/,
    batch = false,
    before,
  }: { sql?: RegExp; batch?: boolean; before?: () => Promise<unknown> },
): D1Database => ({
  prepare: (query) => {
    if (!sql.test(query)) return database.prepare(query);
    const fail = () => Promise.reject(new Error("injected"));
    const statement = {
      bind: () => statement,
      first: fail,
      all: fail,
      run: fail,
    };
    return statement;
  },
  batch: async (statements) => {
    await before?.();
    if (batch) throw new Error("injected");
    return database.batch(statements);
  },
});
const withEnv = async <T>(changes: Partial<Env>, run: () => Promise<T>) => {
  const saved = env;
  env = { ...saved, ...changes };
  try {
    return await run();
  } finally {
    env = saved;
  }
};
const tombstoneRows = () =>
  tableRows(tombstones.prepare("SELECT kind, subject, state FROM tombstones"));
// The restore tool, run against the same local databases.
const reconcileLocal = ({ dryRun = false } = {}) =>
  reconcile({
    dryRun,
    main: { all: (sql) => tableRows(db.prepare(sql)) },
    tombstones: { all: (sql) => tableRows(tombstones.prepare(sql)) },
  });

describe("recovery promotion", () => {
  const recovering = async () => {
    const owner = new Client();
    const { recoveryCodes } = await owner.signUp();
    const client = new Client();
    await client.call("POST", "/api/auth/recover", { code: recoveryCodes[0] });
    return client;
  };
  const registration = async (client: Client) => {
    const options = await client.call("POST", "/api/passkeys/register/options");
    expect(options.status).toBe(200);
    return client.authenticator.register(options.body, { origin, rpId });
  };

  test("promotes once when two registrations race", async () => {
    const client = await recovering();
    const responses = [await registration(client), await registration(client)];
    const results = await Promise.all(
      responses.map((response) => {
        const racer = new Client();
        racer.cookie = client.cookie;
        return racer.call("POST", "/api/passkeys/register/verify", {
          response,
        });
      }),
    );
    expect(
      results.map((result) => result.status).sort((a, b) => a - b),
    ).toEqual([200, 401]);
    // The loser's 401 must not clear the cookies the winner just set.
    const lost = results.find((result) => result.status === 401)!;
    expect(lost.response.headers.getSetCookie()).toEqual([]);
    expect(await all("SELECT kind FROM sessions")).toEqual([
      { kind: "normal" },
    ]);
    expect(await all("SELECT id FROM credentials")).toHaveLength(2);
  });

  test("does not promote once the recovery session is gone", async () => {
    const client = await recovering();
    const response = await registration(client);
    // The session ends after the request was authorized.
    const result = await withEnv(
      {
        DB: failing(db, {
          before: () =>
            db.prepare("DELETE FROM sessions WHERE kind = 'recovery'").run(),
        }),
      },
      () => client.call("POST", "/api/passkeys/register/verify", { response }),
    );
    expect(result.status).toBe(401);
    expect(result.response.headers.getSetCookie()).toEqual([]);
    // Only the owner's session from sign-up is left.
    expect(await all("SELECT kind FROM sessions")).toEqual([
      { kind: "normal" },
    ]);
    expect(await all("SELECT id FROM credentials")).toHaveLength(1);
  });

  test("recovers an account that already has ten passkeys", async () => {
    const owner = new Client();
    const { recoveryCodes } = await owner.signUp();
    for (let count = 2; count <= 10; count++) await owner.addPasskey();
    const client = new Client();
    await client.call("POST", "/api/auth/recover", { code: recoveryCodes[0] });
    expect((await client.addPasskey()).status).toBe(200);
    const { passkeys } = (await client.call("GET", "/api/account")).body;
    expect(passkeys).toHaveLength(11);
    // Back to a normal session, the extra passkey can go.
    const removed = await client.call(
      "DELETE",
      "/api/passkeys/" + passkeys[0].id,
    );
    expect(removed.status).toBe(200);
    expect(
      (await client.call("POST", "/api/passkeys/register/options")).status,
    ).toBe(409);
  });
});

describe("deletion records", () => {
  test("marks the record done once the account is gone", async () => {
    const client = new Client();
    await client.signUp();
    const id = await client.userId();
    expect((await client.call("DELETE", "/api/me")).status).toBe(200);
    expect(await tombstoneRows()).toEqual([
      { kind: "account", subject: id, state: "done" },
    ]);
  });

  test("drops the record when the account deletion fails", async () => {
    const client = new Client();
    await client.signUp();
    const result = await withEnv({ DB: failing(db, { batch: true }) }, () =>
      client.call("DELETE", "/api/me"),
    );
    expect(result.status).toBe(500);
    expect(await all("SELECT id FROM users")).toHaveLength(1);
    expect(await tombstoneRows()).toEqual([]);
  });

  test("leaves a pending record that reconciliation removes", async () => {
    const client = new Client();
    await client.signUp();
    const result = await withEnv(
      {
        DB: failing(db, { batch: true }),
        TOMBSTONES: failing(tombstones, {
          sql: /^DELETE FROM tombstones WHERE id/,
        }),
      },
      () => client.call("DELETE", "/api/me"),
    );
    expect(result.status).toBe(500);
    expect((await tombstoneRows())[0]).toMatchObject({ state: "pending" });
    expect(await reconcileLocal()).toEqual({ done: 0, removed: 1, unknown: 0 });
    expect(await tombstoneRows()).toEqual([]);
    expect(await all("SELECT id FROM users")).toHaveLength(1);
  });

  test("leaves a pending record that reconciliation completes", async () => {
    const client = new Client();
    await client.signUp();
    const id = await client.userId();
    const result = await withEnv(
      { TOMBSTONES: failing(tombstones, { sql: /^UPDATE tombstones/ }) },
      () => client.call("DELETE", "/api/me"),
    );
    expect(result.status).toBe(200);
    expect(await tombstoneRows()).toEqual([
      { kind: "account", subject: id, state: "pending" },
    ]);
    expect(await reconcileLocal()).toEqual({ done: 1, removed: 0, unknown: 0 });
    expect(await tombstoneRows()).toEqual([
      { kind: "account", subject: id, state: "done" },
    ]);
  });

  test("drops the record when a passkey deletion fails", async () => {
    const client = new Client();
    await client.signUp();
    await client.addPasskey();
    const first = client.authenticator.credentials[0].id;
    const result = await withEnv(
      { DB: failing(db, { sql: /^DELETE FROM credentials/ }) },
      () => client.call("DELETE", "/api/passkeys/" + first),
    );
    expect(result.status).toBe(500);
    expect(await all("SELECT id FROM credentials")).toHaveLength(2);
    expect(await tombstoneRows()).toEqual([]);
  });
});

describe("stateless challenges", () => {
  test("issues options without writing to D1", async () => {
    const client = new Client();
    await client.signUp();
    const before = await dump();
    for (const path of [
      "/api/auth/register/options",
      "/api/auth/login/options",
      "/api/auth/reauth/options",
      "/api/passkeys/register/options",
    ]) {
      const result = await client.call("POST", path, { displayName: "a" });
      expect(result.status, path).toBe(200);
      expect(
        Buffer.from(result.body.challenge, "base64url").length,
      ).toBeGreaterThanOrEqual(32);
    }
    expect(await dump()).toBe(before);
  });

  test.each([
    [
      "a forged signature",
      (challenge: string) => {
        const bytes = Buffer.from(challenge, "base64url");
        bytes[bytes.length - 1] ^= 1;
        return bytes.toString("base64url");
      },
    ],
    [
      "a changed expiry",
      (challenge: string) => {
        const bytes = Buffer.from(challenge, "base64url");
        bytes[5] ^= 1;
        return bytes.toString("base64url");
      },
    ],
    ["a truncated challenge", (challenge: string) => challenge.slice(0, 43)],
  ])("rejects %s without writing to D1", async (_, change) => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
      challenge: change(options.body.challenge),
    });
    const before = await dump();
    const result = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(result.status).toBe(400);
    expect(await dump()).toBe(before);
  });

  test("rejects an expired or failed ceremony without writing to D1", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/auth/login/options");
    const unverified = await client.authenticator.login(options.body, {
      origin,
      rpId,
      flags: UP,
    });
    const before = await dump();
    expect(
      (
        await client.call("POST", "/api/auth/login/verify", {
          response: unverified,
        })
      ).status,
    ).toBe(400);
    const valid = await client.authenticator.login(options.body, {
      origin,
      rpId,
    });
    now += 5 * MINUTE;
    expect(
      (await client.call("POST", "/api/auth/login/verify", { response: valid }))
        .status,
    ).toBe(400);
    expect(await dump()).toBe(before);
  });

  test("accepts one of two copies of a response sent at once", async () => {
    const client = new Client();
    await client.signUp();
    const options = await client.call("POST", "/api/auth/login/options");
    const response = await client.authenticator.login(options.body, {
      origin,
      rpId,
    });
    const results = await Promise.all(
      [1, 2].map(() =>
        new Client().call("POST", "/api/auth/login/verify", { response }),
      ),
    );
    expect(
      results.map((result) => result.status).sort((a, b) => a - b),
    ).toEqual([200, 400]);
    expect(await all("SELECT kind FROM sessions")).toHaveLength(2);
  });

  test("limits new accounts to ten per ten minutes", async () => {
    now = Math.ceil(now / (10 * MINUTE)) * 10 * MINUTE;
    for (let count = 1; count <= 10; count++) await new Client().signUp();
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    const before = await dump();
    const paused = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(paused.status).toBe(429);
    expect(paused.body).toEqual({ error: "registration_paused" });
    expect(await dump()).toBe(before);
    now += 10 * MINUTE;
    await new Client().signUp();
  });

  test("stops ceremonies when the challenge secret is missing", async () => {
    const result = await withEnv({ CHALLENGE_SECRET: "" }, () =>
      new Client().call("POST", "/api/auth/login/options"),
    );
    expect(result.status).toBe(503);
    expect(result.body).toEqual({ error: "auth_unavailable" });
  });
});

describe("registration limit", () => {
  const prepared = async () => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
    });
    return () =>
      client.call("POST", "/api/auth/register/verify", {
        displayName: "a",
        response,
      });
  };
  const window = () => {
    now = Math.ceil(now / (10 * MINUTE)) * 10 * MINUTE;
  };

  test("lets only one of two racing registrations take the last slot", async () => {
    window();
    for (let count = 1; count <= 9; count++) await new Client().signUp();
    const racers = [await prepared(), await prepared()];
    const results = await Promise.all(racers.map((verify) => verify()));
    expect(
      results.map((result) => result.status).sort((a, b) => a - b),
    ).toEqual([200, 429]);
    expect(await all("SELECT id FROM users")).toHaveLength(10);
  });

  test("keeps a slot used after the account is deleted", async () => {
    window();
    const first = new Client();
    await first.signUp();
    for (let count = 2; count <= 10; count++) await new Client().signUp();
    expect((await first.call("DELETE", "/api/me")).status).toBe(200);
    const verify = await prepared();
    const result = await verify();
    expect(result.status).toBe(429);
    expect(result.body).toEqual({ error: "registration_paused" });
  });

  test("asks the rate limiter by IP before options and verify", async () => {
    const keys: string[] = [];
    let allow = true;
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        return { success: allow };
      },
    };
    const headers = { "CF-Connecting-IP": "203.0.113.7" };
    await withEnv({ REGISTRATION_LIMITER: limiter }, async () => {
      const client = new Client();
      const options = await client.call(
        "POST",
        "/api/auth/register/options",
        { displayName: "a" },
        headers,
      );
      expect(options.status).toBe(200);
      const response = await client.authenticator.register(options.body, {
        origin,
        rpId,
      });
      allow = false;
      const before = await dump();
      const denied = await client.call(
        "POST",
        "/api/auth/register/verify",
        { displayName: "a", response },
        headers,
      );
      expect(denied.status).toBe(429);
      expect(
        (
          await client.call(
            "POST",
            "/api/auth/register/options",
            { displayName: "a" },
            headers,
          )
        ).status,
      ).toBe(429);
      expect(await dump()).toBe(before);
    });
    expect(keys).toEqual(["203.0.113.7", "203.0.113.7", "203.0.113.7"]);
  });
});

describe("long credential IDs", () => {
  test.each([151, 1023])("registers a %i-byte credential ID", async (size) => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
      idLength: size,
    });
    const result = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(result.status).toBe(200);
    expect((await client.login()).status).toBe(200);
  });

  test("rejects a credential ID over 1023 bytes", async () => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
      idLength: 1024,
    });
    const result = await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    expect(result.status).toBe(400);
    expect(await all("SELECT id FROM users")).toEqual([]);
  });

  test("reconciles the deletion of a 1023-byte credential ID", async () => {
    const client = new Client();
    const options = await client.call("POST", "/api/auth/register/options", {
      displayName: "a",
    });
    const response = await client.authenticator.register(options.body, {
      origin,
      rpId,
      idLength: 1023,
    });
    await client.call("POST", "/api/auth/register/verify", {
      displayName: "a",
      response,
    });
    await client.addPasskey();
    const result = await withEnv(
      { TOMBSTONES: failing(tombstones, { sql: /^UPDATE tombstones/ }) },
      () => client.call("DELETE", "/api/passkeys/" + response.id),
    );
    expect(result.status).toBe(200);
    expect(await reconcileLocal()).toEqual({ done: 1, removed: 0, unknown: 0 });
    expect(await tombstoneRows()).toEqual([
      { kind: "credential", subject: response.id, state: "done" },
    ]);
  });
});

describe("reconciliation", () => {
  test("changes nothing in a dry run", async () => {
    const client = new Client();
    await client.signUp();
    await withEnv(
      { TOMBSTONES: failing(tombstones, { sql: /^UPDATE tombstones/ }) },
      () => client.call("DELETE", "/api/me"),
    );
    expect(await reconcileLocal({ dryRun: true })).toEqual({
      done: 1,
      removed: 0,
      unknown: 0,
    });
    expect((await tombstoneRows())[0]).toMatchObject({ state: "pending" });
    expect(await all("SELECT change_id FROM applied_changes")).toHaveLength(1);
  });
});

describe("reconciling by applied marks", () => {
  const friends = async () => {
    const [alice, bob] = [new Client(), new Client()];
    await alice.signUp("alice");
    await bob.signUp("bob");
    const [a, b] = [await alice.userId(), await bob.userId()];
    await db
      .prepare(
        "INSERT INTO friendships (user_a, user_b, created_at) VALUES (?, ?, 1)",
      )
      .bind(...(a < b ? [a, b] : [b, a]))
      .run();
    return { alice, a, b };
  };
  const doneFails = () => ({
    TOMBSTONES: failing(tombstones, { sql: /^UPDATE tombstones/ }),
  });
  const states = async () =>
    (await tombstoneRows()).map((row: Record<string, unknown>) => [
      row.kind,
      row.state,
    ]);

  test("keeps a block that was later lifted", async () => {
    const { alice, b } = await friends();
    const blocked = await withEnv(doneFails(), () =>
      alice.call("PUT", "/api/blocks/" + b),
    );
    expect(blocked.status).toBe(200);
    expect(await states()).toEqual([["block", "pending"]]);
    expect((await alice.call("DELETE", "/api/blocks/" + b)).status).toBe(200);
    expect(await reconcileLocal()).toEqual({ done: 1, removed: 0, unknown: 0 });
    expect(await states()).toEqual([["block", "done"]]);
    expect(await all("SELECT * FROM applied_changes")).toEqual([]);
  });

  test("keeps an unfriend after the two became friends again", async () => {
    const { alice, a, b } = await friends();
    const ended = await withEnv(doneFails(), () =>
      alice.call("DELETE", "/api/friends/" + b),
    );
    expect(ended.status).toBe(200);
    await db
      .prepare(
        "INSERT INTO friendships (user_a, user_b, created_at) VALUES (?, ?, 2)",
      )
      .bind(...(a < b ? [a, b] : [b, a]))
      .run();
    expect(await reconcileLocal()).toEqual({ done: 1, removed: 0, unknown: 0 });
    expect(await states()).toEqual([["friendship", "done"]]);
  });

  test("removes a record whose change rolled back, even if the state looks applied", async () => {
    const { alice, b } = await friends();
    // The block batch fails and the record cannot be dropped either.
    await db
      .prepare(
        "CREATE TRIGGER reject_block BEFORE INSERT ON blocks BEGIN SELECT RAISE(ABORT, 'injected'); END",
      )
      .run();
    try {
      const result = await withEnv(
        {
          TOMBSTONES: failing(tombstones, {
            sql: /^DELETE FROM tombstones WHERE id/,
          }),
        },
        () => alice.call("PUT", "/api/blocks/" + b),
      );
      expect(result.status).toBe(500);
    } finally {
      await db.prepare("DROP TRIGGER reject_block").run();
    }
    // A block made later by other means does not make this record true.
    await db
      .prepare(
        "INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, 3)",
      )
      .bind(await alice.userId(), b)
      .run();
    expect(await reconcileLocal()).toEqual({ done: 0, removed: 1, unknown: 0 });
    expect(await tombstoneRows()).toEqual([]);
  });

  test("clears the mark once the record is done", async () => {
    const { alice, b } = await friends();
    expect((await alice.call("PUT", "/api/blocks/" + b)).status).toBe(200);
    expect(await states()).toEqual([["block", "done"]]);
    expect(await all("SELECT * FROM applied_changes")).toEqual([]);
  });

  test("stops on a pending record without a change ID", async () => {
    await tombstones
      .prepare(
        "INSERT INTO tombstones (kind, subject, created_at, state) VALUES ('account', 'gone', 1, 'pending')",
      )
      .run();
    expect(await reconcileLocal()).toEqual({ done: 0, removed: 0, unknown: 1 });
    expect(await states()).toEqual([["account", "pending"]]);
  });
});

describe("registration window", () => {
  test("counts a late request from an old window in the latest one", async () => {
    const start = Math.ceil(now / (10 * MINUTE)) * 10 * MINUTE;
    // Late in the old window, so B's challenge is still valid after it.
    now = start + 6 * MINUTE;
    for (let count = 1; count <= 9; count++) await new Client().signUp();
    // B starts in the old window and finishes after the window turns.
    const late = new Client();
    const options = await late.call("POST", "/api/auth/register/options", {
      displayName: "b",
    });
    const response = await late.authenticator.register(options.body, {
      origin,
      rpId,
    });
    await new Client().signUp(); // A, the tenth of the old window
    now = start + 10 * MINUTE;
    await new Client().signUp(); // the first of the new window
    now = start + 10 * MINUTE - 1;
    const result = await late.call("POST", "/api/auth/register/verify", {
      displayName: "b",
      response,
    });
    expect(result.status).toBe(200);
    now = start + 10 * MINUTE + 1;
    for (let count = 3; count <= 10; count++) await new Client().signUp();
    const verify = new Client();
    const next = await verify.call("POST", "/api/auth/register/options", {
      displayName: "c",
    });
    const paused = await verify.call("POST", "/api/auth/register/verify", {
      displayName: "c",
      response: await verify.authenticator.register(next.body, {
        origin,
        rpId,
      }),
    });
    expect(paused.status).toBe(429);
  });
});
