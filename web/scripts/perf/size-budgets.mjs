// Bytes, Brotli quality 11, without depending on generated chunk hashes.
// Measured on the fixture build with accounts enabled, as the site is built.
// "all …" budgets sum every page's assets, shared and lazy chunks included, so
// they catch growth anywhere. "map entry CSS" sums only the stylesheets that
// index.html links, so growth on map startup shows up on its own.
export const budgets = [
  {
    name: "module worker",
    pattern: /\/assets\/maplibre-gl-worker-.*\.m?js$/,
    limit: 130_000,
  },
  // 552,584 bytes, plus 2%. 524,487 without accounts, which the budget was
  // counted from before (522,816 plus 2%): their code is the rest, about
  // 28KB, nearly all in chunks the account, friends and record views load
  // (records-entry 6.1KB, japan-time 2.6KB, friends-screen 2.5KB, seal and
  // invite 1.2KB each); in the map's own chunks (main, map-screen,
  // map-resources, site-menu, card-map) about 1.3KB.
  { name: "all JavaScript", pattern: /\/assets\/.*\.m?js$/, limit: 563_000 },
  {
    name: "MapLibre",
    pattern: /\/assets\/maplibre-gl-(?!worker-).*\.m?js$/,
    limit: 250_000,
  },
  // 34,621 bytes, plus 2%. 32,729 without accounts (32,347 plus 2% before):
  // the record editor's records.css (1.7KB), and the shared controls
  // (shared/ui/controls.css, one copy of the shared rules) split out of
  // account.css into a file of their own (0.2KB more).
  // Includes the map detail and its enlarged card image.
  { name: "all CSS", pattern: /\/assets\/.*\.css$/, limit: 35_300 },
  // 14,006 bytes, plus 2%: the tokens and the screen's own CSS (map-screen,
  // site-menu, app, card-data), which the page's script waits for. They are
  // linked after the HTML's own drawing, whose rules the HTML holds
  // (below), so its first paint waits for none of them.
  {
    name: "map entry CSS",
    pattern: /\/assets\/.*\.css$/,
    entry: "index.html",
    limit: 14_300,
  },
  // 12,760 bytes, plus 2%: the map's HTML draws its first view by itself,
  // the search bar and the national level (its coast, about 3.3KB), with
  // the script that places it (about 4.8KB; it places no prefecture) and the
  // rules they use (about 2.6KB; scripts/build/first-paint.mjs). 2,115
  // before, with the bar alone, when the first paint waited for the
  // stylesheets above. The whole of it is to come in the first round trip
  // (about 14KB). 12,910 with accounts, within the same budget.
  { name: "map HTML", pattern: /^[^/]+\/index\.html$/, limit: 13_000 },
  // Pages are written in the device's fonts: a web font's sheet held the
  // first paint back, and its files shared the line with the map.
  { name: "web fonts", pattern: /\.woff2?$/, absent: true },
];
export function checkBudgets(rows, limits = budgets) {
  return limits.map(({ name, pattern, entry, limit, absent }) => {
    if (absent) {
      const found = rows.filter((row) => pattern.test(row.file));
      if (found.length)
        throw new Error(`${name}: ${found[0].file} must not be built`);
      return { name, brotli: 0, limit: 0 };
    }
    const matches = rows.filter(
      (row) =>
        pattern.test(row.file) && (!entry || row.entries?.includes(entry)),
    );
    if (!matches.length) throw new Error(`${name}: missing budget inputs`);
    const bytes = matches.reduce((total, row) => total + row.brotli, 0);
    if (!Number.isFinite(bytes) || bytes > limit)
      throw new Error(
        `${name}: ${bytes} bytes exceeds ${limit} bytes Brotli budget`,
      );
    return { name, brotli: bytes, limit };
  });
}

/** Stylesheet hrefs an HTML page links (not preloads or other links). */
export function linkedStylesheets(html) {
  return [...html.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => /\brel=["']?stylesheet\b/i.test(tag))
    .map((tag) => tag.match(/\bhref=["']([^"']+)["']/i)?.[1])
    .filter(Boolean);
}
