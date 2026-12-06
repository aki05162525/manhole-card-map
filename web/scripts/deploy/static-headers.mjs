function headerRules(headers) {
  const rules = [];
  for (const line of headers.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) rules.push({ path: line.trim(), lines: [] });
    else rules.at(-1)?.lines.push(line.trim());
  }
  return rules;
}
const pathPattern = (path) =>
  new RegExp(
    `^${path
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );

/**
 * The headers `headers` (`_headers`) gives the response at `path`, as
 * Static Assets applies them: every rule that matches, in order, a header
 * set twice joined by a comma, and `! Name` removing what came before.
 */
function headersFor(headers, path) {
  const applied = new Map();
  for (const rule of headerRules(headers)) {
    if (!pathPattern(rule.path).test(path)) continue;
    for (const line of rule.lines) {
      const detached = /^!\s*(.+)$/.exec(line);
      if (detached) {
        applied.delete(detached[1].trim().toLowerCase());
        continue;
      }
      const [, name, value] = /^([^:]+):\s*(.*)$/.exec(line) ?? [];
      if (!name) continue;
      const key = name.trim().toLowerCase();
      applied.set(
        key,
        applied.has(key) ? `${applied.get(key)}, ${value}` : value,
      );
    }
  }
  return applied;
}
/** The CSP the response at `path` carries (`headersFor`). */
export const cspFor = (headers, path) =>
  headersFor(headers, path).get("content-security-policy") ?? "";
