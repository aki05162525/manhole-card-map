import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useEffect, type ComponentProps, type ComponentType } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publicViews } from "../domain/public-views";
import type { Data } from "../domain/types";
import type { MapStage } from "../features/map/map-stage";
import { fakeAdapter } from "../features/map/fake-adapter";
import { screenMeta } from "./document-meta";

// Each test is a new document: the history layer, the shared data and the
// screens keep their state for the life of one.
let App: typeof import("./app").App;
type Route = import("../shared/browser/app-history").HistoryRoute;
let screens: Record<Route, ComponentType>;

// The map component stands in for MapLibre: a mount is a map screen's
// stage, whose engine is read once `start` says.
const stage = vi.hoisted(() => ({
  current: null as ComponentProps<typeof MapStage> | null,
  created: 0,
  removed: 0,
}));
vi.mock("../features/map/map-stage", () => ({
  MapStage: (props: ComponentProps<typeof MapStage>) => {
    stage.current = props;
    useEffect(() => {
      stage.created++;
      return () => {
        stage.removed++;
      };
    }, []);
    return null;
  },
  readMapEngine: () => Promise.resolve(),
}));
vi.mock("../shared/browser/painted", () => ({
  painted: () => Promise.resolve(),
}));

const card = (id: string, city: string): Data["cards"][number] => ({
  id,
  pref: "東京都",
  city,
  series: "",
  issued: "",
  acquired: "",
  status: "active",
  lid: { status: "unconfirmed" },
  placeText: null,
  hours: null,
  links: null,
});
const data: Data = {
  schema: 1,
  updated: "2026-11-06",
  evaluatedAt: "2026-11-06",
  places: ["p1", "p2"].map((id) => ({
    id,
    name: `施設${id}`,
    address: "",
    phone: "",
    coordinate: { status: "confirmed", lat: 35, lng: 139 },
  })),
  relations: [
    {
      cardId: "a",
      placeId: "p1",
      condition: "",
      periodRaw: "",
      alternativeRaw: "",
      review: "verified",
    },
    {
      cardId: "b",
      placeId: "p2",
      condition: "",
      periodRaw: "",
      alternativeRaw: "",
      review: "verified",
    },
  ],
  pins: [
    {
      id: "p1",
      kind: "place",
      cardIds: ["a"],
      pref: "東京都",
      lat: 35,
      lng: 139,
      status: "active",
    },
    {
      id: "p2",
      kind: "place",
      cardIds: ["b"],
      pref: "東京都",
      lat: 36,
      lng: 140,
      status: "active",
    },
  ],
  cards: [card("a", "千代田区"), card("b", "港区")],
};
const meta = {
  map: screenMeta.map(2),
  catalog: screenMeta.catalog(2),
  friends: screenMeta.friends(2),
  account: screenMeta.account(2),
  about: screenMeta.about(2),
};
// A prefecture's list, as its own HTML names it; the count is the build's,
// which these documents do not carry.
const tokyo = {
  title: "東京都のマンホールカード一覧｜配布場所の地図 - マンホール手帳",
  url: "https://manhole-techo.com/pref/tokyo/",
};
const canonical = () =>
  document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
const requests: string[] = [];
// The API's other answers, by method and path, for the test that sets them.
const answers = new Map<string, () => Response | Promise<Response>>();
const json = (body: unknown) => new Response(JSON.stringify(body));
// Ten codes as the Worker issues them (AU-8).
const issuedCodes = Array.from(
  { length: 10 },
  (_, index) => `AAAA-BBBB-CCCC-000${index}`,
);
let scroll = 0;
const scrolled = vi.fn((_x: number, y: number) => (scroll = y));

function head(route: Route) {
  const { title, url } = meta[route];
  document.title = title;
  document.head.innerHTML = `<link rel="canonical" href="${url}"><meta property="og:url" content="${url}"><meta name="description" content=""><meta name="viewport" content="">`;
}
function start(
  route: Route,
  url: string,
  props: Partial<ComponentProps<typeof App>> = {},
) {
  history.replaceState(null, "", url);
  head(route);
  return render(
    <App
      initial={route}
      screens={{ [route]: screens[route] }}
      meta={meta}
      {...props}
    />,
  );
}
/** The screen on view; the other stays mounted, hidden. */
function shown() {
  const slots = document.querySelectorAll<HTMLElement>(
    ".app-screen:not([data-inactive])",
  );
  expect(slots).toHaveLength(1);
  return slots[0];
}
const route = () => shown().dataset.route;
async function follow(name: string | RegExp) {
  const link = within(shown()).getAllByRole("link", { name, hidden: true })[0];
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  act(() => {
    link.dispatchEvent(event);
  });
  return event;
}
/**
 * A link in the list's content to a card on the map. The list itself links
 * its cards to their own pages, which are other documents.
 */
function mapCardLink(id: string) {
  const link = document.createElement("a");
  link.href = `/?card=${id}`;
  link.textContent = `地図で${id}を見る`;
  shown().querySelector("main")!.append(link);
  return link;
}
async function travel(direction: "back" | "forward") {
  await act(async () => {
    const moved = new Promise<void>((resolve) =>
      window.addEventListener("popstate", () => resolve(), { once: true }),
    );
    history[direction]();
    await moved;
  });
}

beforeEach(async () => {
  vi.resetModules();
  ({ App } = await import("./app"));
  screens = {
    map: (await import("./map-screen")).default,
    catalog: (await import("./catalog-screen")).default,
    friends: (await import("./friends-screen")).default,
    account: (await import("./account-screen")).default,
    about: (await import("./about-screen")).default,
  };
  stage.current = null;
  stage.created = stage.removed = 0;
  requests.length = 0;
  answers.clear();
  scroll = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      requests.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/data/full.json") return new Response(JSON.stringify(data));
      // The map's views of the same data (`domain/public-views.ts`).
      if (url.startsWith("/data/")) {
        const view = publicViews(data)[url.slice("/data/".length)];
        return view
          ? new Response(JSON.stringify(view))
          : new Response(null, { status: 404 });
      }
      // Each user's own records, told apart by the session mark.
      if (url === "/api/me/records")
        return new Response(
          document.cookie.includes("session_mark=a1")
            ? '[{"cardId":"a","receivedOn":"2026-11-01"}]'
            : "[]",
        );
      const answer = answers.get(`${init?.method ?? "GET"} ${url}`);
      if (answer) return answer();
      if (init?.method === "PUT")
        return new Response(
          JSON.stringify({
            cardId: decodeURIComponent(url.split("/").pop()!),
            receivedOn: "2026-11-12",
            updatedAt: 1,
          }),
        );
      return new Response(null, { status: 404 });
    }),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("scrollTo", scrolled);
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => scroll,
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  scrolled.mockClear();
  document.cookie = "signed_in=; Max-Age=0; Path=/";
  document.cookie = "session_mark=; Max-Age=0; Path=/";
});

