import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { checkBudgets, linkedStylesheets } from "../perf/size-budgets.mjs";

describe("Brotli budgets", () => {
  const budgets = [{ name: "JS", pattern: /\.js$/, limit: 100 }];
  it("accepts the boundary and rejects one extra byte", () => {
    expect(() =>
      checkBudgets([{ file: "a.js", brotli: 100 }], budgets),
    ).not.toThrow();
    expect(() =>
      checkBudgets([{ file: "a.js", brotli: 101 }], budgets),
    ).toThrow(/JS.*101.*100/);
  });
  it("sums shared chunks once and fails closed on missing inputs", () => {
    expect(() =>
      checkBudgets(
        [
          { file: "a.js", brotli: 60 },
          { file: "b.js", brotli: 41 },
        ],
        budgets,
      ),
    ).toThrow();
    expect(() => checkBudgets([], budgets)).toThrow(/missing/i);
  });
  it("rejects a file a budget forbids, and passes without one", () => {
    const fonts = [
      { name: "web fonts", pattern: /\.woff2?$/, absent: true as const },
    ];
    expect(() =>
      checkBudgets([{ file: "dist/assets/a.woff2", brotli: 1 }], fonts),
    ).toThrow(/web fonts.*a\.woff2/);
    expect(
      checkBudgets([{ file: "dist/assets/a.js", brotli: 1 }], fonts),
    ).toEqual([{ name: "web fonts", brotli: 0, limit: 0 }]);
  });
});

it("budgets the engine and module worker separately despite their shared filename prefix", () => {
  expect(() =>
    checkBudgets([
      { file: "dist/index.html", brotli: 13_000 },
      { file: "dist/assets/app-hash.js", brotli: 100_000 },
      { file: "dist/assets/maplibre-gl-hash.js", brotli: 240_000 },
      { file: "dist/assets/maplibre-gl-worker-hash.js", brotli: 120_000 },
      {
        file: "dist/assets/app-hash.css",
        brotli: 13_000,
        entries: ["index.html"],
      },
    ]),
  ).not.toThrow();
});

it("budgets only the stylesheets an entry page links", () => {
  const entryBudget = [
    {
      name: "map entry CSS",
      pattern: /\.css$/,
      entry: "index.html",
      limit: 100,
    },
  ];
  const rows = [
    { file: "dist/assets/main.css", brotli: 90, entries: ["index.html"] },
    { file: "dist/assets/account.css", brotli: 500, entries: ["account.html"] },
    { file: "dist/assets/records.css", brotli: 500 },
  ];
  expect(checkBudgets(rows, entryBudget)).toEqual([
    { name: "map entry CSS", brotli: 90, limit: 100 },
  ]);
  expect(() =>
    checkBudgets([{ ...rows[0], brotli: 101 }, rows[1], rows[2]], entryBudget),
  ).toThrow(/map entry CSS.*101.*100/);
  expect(() => checkBudgets(rows.slice(1), entryBudget)).toThrow(/missing/i);
});

it("reads stylesheet links, not preloads or other links, from an entry page", () => {
  expect(
    linkedStylesheets(
      `<link rel="preload" href="/assets/font.woff2">
       <link rel="stylesheet" crossorigin href="/assets/main-a1.css">
       <link href="/assets/tokens-b2.css" rel="stylesheet">
       <link rel="icon" href="/favicon.svg">`,
    ),
  ).toEqual(["/assets/main-a1.css", "/assets/tokens-b2.css"]);
});

// What `bun run sizes --fixture --check` reads: a font file of either kind
// in the build fails the budget that forbids web fonts.
it.each(["a.woff", "a.woff2"])(
  "fails the size check of a build with %s in it",
  async (font) => {
    const cwd = await mkdtemp(join(tmpdir(), "sizes-"));
    try {
      const output = join(cwd, "dist-fixture");
      await mkdir(join(output, "assets"), { recursive: true });
      await mkdir(join(output, "data"));
      await writeFile(
        join(output, "index.html"),
        '<link rel="stylesheet" href="/assets/app.css">',
      );
      for (const file of [
        "app.css",
        "app.js",
        "maplibre-gl-a1.js",
        "maplibre-gl-worker-a1.js",
      ])
        await writeFile(join(output, "assets", file), "x");
      const run = () =>
        promisify(execFile)(
          process.execPath,
          [resolve("scripts/perf/sizes.mjs"), "--fixture", "--check"],
          { cwd },
        );
      await expect(run()).resolves.toBeDefined();
      await writeFile(join(output, "assets", font), "font");
      await expect(run()).rejects.toThrow(
        `web fonts: dist-fixture/assets/${font} must not be built`,
      );
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
