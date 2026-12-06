/** Keep a shared card reachable if the map screen cannot start. */
export function openMapCatalog() {
  const catalog = new URL("/cards", location.origin);
  const card = new URLSearchParams(location.search).get("card");
  if (card) catalog.searchParams.set("card", card);
  location.replace(catalog.href);
}