it("keeps one map across round trips and gives the catalog back as it was left", async () => {
  start("catalog", "/cards");
  fireEvent.click(await screen.findByRole("link", { name: /東京都/ }));
  expect(location.pathname).toBe("/pref/tokyo/");
  // The head names the prefecture's list, as that list's own HTML does.
  expect(document.title).toBe(tokyo.title);
  expect(canonical()).toBe(tokyo.url);
  scroll = 300;

  expect((await follow("地図")).defaultPrevented).toBe(true);
  await waitFor(() => expect(route()).toBe("map"));
  expect(location.pathname + location.search).toBe("/");
  expect(document.title).toBe(meta.map.title);
  expect(canonical()).toBe(meta.map.url);
  expect(document.activeElement).toBe(
    within(shown()).getByRole("heading", { level: 1 }),
  );
  act(() => stage.current!.onSelect(["b"], "p2"));
  expect(location.search).toBe("?card=b");

  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  expect(location.pathname + location.search).toBe("/pref/tokyo/");
  expect(
    within(shown()).getByRole("link", { name: /千代田区 a/ }),
  ).toBeTruthy();
  expect(scrolled).toHaveBeenLastCalledWith(0, 300);
  // The list as it was left is still Tokyo's.
  expect(document.title).toBe(tokyo.title);
  expect(canonical()).toBe(tokyo.url);
  expect(document.activeElement).toBe(
    within(shown()).getByRole("heading", { level: 1 }),
  );

  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  // The camera and the detail are the ones left.
  expect(location.search).toBe("?card=b");
  expect(
    within(shown()).getByRole("region", { name: "カードの詳細" }),
  ).toBeTruthy();
  expect(stage.created).toBe(1);
  expect(stage.removed).toBe(0);
  // Back and forward cross the screens with each screen's own state.
  await travel("back");
  expect(route()).toBe("catalog");
  expect(location.pathname).toBe("/pref/tokyo/");
  expect(document.title).toBe(tokyo.title);
  await travel("back");
  expect(route()).toBe("map");
  expect(location.search).toBe("?card=b");
  await travel("back");
  expect(route()).toBe("map");
  expect(location.search).toBe("");
  await travel("back");
  expect(route()).toBe("catalog");
  expect(location.pathname).toBe("/pref/tokyo/");
  // Back within the list, to the whole country: the head follows.
  await travel("back");
  expect(location.pathname).toBe("/cards");
  await waitFor(() => expect(document.title).toBe(meta.catalog.title));
  expect(canonical()).toBe(meta.catalog.url);
  await travel("forward");
  expect(location.pathname).toBe("/pref/tokyo/");
  await waitFor(() => expect(document.title).toBe(tokyo.title));
  await travel("forward");
  await travel("forward");
  expect(route()).toBe("map");
  expect(location.search).toBe("?card=b");
  expect(
    within(shown()).getByRole("region", { name: "カードの詳細" }),
  ).toBeTruthy();
  expect(stage.created).toBe(1);
  // The data arrived once for both screens.
  expect(requests.filter((request) => request.includes("/data/"))).toEqual([
    "GET /data/full.json",
  ]);
});

it("opens the prefecture a navigation link names, not the list as it was left", async () => {
  start("catalog", "/pref/tokyo/");
  await screen.findByRole("link", { name: /千代田区 a/ });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  // The map's menu links the list of the prefecture on view.
  const nav = document.createElement("nav");
  nav.innerHTML = '<a href="/pref/osaka/">大阪府の一覧</a>';
  shown().append(nav);
  await follow("大阪府の一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  expect(location.pathname).toBe("/pref/osaka/");
  expect(
    within(shown()).getByRole("heading", { level: 1, name: /^大阪府/ }),
  ).toBeTruthy();
  expect(document.title).toBe(tokyo.title.replace("東京都", "大阪府"));
  expect(canonical()).toBe(tokyo.url.replace("tokyo", "osaka"));
  // The site's own link to the list still returns to it as it was left.
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  expect(location.pathname).toBe("/pref/osaka/");
});

it("recovers the catalog with its retry button after malformed public data", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({}));
  start("catalog", "/cards");
  fireEvent.click(await screen.findByRole("button", { name: "再試行" }));
  expect(await screen.findByRole("link", { name: /東京都/ })).toBeTruthy();
});

it("reads the whole data for the catalog only on the switch to it, and no details for the map", async () => {
  start("map", "/");
  await startMap();
  await waitFor(() => expect(stage.current?.pinsLoaded).toBe(true));
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  fireEvent.click(await screen.findByRole("link", { name: /東京都/ }));
  expect(
    within(shown()).getByRole("link", { name: /千代田区 a/ }),
  ).toBeTruthy();
  expect(requests.filter((request) => request.includes("/data/"))).toEqual([
    "GET /data/pins.json",
    "GET /data/full.json",
  ]);
});

it("draws the map from the whole data the catalog has read, after the map's pins failed", async () => {
  const served = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    url === "/data/pins.json"
      ? new Response(null, { status: 503 })
      : served(url, init),
  );
  start("map", "/");
  await startMap();
  await screen.findByText(/地図のピンを読み込めませんでした/);
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  await screen.findByRole("link", { name: /東京都/ });
  await follow("地図");
  await waitFor(() => expect(stage.current?.pinsLoaded).toBe(true));
  expect(screen.queryByText(/地図のピンを読み込めませんでした/)).toBeNull();
});

it("draws the map from the whole data the catalog has read, without reading its pins again", async () => {
  start("catalog", "/pref/tokyo/");
  // The cards themselves: the whole data has arrived.
  await screen.findByRole("link", { name: /千代田区 a/ });
  await follow("地図");
  await waitFor(() => expect(stage.current?.pinsLoaded).toBe(true));
  expect(requests.filter((request) => request.includes("/data/"))).toEqual([
    "GET /data/full.json",
  ]);
});

