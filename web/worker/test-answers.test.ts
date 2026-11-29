import { expect, test } from "vitest";
import { checkedAnswers } from "./test-answers";

const origin = "https://manhole-techo.com";
const profile = {
  rpId: "manhole-techo.com",
  userId: "user-1",
  displayName: "name",
  passkeys: 1,
  recoveryCodesRemaining: 10,
};
const recoveryCodes = Array.from({ length: 10 }, (_, index) =>
  `${index}`.padStart(16, "A").replace(/(.{4})(?!$)/g, "$1-"),
);
const mark = "0123456789abcdef";
const begins = [
  `__Host-session=${"a".repeat(43)}; Path=/; Secure; HttpOnly`,
  "signed_in=1; Path=/; Secure",
  `session_mark=${mark}; Path=/; Secure`,
];

// What the checker makes of an answer: undefined when it passes, else the
// failed expectation's message.
async function verdict(path: string, body: unknown, cookies: string[] = []) {
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  const check = checkedAnswers(
    async () => new Response(JSON.stringify(body), { headers }),
  );
  try {
    await check(new Request(origin + path, { method: "POST" }), {});
    return undefined;
  } catch (error) {
    return String(error);
  }
}

test("holds a registration to naming the session it began", async () => {
  const register = "/api/auth/register/verify";
  const answer = { ...profile, recoveryCodes };
  expect(
    await verdict(register, { ...answer, sessionMark: mark }, begins),
  ).toBeUndefined();
  expect(await verdict(register, answer, begins)).toBeDefined();
  expect(
    await verdict(
      register,
      { ...answer, sessionMark: "fedcba9876543210" },
      begins,
    ),
  ).toBeDefined();
  // Without the cookies the session was never begun.
  expect(await verdict(register, answer)).toBeDefined();
});

test("holds only a recovery's passkey registration to naming its session", async () => {
  const add = "/api/passkeys/register/verify";
  expect(
    await verdict(add, { ...profile, sessionMark: mark }, begins),
  ).toBeUndefined();
  expect(await verdict(add, profile, begins)).toBeDefined();
  // A promotion rotating __Host-session cannot omit session_mark and sessionMark together.
  expect(await verdict(add, profile, begins.slice(0, 2))).toBeDefined();
  // A signed-in user's added passkey begins no session.
  expect(await verdict(add, profile)).toBeUndefined();
});
