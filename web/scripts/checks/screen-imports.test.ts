import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import {
  checkAuthBoundary,
  checkCatalogDependencies,
} from "../deploy/check-deploy.mjs";

// The checks read the shape Vite writes a dynamic import in: the import
// wrapped in an arrow with its preloads. Built here by Vite itself, so a
// change of that shape cannot hide another screen loaded at a module's top
// level (where it runs with the page) as one left to a later switch.
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "screen-imports-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// A page whose entry imports `screen` (with a stylesheet, which Vite
// preloads beside it), at the top level or in a function called later.
async function buildPage(page: string, screen: string, inFunction: boolean) {
  const source = join(root, "src");
  await mkdir(source);
  await writeFile(
    join(source, page),
    `<!doctype html><script type="module" blocking="render" src="./entry.js"></script>`,
  );
  await writeFile(
    join(source, "entry.js"),
    inFunction
      ? `export const open = () => import("./${screen}.js").then((m) => m.mount());\ndocument.body.addEventListener("click", open);\n`
      : `import("./${screen}.js").then((m) => m.mount());\n`,
  );
  await writeFile(
    join(source, `${screen}.js`),
    `import "./${screen}.css";\nexport const mount = () => ${JSON.stringify(
      screen === "map-screen"
        ? "maplibre"
        : "navigator.credentials /api/auth/login",
    )};\n`,
  );
  await writeFile(join(source, `${screen}.css`), ".screen{color:red}");
  const dist = join(root, "dist");
  await build({
    configFile: false,
    root: source,
    logLevel: "silent",
    // As the site's config does: Vite drops the source tag's attributes.
    plugins: [
      {
        name: "document-render-block",
        transformIndexHtml: {
          order: "post",
          handler: (html) =>
            html.replace(
              /<script\b(?=[^>]*\btype="module")/g,
              '<script blocking="render"',
            ),
        },
      },
    ],
    build: {
      outDir: dist,
      emptyOutDir: true,
      rolldownOptions: { input: join(source, page) },
    },
  });
  // The other pages the checks walk, with no script of their own.
  for (const other of [
    "index.html",
    "cards.html",
    "about.html",
    "404.html",
    "account.html",
    "terms.html",
    "friends.html",
    "friends/invite.html",
  ])
    if (other !== page) {
      await mkdir(join(dist, other, ".."), { recursive: true });
      await writeFile(join(dist, other), "<!doctype html>");
    }
  return dist;
}

test.each([
  [
    "cards.html",
    "map-screen",
    checkCatalogDependencies,
    "Catalog map dependency",
  ],
  [
    "index.html",
    "account-screen",
    checkAuthBoundary,
    "Passkey code in index.html",
  ],
] as const)(
  "%s may import %s only for a later switch, as Vite builds it",
  async (page, screen, check, error) => {
    await expect(
      check(await buildPage(page, screen, true)),
    ).resolves.toBeUndefined();
    await rm(join(root, "src"), { recursive: true });
    await expect(check(await buildPage(page, screen, false))).rejects.toThrow(
      error,
    );
  },
  60_000,
);