it("opens a card's place on the kept map and returns focus on back", async () => {
  start("map", "/");
  await waitFor(() => expect(stage.current).not.toBeNull());
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  fireEvent.click(await screen.findByRole("link", { name: /東京都/ }));
  const link = mapCardLink("b");
  link.focus();
  await follow("地図でbを見る");
  await waitFor(() => expect(route()).toBe("map"));
  expect(location.search).toBe("?card=b");
  await waitFor(() =>
    expect(stage.current!.selectedPins.map((pin) => pin.id)).toEqual(["p2"]),
  );
  await travel("back");
  expect(route()).toBe("catalog");
  expect(document.activeElement).toBe(link);
  expect(stage.created).toBe(1);
});

it("restores the map's search when back returns to it", async () => {
  start("map", "/");
  await waitFor(() => expect(stage.current).not.toBeNull());
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  fireEvent.click(await screen.findByRole("link", { name: /東京都/ }));
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  fireEvent.click(screen.getByRole("button", { name: "カードを検索" }));
  const dialog = document.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  fireEvent.change(within(dialog).getByRole("searchbox"), {
    target: { value: "存在しない語" },
  });
  // The empty result, once the search index has been read.
  await within(dialog).findByRole("link", { name: "地域から探す" });
  await follow("地域から探す");
  await waitFor(() => expect(route()).toBe("catalog"));
  // A link in the content names the regions, not the catalog as it was left.
  expect(location.pathname + location.search).toBe("/cards");
  // Left open, the modal would leave the catalog inert.
  expect(dialog.open).toBe(false);
  await travel("back");
  expect(route()).toBe("map");
  expect(dialog.open).toBe(true);
  expect(within(dialog).getByRole("searchbox")).toHaveProperty(
    "value",
    "存在しない語",
  );
});

it("leaves modified clicks, other pages and the screen shown to the browser", async () => {
  start("catalog", "/cards");
  await screen.findByRole("link", { name: /東京都/ });
  const header = within(shown()).getAllByRole("link", { name: "地図" })[0];
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      [modifier]: true,
    });
    header.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  }
  const middle = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 1,
  });
  header.dispatchEvent(middle);
  expect(middle.defaultPrevented).toBe(false);
  const terms = document.createElement("a");
  terms.href = "/terms";
  shown().append(terms);
  for (const link of [
    terms,
    within(shown()).getAllByRole("link", { name: "一覧", hidden: true })[0],
  ]) {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(event);
    // Another page and the catalog's own link are documents as before.
    expect(event.defaultPrevented).toBe(false);
  }
  expect(route()).toBe("catalog");
  expect(stage.created).toBe(0);
});

it("follows the link as a document when the screen cannot be loaded", async () => {
  const fallback = vi.fn();
  start("catalog", "/cards", {
    load: () => Promise.reject(new Error("chunk")),
    fallback,
  });
  await screen.findByRole("link", { name: /東京都/ });
  expect((await follow("地図")).defaultPrevented).toBe(true);
  await waitFor(() => expect(fallback).toHaveBeenCalledWith(`${origin}/`));
  expect(route()).toBe("catalog");
  expect(location.pathname).toBe("/cards");
});

/** Screen loads held open until the test settles each one. */
function heldLoads() {
  const held = new Map<
    Route,
    { resolve(screen: ComponentType): void; reject(error: Error): void }
  >();
  const load = (route: Route) =>
    new Promise<ComponentType>((resolve, reject) =>
      held.set(route, { resolve, reject }),
    );
  const settle = async (route: Route, failed = false) => {
    await waitFor(() => expect(held.has(route)).toBe(true));
    await act(async () => {
      if (failed) held.get(route)!.reject(new Error("chunk"));
      else held.get(route)!.resolve(screens[route]);
    });
  };
  return { load, settle };
}

it("keeps the screen chosen last when the load of one chosen before fails", async () => {
  const fallback = vi.fn();
  const { load, settle } = heldLoads();
  start("catalog", "/cards", { load, fallback });
  await screen.findByRole("link", { name: /東京都/ });
  await follow("出典・このサイトについて");
  await follow("地図");
  await settle("map");
  await waitFor(() => expect(route()).toBe("map"));
  await settle("about", true);
  expect(fallback).not.toHaveBeenCalled();
  expect(route()).toBe("map");
  expect(location.pathname).toBe("/");
});

it("keeps the entry travelled to last when the load of one travelled to before fails", async () => {
  const reload = vi.fn();
  const { load, settle } = heldLoads();
  history.replaceState(null, "", "/");
  history.pushState(null, "", "/about");
  history.pushState(null, "", "/cards");
  start("catalog", "/cards", { load, reload });
  await screen.findByRole("link", { name: /東京都/ });
  await travel("back");
  await travel("back");
  await settle("map");
  await waitFor(() => expect(route()).toBe("map"));
  await settle("about", true);
  expect(reload).not.toHaveBeenCalled();
  expect(route()).toBe("map");
  expect(location.pathname).toBe("/");
});

it("drops a switch still loading when back stays on the screen shown", async () => {
  const fallback = vi.fn();
  const { load, settle } = heldLoads();
  history.replaceState(null, "", "/cards");
  history.pushState(null, "", "/pref/tokyo/");
  start("catalog", "/pref/tokyo/", { load, fallback });
  await screen.findByRole("link", { name: /千代田区 a/ });
  await follow("地図");
  await travel("back");
  await settle("map");
  expect(route()).toBe("catalog");
  expect(location.pathname + location.search).toBe("/cards");
  expect(stage.created).toBe(0);
  expect(fallback).not.toHaveBeenCalled();
});

it.each([
  ["loads", false],
  ["fails", true],
])(
  "opens a link pressed while a back still loads as a document, once, when the back's screen then %s",
  async (_, failed) => {
    const fallback = vi.fn();
    const reload = vi.fn();
    const { load, settle } = heldLoads();
    history.replaceState(null, "", "/about");
    history.pushState(null, "", "/cards");
    start("catalog", "/cards", { load, fallback, reload });
    await screen.findByRole("link", { name: /東京都/ });
    await travel("back");
    expect((await follow("地図")).defaultPrevented).toBe(true);
    await settle("about", failed);
    // The list stays on view only until the browser opens the map's URL.
    expect(fallback).toHaveBeenCalledExactlyOnceWith(`${origin}/`);
    expect(reload).not.toHaveBeenCalled();
    expect(route()).toBe("catalog");
    expect(stage.created).toBe(0);
  },
);

it("loads the entry travelled to as a document when its screen cannot be loaded", async () => {
  const reload = vi.fn();
  const { load, settle } = heldLoads();
  history.replaceState(null, "", "/");
  history.pushState(null, "", "/cards");
  start("catalog", "/cards", { load, reload });
  await screen.findByRole("link", { name: /東京都/ });
  await travel("back");
  await settle("map", true);
  expect(reload).toHaveBeenCalledOnce();
});

it("opens a working catalog from a map that failed to start", async () => {
  start("map", "/");
  await waitFor(() => expect(stage.current).not.toBeNull());
  act(() => stage.current!.onError("no WebGL"));
  await follow("一覧を開く");
  await waitFor(() => expect(route()).toBe("catalog"));
  fireEvent.click(await screen.findByRole("link", { name: /東京都/ }));
  expect(
    within(shown()).getByRole("link", { name: /千代田区 a/ }),
  ).toBeTruthy();
  expect(location.pathname).toBe("/pref/tokyo/");
});

it("shares one record load between the list and the map", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  document.cookie = "session_mark=a1; Path=/";
  start("catalog", "/pref/tokyo/");
  await screen.findByRole("link", { name: /千代田区 a/ });
  await waitFor(() => expect(requests).toContain("GET /api/me/records"));
  mapCardLink("a");
  await follow("地図でaを見る");
  await waitFor(() => expect(route()).toBe("map"));
  const detail = within(shown()).getByRole("region", { name: "カードの詳細" });
  await waitFor(() =>
    expect(
      within(detail).getByRole("button", { name: /^入手済/ }),
    ).toBeTruthy(),
  );
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  expect(
    requests.filter((request) => request === "GET /api/me/records"),
  ).toHaveLength(1);
  expect(requests.filter((request) => request.includes("/data/"))).toEqual([
    "GET /data/full.json",
  ]);
});

it("reads no records and loads no records code while signed out", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  start("catalog", "/cards");
  await screen.findByRole("link", { name: /東京都/ });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  expect(requests.filter((request) => request.includes("/api/"))).toEqual([]);
});

it("loads the records again for another user signed in elsewhere before a switch", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  document.cookie = "session_mark=a1; Path=/";
  start("catalog", "/pref/tokyo/");
  await screen.findByRole("link", { name: /千代田区 a/ });
  await waitFor(() => expect(requests).toContain("GET /api/me/records"));
  document.cookie = "session_mark=b2; Path=/";
  mapCardLink("a");
  await follow("地図でaを見る");
  await waitFor(() => expect(route()).toBe("map"));
  const detail = within(shown()).getByRole("region", { name: "カードの詳細" });
  await waitFor(() =>
    expect(
      within(detail).getAllByRole("button", { name: "入手したら押す" }).length,
    ).toBeGreaterThan(0),
  );
  expect(within(detail).queryByRole("button", { name: /^入手済/ })).toBeNull();
  expect(
    requests.filter((request) => request === "GET /api/me/records"),
  ).toHaveLength(2);
});

// As after a reload on the catalog: the map's entries are in the history,
// and back mounts the map for the first time.
it.each([
  [
    "its level and selection",
    { mapFocus: { area: "kanto", pref: "東京都" } },
    "/?card=b",
  ],
  [
    "its open search",
    { mapSearch: { phase: "search", query: "港区", limit: 50, scroll: 0 } },
    "/",
  ],
])(
  "first mounted by back, the map starts from its entry: %s",
  async (_name, state, url) => {
    history.replaceState(state, "", url);
    history.pushState(null, "", "/cards");
    start("catalog", "/cards");
    await screen.findByRole("link", { name: /東京都/ });
    await travel("back");
    await waitFor(() => expect(route()).toBe("map"));
    await waitFor(() => expect(stage.current).not.toBeNull());
    if ("mapFocus" in state) {
      expect(stage.current!.focus).toEqual(state.mapFocus);
      expect(stage.current!.selectedPins.map((pin) => pin.id)).toEqual(["p2"]);
    } else {
      const dialog = document.querySelector("dialog")!;
      expect(dialog.open).toBe(true);
      expect(within(dialog).getByRole("searchbox")).toHaveProperty(
        "value",
        "港区",
      );
    }
  },
);

it("lets a position that arrives behind the catalog leave the map alone", async () => {
  let found: PositionCallback | undefined;
  vi.stubGlobal("navigator", {
    geolocation: {
      getCurrentPosition: (success: PositionCallback) => (found = success),
    },
  });
  start("map", "/");
  await waitFor(() => expect(stage.current).not.toBeNull());
  const adapter = fakeAdapter();
  act(() => stage.current!.onReady(adapter));
  fireEvent.click(within(shown()).getByRole("button", { name: "現在地" }));
  expect(found).toBeDefined();
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  act(() =>
    found!({ coords: { latitude: 35, longitude: 139 } } as GeolocationPosition),
  );
  expect(adapter.locate).not.toHaveBeenCalled();
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  // Not stuck waiting: the button asks again.
  expect(
    within(shown())
      .getByRole("button", { name: "現在地" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(adapter.locate).not.toHaveBeenCalled();
});

const signIn = (mark: string) => {
  document.cookie = "signed_in=1; Path=/";
  document.cookie = `session_mark=${mark}; Path=/`;
};
const signOut = () => {
  document.cookie = "signed_in=; Max-Age=0; Path=/";
  document.cookie = "session_mark=; Max-Age=0; Path=/";
};
// What a ceremony hands back: the stubbed PublicKeyCredential knows it.
class Passkey {
  constructor(readonly id: string) {}
  toJSON() {
    return { id: this.id };
  }
}
const isPasskey = (value: unknown) => value instanceof Passkey;
// The registration options, with the members the page checks.
const creationOptions = {
  challenge: "c",
  rp: { id: "manhole-techo.com", name: "マンホール手帳" },
  user: { id: "dXNlci0x", name: "たろう", displayName: "たろう" },
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
};
/** Passkeys as a browser that has them; every prompt succeeds. */
function passkeys() {
  vi.stubGlobal("PublicKeyCredential", {
    parseCreationOptionsFromJSON: (options: unknown) => options,
    parseRequestOptionsFromJSON: (options: unknown) => options,
    [Symbol.hasInstance]: isPasskey,
  });
  vi.stubGlobal("navigator", {
    userAgent: navigator.userAgent,
    credentials: {
      create: async () => new Passkey("new"),
      get: async () => new Passkey("old"),
    },
  });
}
const pinIds = () => stage.current!.pins.map((pin) => pin.id);
/** The map has drawn: what the records wait for. */
/** A wheel on the drawing before the map asks for the map that moves. */
async function startMap() {
  await waitFor(() => expect(stage.current).not.toBeNull());
  const drawing = document.querySelector(".level-stage");
  if (drawing) fireEvent.wheel(drawing);
  await waitFor(() => expect(stage.current?.start).toBe(true));
}
async function mapReady() {
  await startMap();
  const adapter = fakeAdapter();
  act(() => stage.current!.onReady(adapter));
}
const friendRecords = (name: string, cardId: string) => () =>
  json({
    displayName: name,
    count: 1,
    records: [{ cardId, receivedOn: "2026-11-01" }],
  });

it("shows each friend's records on the one kept map, fetched again on every visit", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  answers.set("GET /api/friends", () =>
    json({
      friends: [
        { userId: "A", displayName: "あき", count: 1, since: 0 },
        { userId: "B", displayName: "ゆう", count: 1, since: 0 },
      ],
      requests: [],
      blocks: [],
      invite: { url: "https://example.test/friends/invite#t=first" },
    }),
  );
  answers.set("GET /api/friends/A/records", friendRecords("あき", "a"));
  let answerB: (response: Response) => void = () => {};
  answers.set(
    "GET /api/friends/B/records",
    () => new Promise<Response>((resolve) => (answerB = resolve)),
  );
  start("friends", "/friends");
  await screen.findAllByRole("link", { name: "入手マップを見る" });
  await follow("入手マップを見る");
  await waitFor(() => expect(route()).toBe("map"));
  expect(location.search).toBe("?friend=A");
  await mapReady();
  await within(shown()).findByText(/あきの入手マップ/);
  await waitFor(() => expect(pinIds()).toEqual(["p1"]));

  await travel("back");
  expect(route()).toBe("friends");
  const links = await within(shown()).findAllByRole("link", {
    name: "入手マップを見る",
  });
  act(() => {
    links[1].dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
  await waitFor(() => expect(route()).toBe("map"));
  expect(location.search).toBe("?friend=B");
  // Until B's answer, nothing of A's remains.
  await within(shown()).findByText(/読み込み中/);
  expect(within(shown()).queryByText(/あきの入手マップ/)).toBeNull();
  expect(pinIds()).toEqual([]);
  await act(async () => answerB(friendRecords("ゆう", "b")()));
  await within(shown()).findByText(/ゆうの入手マップ/);
  expect(pinIds()).toEqual(["p2"]);

  // The site's own link to the map opens the user's own.
  await follow("自分の地図");
  await waitFor(() => expect(location.search).toBe(""));
  expect(route()).toBe("map");
  await waitFor(() =>
    expect(within(shown()).queryByText(/ゆうの入手マップ/)).toBeNull(),
  );
  await waitFor(() => expect(requests).toContain("GET /api/me/records"));
  expect(pinIds()).toEqual(["p1"].concat("p2"));
  // Back to B's map asks again: a removal since would show nothing.
  answers.set(
    "GET /api/friends/B/records",
    () => new Response(null, { status: 404 }),
  );
  await travel("back");
  expect(location.search).toBe("?friend=B");
  await within(shown()).findByText(/表示できません/);
  expect(pinIds()).toEqual([]);
  expect(
    requests.filter((request) => request.startsWith("GET /api/friends/")),
  ).toEqual([
    "GET /api/friends/A/records",
    "GET /api/friends/B/records",
    "GET /api/friends/B/records",
  ]);
  expect(
    requests.filter((request) => request === "GET /api/friends"),
  ).toHaveLength(2);
  expect(stage.created).toBe(1);
  expect(stage.removed).toBe(0);
});

it("writes no private value into the history across the signed-in screens", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  // The private values: a memo, a date received, names and an invite's token.
  const token = "Qv7inviteToken3x";
  const secrets = ["ひみつのメモ", "2026-11-01", "あき", "たろう", token];
  answers.set("GET /api/me/records/a", () =>
    json({
      cardId: "a",
      receivedOn: "2026-11-01",
      memo: "ひみつのメモ",
      updatedAt: 1,
    }),
  );
  answers.set("GET /api/friends", () =>
    json({
      friends: [{ userId: "A", displayName: "あき", count: 1, since: 0 }],
      requests: [],
      blocks: [],
      invite: { url: `https://example.test/friends/invite#t=${token}` },
    }),
  );
  answers.set("GET /api/friends/A/records", friendRecords("あき", "a"));
  answers.set("GET /api/account", settingsPage("たろう"));
  const written: unknown[] = [];
  const urls: string[] = [];
  for (const method of ["pushState", "replaceState"] as const) {
    const write = History.prototype[method];
    vi.spyOn(History.prototype, method).mockImplementation(function (
      this: History,
      ...args: Parameters<History["pushState"]>
    ) {
      written.push(args[0]);
      if (args[2] != null) urls.push(String(args[2]));
      write.apply(this, args);
    });
  }
  start("map", "/?card=a");
  await mapReady();
  await waitFor(() => expect(requests).toContain("GET /api/me/records/a"));
  await within(shown()).findByRole("button", { name: /^入手済/ });
  await follow("一覧");
  await waitFor(() => expect(route()).toBe("catalog"));
  await follow("フレンド");
  await waitFor(() => expect(route()).toBe("friends"));
  await follow("入手マップを見る");
  await waitFor(() => expect(route()).toBe("map"));
  await within(shown()).findByText(/あきの入手マップ/);
  await travel("back");
  expect(route()).toBe("friends");
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  await waitFor(() =>
    expect(within(shown()).getByLabelText("表示名")).toHaveProperty(
      "value",
      "たろう",
    ),
  );
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));

  expect(written.length).toBeGreaterThan(0);
  // A URL's query and fragment are read as written and decoded.
  const decode = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const read = (href: string) => {
    const url = new URL(href, location.href);
    return [url.search, url.hash]
      .flatMap((part) => [
        part,
        decode(part),
        ...new URLSearchParams(part.slice(1)).entries(),
      ])
      .flat()
      .concat(url.href);
  };
  const history = JSON.stringify([
    written,
    window.history.state,
    [...urls, location.href].map(read),
  ]);
  for (const secret of secrets) expect(history).not.toContain(secret);
});

it("forgets an account screen left halfway, recovery codes included", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  passkeys();
  answers.set("POST /api/auth/register/options", () => json(creationOptions));
  answers.set("POST /api/auth/register/verify", () => {
    signIn("a1");
    return json({ recoveryCodes: issuedCodes, sessionMark: "a1" });
  });
  answers.set("GET /api/account", () =>
    json({
      profile: {
        displayName: "たろう",
        passkeys: 1,
        recoveryCodesRemaining: 10,
        rpId: "manhole-techo.com",
        userId: "u-a1",
      },
      passkeys: [],
    }),
  );
  start("account", "/account");
  fireEvent.click(
    await screen.findByRole("button", { name: "回復コードで復旧" }),
  );
  fireEvent.change(screen.getByLabelText("回復コード"), {
    target: { value: "aaaa-bbbb" },
  });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  await follow("ログイン");
  await waitFor(() => expect(route()).toBe("account"));
  expect(
    within(shown()).getByRole("heading", { level: 1, name: "ログイン" }),
  ).toBeTruthy();
  expect(within(shown()).queryByLabelText("回復コード")).toBeNull();

  fireEvent.change(within(shown()).getByLabelText("表示名"), {
    target: { value: "たろう" },
  });
  fireEvent.click(
    within(shown()).getByRole("button", { name: "アカウントを作る" }),
  );
  await within(shown()).findByRole("list", { name: "回復コード" });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  // Registered, the map's menu offers the account now.
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  await within(shown()).findByRole("heading", { level: 1, name: "アカウント" });
  expect(
    within(shown()).queryByRole("list", { name: "回復コード" }),
  ).toBeNull();
  expect(document.body.textContent).not.toContain(issuedCodes[0]);
  expect(stage.created).toBe(1);
});

it("returns to the card after signing in, with the records, and drops them on logout", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  passkeys();
  answers.set("POST /api/auth/login/options", () => json({ challenge: "c" }));
  answers.set("POST /api/auth/login/verify", () => {
    signIn("a1");
    return json({});
  });
  answers.set("GET /api/account", () =>
    json({
      profile: {
        displayName: "たろう",
        passkeys: 1,
        recoveryCodesRemaining: 10,
        rpId: "manhole-techo.com",
        userId: "u-a1",
      },
      passkeys: [],
    }),
  );
  answers.set("POST /api/auth/logout", () => {
    signOut();
    return json({});
  });
  start("map", "/?card=a");
  await mapReady();
  await follow("ログインして記録");
  await waitFor(() => expect(route()).toBe("account"));
  expect(new URLSearchParams(location.search).get("returnTo")).toBe("/?card=a");
  fireEvent.click(
    within(shown()).getByRole("button", { name: "パスキーでログイン" }),
  );
  await waitFor(() => expect(route()).toBe("map"));
  expect(location.pathname + location.search).toBe("/?card=a");
  const detail = within(shown()).getByRole("region", { name: "カードの詳細" });
  await waitFor(() =>
    expect(
      within(detail).getByRole("button", { name: /^入手済/ }),
    ).toBeTruthy(),
  );
  expect(
    within(shown()).getAllByRole("link", { name: "アカウント", hidden: true })
      .length,
  ).toBeGreaterThan(0);
  expect(
    within(shown()).queryAllByRole("link", { name: "ログイン", hidden: true }),
  ).toEqual([]);

  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  fireEvent.click(
    await within(shown()).findByRole("button", { name: "ログアウト" }),
  );
  await within(shown()).findByRole("heading", { level: 1, name: "ログイン" });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  await within(shown()).findAllByRole("link", { name: "ログインして記録" });
  expect(within(shown()).queryByRole("button", { name: /^入手済/ })).toBeNull();
  expect(
    within(shown()).getAllByRole("link", { name: "ログイン", hidden: true })
      .length,
  ).toBeGreaterThan(0);
  expect(
    requests.filter((request) => request === "GET /api/me/records"),
  ).toHaveLength(1);
  expect(stage.created).toBe(1);
  expect(stage.removed).toBe(0);
});

it("asks the private API nothing while signed out across friends and the account", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  start("map", "/");
  await waitFor(() => expect(stage.current).not.toBeNull());
  await follow("フレンド");
  await waitFor(() => expect(route()).toBe("friends"));
  await follow("ログイン・登録へ");
  await waitFor(() => expect(route()).toBe("account"));
  expect(location.search).toBe("?returnTo=%2Ffriends");
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  expect(requests.filter((request) => request.includes("/api/"))).toEqual([]);
});

it.each([
  ["the recovery step", "/account?recover"],
  ["an invitation", "/friends/invite"],
  ["a link for LINE", "/account?openExternalBrowser=1"],
  ["a friend's map for LINE", "/?friend=A&openExternalBrowser=1"],
])("leaves %s to the browser", async (_name, href) => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  start("catalog", "/cards");
  await screen.findByRole("link", { name: /東京都/ });
  const link = document.createElement("a");
  link.href = href;
  shown().append(link);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

it("leaves the account and friends to the browser inside LINE", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (iPhone) Line/14.0.0",
  });
  start("catalog", "/cards");
  await screen.findByRole("link", { name: /東京都/ });
  for (const name of ["フレンド", "ログイン"])
    expect((await follow(name)).defaultPrevented).toBe(false);
  expect((await follow("地図")).defaultPrevented).toBe(true);
});

it("follows the link as a document when the screen shown throws", async () => {
  const fallback = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  start("catalog", "/cards", {
    load: async () => () => {
      throw new Error("render");
    },
    fallback,
  });
  await screen.findByRole("link", { name: /東京都/ });
  await follow("地図");
  await waitFor(() => expect(fallback).toHaveBeenCalledWith(`${origin}/`));
});

it("follows it with the fallback of the render in which the screen throws", async () => {
  const before = vi.fn();
  const failing = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  let broken = false;
  const Screen = () => {
    if (broken) throw new Error("render");
    return <p>別の画面</p>;
  };
  const props = {
    initial: "catalog",
    screens: { catalog: screens.catalog },
    meta,
    load: async () => Screen,
  } satisfies ComponentProps<typeof App>;
  history.replaceState(null, "", "/cards");
  head("catalog");
  const view = render(<App {...props} fallback={before} />);
  await screen.findByRole("link", { name: /東京都/ });
  await follow("地図");
  await screen.findByText("別の画面");
  broken = true;
  view.rerender(<App {...props} fallback={failing} />);
  expect(failing).toHaveBeenCalledExactlyOnceWith(`${origin}/`);
  expect(before).not.toHaveBeenCalled();
});

// A passkey prompt left open when the account is left: it may still finish.
it.each([
  ["回復コードを再発行", "再発行する", "POST /api/recovery-codes"],
  ["アカウントを削除", "削除する", "DELETE /api/me"],
])(
  "sends nothing more once the account is left during the check before %s",
  async (button, confirm, request) => {
    vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
    signIn("a1");
    let finish: (credential: unknown) => void = () => {};
    let signal: AbortSignal | undefined;
    vi.stubGlobal("PublicKeyCredential", {
      parseRequestOptionsFromJSON: (options: unknown) => options,
      [Symbol.hasInstance]: isPasskey,
    });
    vi.stubGlobal("navigator", {
      credentials: {
        get: (options: { signal?: AbortSignal }) => {
          signal = options.signal;
          return new Promise((resolve) => (finish = resolve));
        },
      },
    });
    answers.set("GET /api/account", () =>
      json({
        profile: {
          displayName: "たろう",
          passkeys: 1,
          recoveryCodesRemaining: 10,
          rpId: "manhole-techo.com",
          userId: "u-a1",
        },
        passkeys: [],
      }),
    );
    const [method, path] = request.split(" ");
    answers.set(`${method} ${path}`, () =>
      requests.filter((sent) => sent === request).length > 1
        ? json({ recoveryCodes: issuedCodes })
        : new Response(JSON.stringify({ error: "reauth_required" }), {
            status: 403,
          }),
    );
    answers.set("POST /api/auth/reauth/options", () =>
      json({ challenge: "c" }),
    );
    answers.set("POST /api/auth/reauth/verify", () => json({ ok: true }));
    start("account", "/account");
    // The settings have loaded: their buttons wait while they load.
    await screen.findByRole("button", { name: "回復コードを再発行" });
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: button })
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: button }));
    fireEvent.click(
      within(document.querySelector<HTMLElement>("dialog[open]")!).getByRole(
        "button",
        { name: confirm },
      ),
    );
    await waitFor(() =>
      expect(requests).toContain("POST /api/auth/reauth/options"),
    );
    await waitFor(() => expect(signal).toBeDefined());
    await follow("地図");
    await waitFor(() => expect(route()).toBe("map"));
    expect(signal!.aborted).toBe(true);
    await act(async () => finish(new Passkey("old")));
    await act(async () => {});
    expect(requests).not.toContain("POST /api/auth/reauth/verify");
    expect(requests.filter((sent) => sent === request)).toHaveLength(1);
  },
);

it("keeps a new session when the friends' answer for the one before is a 401", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  let answer: (response: Response) => void = () => {};
  answers.set(
    "GET /api/friends",
    () => new Promise<Response>((resolve) => (answer = resolve)),
  );
  answers.set("GET /api/account", () =>
    json({
      profile: {
        displayName: "たろう",
        passkeys: 1,
        recoveryCodesRemaining: 10,
        rpId: "manhole-techo.com",
        userId: "u-a1",
      },
      passkeys: [],
    }),
  );
  start("friends", "/friends");
  await waitFor(() => expect(requests).toContain("GET /api/friends"));
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  // Signed in again as someone else before the old answer came.
  signIn("b2");
  await act(async () =>
    answer(
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    ),
  );
  await act(async () => {});
  expect(document.cookie).toContain("signed_in=1");
  expect(document.cookie).toContain("session_mark=b2");
});

const friendsPage =
  (...names: string[]) =>
  () =>
    json({
      friends: names.map((displayName, index) => ({
        userId: `u${index}`,
        displayName,
        count: 1,
        since: 0,
      })),
      requests: [],
      blocks: [],
      invite: { url: "https://example.test/friends/invite#t=first" },
    });
const settingsPage = (displayName: string) => () =>
  json({
    profile: {
      displayName,
      passkeys: 1,
      recoveryCodesRemaining: 10,
      rpId: "manhole-techo.com",
      userId: "u-a1",
    },
    passkeys: [],
  });
/** A reply held until the test lets it go. */
function held() {
  let release: (response: Response) => void = () => {};
  const reply = () => new Promise<Response>((resolve) => (release = resolve));
  return { reply, release: (response: Response) => release(response) };
}

it("shows the friends read before at once on a return and swaps in the fresh read", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  answers.set("GET /api/friends", friendsPage("あき"));
  answers.set("POST /api/invite", () =>
    json({ url: "https://example.test/friends/invite#t=second" }),
  );
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const copy = () =>
    fireEvent.click(within(shown()).getByRole("button", { name: /コピー/ }));
  start("map", "/");
  await mapReady();
  await follow("フレンド");
  await waitFor(() => expect(route()).toBe("friends"));
  await within(shown()).findByText("あき");
  fireEvent.click(
    within(shown()).getByRole("button", { name: "リンクを作り直す" }),
  );
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]")!;
  fireEvent.click(within(dialog).getByRole("button", { name: "作り直す" }));
  await waitFor(() => expect(dialog.open).toBe(false));
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));

  const fresh = held();
  answers.set("GET /api/friends", fresh.reply);
  await follow("フレンド");
  await waitFor(() => expect(route()).toBe("friends"));
  // Drawn from memory: no wait, no loading line.
  expect(within(shown()).getByText("あき")).toBeTruthy();
  expect(document.body.textContent).not.toContain("読み込み中");
  // The link replaced before, not the one of the read kept from the entry.
  copy();
  expect(writeText).toHaveBeenLastCalledWith(
    "https://example.test/friends/invite#t=second",
  );
  await act(async () => fresh.release(friendsPage("あき", "ゆう")()));
  await within(shown()).findByText("ゆう");
});

it("shows the account's settings read before at once on a return and swaps in the fresh read", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  answers.set("GET /api/account", settingsPage("たろう"));
  start("map", "/");
  await mapReady();
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  await waitFor(() =>
    expect(within(shown()).getByLabelText("表示名")).toHaveProperty(
      "value",
      "たろう",
    ),
  );
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  const fresh = held();
  answers.set("GET /api/account", fresh.reply);
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  expect(within(shown()).getByLabelText("表示名")).toHaveProperty(
    "value",
    "たろう",
  );
  expect(within(shown()).getByText("10")).toBeTruthy();
  await act(async () => fresh.release(settingsPage("じろう")()));
  await waitFor(() =>
    expect(within(shown()).getByLabelText("表示名")).toHaveProperty(
      "value",
      "じろう",
    ),
  );
  expect(
    requests.filter((request) => request === "GET /api/account"),
  ).toHaveLength(2);
});

it.each([
  ["another user signed in", () => signIn("b2")],
  ["a logout", () => signOut()],
])(
  "keeps nothing read before for the next screen after %s",
  async (_name, change) => {
    vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
    signIn("a1");
    answers.set("GET /api/friends", friendsPage("あき"));
    start("map", "/");
    await mapReady();
    await follow("フレンド");
    await waitFor(() => expect(route()).toBe("friends"));
    await within(shown()).findByText("あき");
    await follow("地図");
    await waitFor(() => expect(route()).toBe("map"));
    change();
    const fresh = held();
    answers.set("GET /api/friends", fresh.reply);
    await follow("フレンド");
    await waitFor(() => expect(route()).toBe("friends"));
    expect(within(shown()).queryByText("あき")).toBeNull();
    await act(async () => fresh.release(friendsPage("ゆう")()));
    if (document.cookie.includes("signed_in=1")) {
      await within(shown()).findByText("ゆう");
      expect(
        requests.filter((request) => request === "GET /api/friends"),
      ).toHaveLength(2);
    } else
      expect(
        requests.filter((request) => request === "GET /api/friends"),
      ).toHaveLength(1);
  },
);

// The account's settings are read only once they open: their read tells the
// passkey manager every passkey there is (AU-15), and one read ahead may be
// from before a passkey was added elsewhere.
it("starts reading the friends, not the account, when the menu opens, and only once", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  signIn("a1");
  answers.set("GET /api/friends", friendsPage("あき"));
  answers.set("GET /api/account", settingsPage("たろう"));
  start("map", "/");
  await mapReady();
  fireEvent.click(within(shown()).getByRole("button", { name: "メニュー" }));
  await waitFor(() => expect(requests).toContain("GET /api/friends"));
  for (const link of within(shown()).getAllByRole("link", {
    name: "アカウント",
  }))
    fireEvent.pointerDown(link);
  await act(async () => {});
  expect(requests).not.toContain("GET /api/account");
  await follow("フレンド");
  await waitFor(() => expect(route()).toBe("friends"));
  await within(shown()).findByText("あき");
  await follow("アカウント");
  await waitFor(() => expect(route()).toBe("account"));
  await within(shown()).findByLabelText("表示名");
  expect(
    requests.filter((request) => request === "GET /api/friends"),
  ).toHaveLength(1);
  expect(
    requests.filter((request) => request === "GET /api/account"),
  ).toHaveLength(1);
});

it("reads nothing private when the menu opens while signed out", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  start("map", "/");
  await mapReady();
  fireEvent.click(within(shown()).getByRole("button", { name: "メニュー" }));
  const link = within(shown()).getAllByRole("link", { name: "フレンド" })[0];
  fireEvent.pointerDown(link);
  fireEvent.focus(link);
  await act(async () => {});
  expect(requests.filter((request) => request.includes("/api/"))).toEqual([]);
});

/** About's summary of a fixture build, as the build puts it on every screen's root. */
function aboutRoot() {
  const root = document.createElement("div");
  root.id = "root";
  Object.assign(root.dataset, {
    cardCount: "1313",
    placeCount: "1200",
    asOf: "2026-11-06",
    fixture: "true",
  });
  document.body.append(root);
  return () => root.remove();
}

it("shows about over the kept map, as its own HTML does, and drops it when left", async () => {
  const removeRoot = aboutRoot();
  try {
    start("map", "/");
    await mapReady();
    await follow("このサイトについて");
    await waitFor(() => expect(route()).toBe("about"));
    expect(location.pathname).toBe("/about");
    expect(within(shown()).getByText(/検証用の架空データです/)).toBeTruthy();
    expect(document.title).toBe(meta.about.title);
    await follow("地図");
    await waitFor(() => expect(route()).toBe("map"));
    expect(
      document.querySelector('.app-screen[data-route="about"]'),
    ).toBeNull();
    await follow("このサイトについて");
    await waitFor(() => expect(route()).toBe("about"));
    await travel("back");
    expect(route()).toBe("map");
    expect(stage.created).toBe(1);
    expect(stage.removed).toBe(0);
  } finally {
    removeRoot();
  }
});

it("opens about at the part a link names and leaves its own fragments to the browser", async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  start("catalog", "/cards");
  await screen.findByRole("link", { name: /東京都/ });
  await follow("出典・このサイトについて");
  await waitFor(() => expect(route()).toBe("about"));
  expect(location.pathname + location.hash).toBe("/about#credits");
  const credits = document.getElementById("credits")!;
  expect(scrolled.mock.contexts).toContain(credits);
  expect(document.activeElement).toBe(credits);
  const own = document.createElement("a");
  own.href = "#credits";
  shown().append(own);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  own.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

it("switches from about's own document to the catalog and the map", async () => {
  start("about", "/about");
  expect((await follow("一覧")).defaultPrevented).toBe(true);
  await waitFor(() => expect(route()).toBe("catalog"));
  await screen.findByRole("link", { name: /東京都/ });
  await follow("地図");
  await waitFor(() => expect(route()).toBe("map"));
  await waitFor(() => expect(stage.current).not.toBeNull());
  expect(stage.created).toBe(1);
});
