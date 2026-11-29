import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createCardCatalog } from "../../domain/card-catalog";
import {
  embedCatalogSummary,
  readCatalogSummary,
  summarizeCatalog,
} from "../../domain/catalog-summary";
import type { Data } from "../../domain/types";
import { fixtureData } from "../../../scripts/build/fixtures";
import { replaceDocument } from "../../shared/browser/app-history";
import { ScreenActivity } from "../../shared/browser/screen-activity";
// As the app holds them: one host of the records above the screens.
import { RecordsHost } from "../../features/records/records-entry";
import { CardsPage } from "./cards-page";

const data: Data = {
  schema: 1,
  updated: "",
  evaluatedAt: "2026-11-06",
  cards: Array.from({ length: 52 }, (_, index) => ({
    id: `test-${String(index).padStart(3, "0")}`,
    city: index === 51 ? "別の市" : "検索市",
    pref: index === 51 ? "東京都" : "北海道",
    series: "",
    issued: "",
    acquired: "",
    status: index === 0 ? "ended" : "unknown",
    lid: { status: "unconfirmed" },
    placeText: null,
    hours: null,
    links: null,
  })),
  places: [
    {
      id: "facility",
      name: "試験施設",
      address: "試験住所",
      phone: "",
      coordinate: { status: "confirmed", lat: 43, lng: 141 },
    },
  ],
  relations: [
    {
      cardId: "test-001",
      placeId: "facility",
      condition: "",
      periodRaw: "",
      alternativeRaw: "",
      review: "verified",
    },
  ],
  pins: [
    {
      id: "facility",
      cardIds: ["test-001"],
      kind: "place",
      pref: "北海道",
      status: "unknown",
      lat: 43,
      lng: 141,
    },
  ],
};
vi.mock("../../domain/card-catalog", { spy: true });
// jsdom cannot leave the document; the old-URL redirect is observed instead.
vi.mock("../../shared/browser/app-history", { spy: true });
// `waiting` holds the data back until `arrive()`, as the network does.
// `error` and `action` stand for a failed load, `reload` for its way out.
const loading = vi.hoisted(() => ({
  waiting: false,
  arrive: () => {},
  error: "",
  action: "再試行",
  reload: () => {},
}));
vi.mock("../../features/card-data/use-catalog-data", async () => {
  const { useState } = await import("react");
  return {
    useCatalogData: () => {
      const [ready, setReady] = useState(!loading.waiting);
      loading.arrive = () => setReady(true);
      return {
        data: ready ? data : null,
        error: loading.error,
        action: loading.action,
        fixture: false,
        reload: loading.reload,
      };
    },
  };
});
beforeEach(() => {
  window.history.replaceState({ owner: "preserved" }, "", "/cards");
  vi.clearAllMocks();
  vi.mocked(replaceDocument).mockImplementation(() => {});
  loading.waiting = false;
  loading.error = "";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.cookie = "signed_in=; Max-Age=0; Path=/";
});
const where = () => window.location.pathname + window.location.search;
async function traverse(direction: "back" | "forward", url: string) {
  window.history[direction]();
  await waitFor(() => expect(where()).toBe(url));
}
function results() {
  return within(screen.getByRole("region", { name: /枚/ }));
}
/** What the built cards.html hands the entry. */
function builtSummary(source: Data) {
  const root = document.createElement("div");
  root.innerHTML = embedCatalogSummary(
    "<div data-catalog-summary></div>",
    summarizeCatalog(source),
  );
  return readCatalogSummary((root.firstElementChild as HTMLElement).dataset);
}
function arrive() {
  act(() => loading.arrive());
}
/** The logo and skeleton that stand in for the results. */
function loadingStatus() {
  return (
    screen.queryByText("カード情報を読み込み中…")?.closest('[role="status"]')
      ?.textContent ?? null
  );
}

/**
 * The prefecture as the page's heading shows it. What follows it names the
 * page for a reader who cannot see the notebook around it, and for a search.
 */
function prefHeading() {
  const heading = screen.getByRole("heading", { level: 1 });
  expect(heading.textContent).toBe(
    `${heading.firstChild?.textContent}のマンホールカード一覧と配布場所`,
  );
  expect(heading.querySelector(".catalog-sr-only")?.textContent).toBe(
    "のマンホールカード一覧と配布場所",
  );
  return heading.firstChild?.textContent;
}

/** The count and the date written at the head of the page. */
const pageHead = () =>
  [".techo-count", ".catalog-intro .catalog-date"].map(
    (selector) => document.querySelector(selector)?.textContent,
  );
it("counts the build's summary as the catalog counts the same data", () => {
  const source: Data = {
    ...fixtureData,
    evaluatedAt: "2026-11-06",
    cards: [
      ...fixtureData.cards,
      { ...fixtureData.cards[0], id: "x", pref: "" },
    ],
  };
  const catalog = createCardCatalog(source);
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(source)} />);
  const shown = Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>("[data-pref]")].map((button) => [
      button.dataset.pref,
      Number(button.querySelector("span")!.textContent.replace("枚", "")),
    ]),
  );
  expect(shown).toEqual(
    Object.fromEntries(
      [...catalog.areas.flatMap((area) => area.prefectures), catalog.other].map(
        (pref) => [pref.code, pref.total],
      ),
    ),
  );
  expect(pageHead()).toEqual([
    `${catalog.total}枚`,
    `${source.evaluatedAt} 現在`,
  ]);
});

it("puts a skip link before the header and targets the main content even while loading", () => {
  loading.waiting = true;
  const { container } = render(<CardsPage />);
  const skip = screen.getByRole("link", { name: "本文へ移動" });
  expect(container.querySelector("a, button, input, select")).toBe(skip);
  const main = screen.getByRole("main");
  expect(document.getElementById(skip.getAttribute("href")!.slice(1))).toBe(
    main,
  );
  main.focus();
  expect(document.activeElement).toBe(main);
});

it("shows the first view from the build's summary and keeps it when the data arrives", () => {
  loading.waiting = true;
  const { container } = render(<CardsPage summary={builtSummary(data)} />);
  expect(screen.queryByText(/読み込み中/)).toBeNull();
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    "マンホールカード一覧",
  );
  expect(pageHead()).toEqual(["52枚", "2026-11-06 現在"]);
  expect(screen.getByRole("link", { name: /北海道.*51.*枚/ })).toBeTruthy();
  expect(screen.getByRole("link", { name: /東京都.*1.*枚/ })).toBeTruthy();
  expect(screen.getByRole("searchbox").getAttribute("placeholder")).toBe(
    "自治体・施設・番号",
  );
  const before = container.innerHTML;
  arrive();
  expect(container.innerHTML).toBe(before);
});

it("acts on a prefecture or a search before the data arrives and fills the results after", async () => {
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  fireEvent.click(screen.getByRole("link", { name: /北海道.*51.*枚/ }));
  expect(where()).toBe("/pref/hokkaido/");
  expect(screen.getByRole("combobox")).toHaveProperty("value", "01");
  expect(prefHeading()).toBe("北海道");
  expect(pageHead()[0]).toBe("51枚");
  expect(loadingStatus()).toContain("カード情報を読み込み中…");
  expect(screen.queryByRole("region", { name: "地域から選ぶ" })).toBeNull();
  await traverse("back", "/cards");
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "地域から選ぶ" })).toBeTruthy(),
  );
  expect(loadingStatus()).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "検索市" },
  });
  fireEvent.submit(screen.getByRole("search"));
  expect(where()).toBe(`/cards?q=${encodeURIComponent("検索市")}`);
  expect(loadingStatus()).toContain("カード情報を読み込み中…");
  expect(screen.queryByRole("article")).toBeNull();
  arrive();
  expect(loadingStatus()).toBeNull();
  expect(results().getAllByRole("article")).toHaveLength(50);
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "検索市");
});

it("opens a filtered URL with the loading results until the data arrives", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/?page=2");
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  expect(loadingStatus()).toContain("カード情報を読み込み中…");
  expect(screen.queryByRole("article")).toBeNull();
  arrive();
  expect(loadingStatus()).toBeNull();
  expect(results().getAllByRole("article")).toHaveLength(1);
});

it("leaves Japanese input to the keyboard's defaults", () => {
  render(<CardsPage />);
  // iOS can lose Japanese conversion when these are switched off.
  for (const name of ["autocorrect", "spellcheck", "autocapitalize"])
    expect(screen.getByRole("searchbox").hasAttribute(name)).toBe(false);
  // Safari AutoFill reads 「カード番号」 as a credit card number and locks the
  // keyboard to Latin letters.
  expect(screen.getByRole("searchbox").getAttribute("autocomplete")).toBe(
    "off",
  );
  expect(screen.getByLabelText(/自治体・施設・番号/)).toBe(
    screen.getByRole("searchbox"),
  );
  expect(document.body.textContent).not.toContain("カード番号");
});
it.each(["/cards", "/cards.html"])(
  "keeps prefecture, submitted search and pagination through history from %s",
  async (initialPath) => {
    window.history.replaceState({ owner: "preserved" }, "", initialPath);
    render(<CardsPage />);
    expect(screen.queryByRole("article")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: /北海道.*51.*枚/ }));
    // The prefecture's list has its own path, whichever name the list had.
    expect(where()).toBe("/pref/hokkaido/");
    expect(screen.getByRole("combobox")).toHaveProperty("value", "01");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: " 検索市 " },
    });
    expect(where()).toBe("/pref/hokkaido/");
    fireEvent.submit(screen.getByRole("search"));
    const searched = `/pref/hokkaido/?q=${encodeURIComponent("検索市")}`;
    expect(where()).toBe(searched);
    fireEvent.click(screen.getByRole("button", { name: "次へ" }));
    expect(where()).toBe(`${searched}&page=2`);
    expect(results().getAllByRole("article")).toHaveLength(1);
    expect(pageHead()).toEqual(["51枚", "2026-11-06 現在"]);
    expect(document.activeElement).toBe(
      results().getByRole("heading", { level: 2 }),
    );
    await traverse("back", searched);
    await waitFor(() =>
      expect(results().getAllByRole("article")).toHaveLength(50),
    );
    await traverse("back", "/pref/hokkaido/");
    await waitFor(() =>
      expect(screen.getByRole("searchbox")).toHaveProperty("value", ""),
    );
    await traverse("back", initialPath);
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(screen.queryByRole("article")).toBeNull();
    await traverse("forward", "/pref/hokkaido/");
    await waitFor(() =>
      expect(screen.getByRole("combobox")).toHaveProperty("value", "01"),
    );
    expect(window.history.state.owner).toBe("preserved");
  },
);

it("keeps prefecture, search and page through another screen's entries", async () => {
  const searched = `/pref/hokkaido/?q=${encodeURIComponent("検索市")}&page=2`;
  window.history.replaceState({ owner: "preserved" }, "", searched);
  render(<CardsPage />);
  const shown = () => {
    expect(screen.getByRole("combobox")).toHaveProperty("value", "01");
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "検索市");
    expect(results().getAllByRole("article")).toHaveLength(1);
  };
  shown();
  const mapState = { mapFocus: { area: "kanto", pref: null } };
  act(() => {
    window.history.pushState(mapState, "", "/?card=test-000");
    window.dispatchEvent(new PopStateEvent("popstate", { state: mapState }));
  });
  shown();
  // The catalog is not the current screen, so its controls leave the entry alone.
  fireEvent.click(screen.getByRole("button", { name: "前へ" }));
  expect(window.location.pathname + window.location.search).toBe(
    "/?card=test-000",
  );
  expect(window.history.state).toEqual(mapState);
  shown();
  await traverse("back", searched);
  shown();
});
it("sends an old detail URL to the card's page in place of its entry, once the card is known", () => {
  window.history.replaceState({}, "", "/cards?pref=01&card=test-001");
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  // Unvalidated: the id may not be a card at all.
  expect(replaceDocument).not.toHaveBeenCalled();
  arrive();
  expect(vi.mocked(replaceDocument).mock.calls).toEqual([["/card/test-001/"]]);
  // Should the browser refuse, the same place is one link away.
  expect(
    within(screen.getByRole("status"))
      .getByRole("link", { name: "カードの案内ページ" })
      .getAttribute("href"),
  ).toBe("/card/test-001/");
  expect(document.querySelector(".card-detail-content")).toBeNull();
});

it("keeps an old detail URL of an unknown card on the list, with the way back", () => {
  window.history.replaceState({ owner: "direct" }, "", "/cards?card=missing");
  render(<CardsPage />);
  expect(replaceDocument).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain(
    "指定されたカードは見つかりません",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "条件をリセットして一覧へ戻る" }),
  );
  expect(window.location.pathname + window.location.search).toBe("/cards");
  expect(window.history.state.owner).toBe("direct");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("region", { name: "地域から選ぶ" })).toBeTruthy();
});

it("leaves the location alone while the map is shown over an old detail URL, until the list returns", () => {
  window.history.replaceState({}, "", "/cards?card=test-001");
  loading.waiting = true;
  const page = (active: boolean) => (
    <ScreenActivity value={active}>
      <CardsPage summary={builtSummary(data)} />
    </ScreenActivity>
  );
  const { rerender } = render(page(true));
  // The same document moves to the map; the list stays mounted and hidden.
  const listEntry = window.history.state;
  window.history.pushState({}, "", "/?card=test-000");
  rerender(page(false));
  arrive();
  expect(replaceDocument).not.toHaveBeenCalled();
  // Shown again over the map's entry: still not the list's to replace.
  rerender(page(true));
  expect(replaceDocument).not.toHaveBeenCalled();
  rerender(page(false));
  window.history.pushState(listEntry, "", "/cards?card=test-001");
  rerender(page(true));
  expect(vi.mocked(replaceDocument).mock.calls).toEqual([["/card/test-001/"]]);
});

it("builds the catalog once, reusing it across draft input", () => {
  window.history.replaceState({ owner: "preserved" }, "", "/cards?q=検索市");
  render(<CardsPage />);
  expect(createCardCatalog).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "draft" },
  });
  expect(createCardCatalog).toHaveBeenCalledTimes(1);
});

it("does not rebuild IDs, recount pins or render rows when only draft input changes", () => {
  window.history.replaceState({ owner: "preserved" }, "", "/cards?q=検索市");
  render(<CardsPage />);
  const catalog = vi.mocked(createCardCatalog).mock.results[0].value;
  const keys = vi.spyOn(catalog.cardsById, "keys");
  const entries = vi.spyOn(catalog.entriesById, "get");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "draft" },
  });
  expect(keys).not.toHaveBeenCalled();
  expect(entries).not.toHaveBeenCalled();
  expect(results().getAllByRole("article")).toHaveLength(50);
});

it("removes full-width edition suffixes from catalog row titles and action labels", () => {
  const previous = data.cards[0].city;
  data.cards[0].city = "東京23区 （A001）";
  try {
    window.history.replaceState({ owner: "preserved" }, "", "/pref/hokkaido/");
    render(<CardsPage />);
    expect(
      results().getByRole("heading", { name: "東京23区 test-000", level: 3 }),
    ).toBeTruthy();
    expect(
      results().getByRole("link", { name: /東京23区 test-000/ }),
    ).toBeTruthy();
    expect(results().queryByText(/（A001）/)).toBeNull();
  } finally {
    data.cards[0].city = previous;
  }
});

it("keeps region focus for choosing a prefecture, then focuses its results even on reselection", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/");
  render(<CardsPage />);
  const index = within(
    screen.getByRole("navigation", { name: "地域の見出し" }),
  );
  const area = index.getByRole("button", { name: "関東" });
  area.focus();
  fireEvent.click(area);
  expect(document.activeElement).toBe(area);
  const tokyo = index.getByRole("button", { name: "東京都" });
  for (let activation = 0; activation < 2; activation++) {
    tokyo.focus();
    fireEvent.click(tokyo);
    expect(document.activeElement).toBe(
      results().getByRole("heading", { level: 2 }),
    );
    expect(document.activeElement?.textContent).toContain("東京都");
  }
});

it("switches from a directly opened prefecture heading to the national index", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/");
  render(<CardsPage />);
  const heading = screen.getByRole("heading", { level: 1, name: /^北海道/ });
  const picker = within(heading.parentElement!).getByRole("combobox", {
    name: "地域を切り替える",
  });
  fireEvent.change(picker, { target: { value: "" } });
  expect(where()).toBe("/cards");
  expect(screen.getByRole("region", { name: "地域から選ぶ" })).toBeTruthy();
});

it("marks the current document and shows compact prefecture information", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/");
  render(<CardsPage />);
  expect(
    screen.getByRole("link", { name: "一覧" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    screen.getByRole("link", { name: "地図" }).hasAttribute("aria-current"),
  ).toBe(false);
  // The page's head: its number, the prefecture's name, then the count.
  expect(document.querySelector(".techo-folio")?.textContent).toBe("No. 01");
  expect(prefHeading()).toBe("北海道");
  expect(pageHead()[0]).toBe("51枚");
  expect(screen.queryByText("カード一覧")).toBeNull();
  expect(pageHead()[1]).toBe("2026-11-06 現在");
  expect(
    screen.getByRole("navigation", { name: "一覧のページ送り" }).textContent,
  ).toBe("前へ1–50枚 / 51枚次へ");
});
it("links each row to the card's page as a plain link and leaves independent buttons operable", () => {
  window.history.replaceState({ owner: "preserved" }, "", "/cards?q=検索市");
  render(<CardsPage />);
  const article = results().getAllByRole("article")[0];
  const link = within(article).getByRole("link");
  expect(within(article).getByRole("heading").contains(link)).toBe(false);
  expect(link.getAttribute("href")).toBe("/card/test-000/");
  const button = document.createElement("button");
  button.textContent = "独立した操作";
  article.append(button);
  fireEvent.click(button);
  expect(window.location.search).toBe("?q=%E6%A4%9C%E7%B4%A2%E5%B8%82");
  expect(article.querySelectorAll("a")).toHaveLength(1);
  // The browser follows the link: nothing cancels the click, with or
  // without a modifier, and the list neither opens a detail nor moves.
  expect(fireEvent.click(link)).toBe(true);
  expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
  expect(window.location.pathname + window.location.search).toBe(
    "/cards?q=%E6%A4%9C%E7%B4%A2%E5%B8%82",
  );
  expect(document.querySelector(".card-detail-content")).toBeNull();
  expect(screen.queryByRole("button", { name: "詳細を閉じる" })).toBeNull();
  expect(results().getAllByRole("article")).toHaveLength(50);
});
it("shares the search empty state and links back to regions", () => {
  window.history.replaceState({}, "", "/cards?q=見つからない語");
  const { container } = render(<CardsPage />);
  expect(screen.queryByRole("region", { name: "地域から選ぶ" })).toBeNull();
  expect(container.querySelector(".search-empty-art")).toBeTruthy();
  expect(container.querySelector(".search-empty-state")).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "地域から探す" }).getAttribute("href"),
  ).toBe("/cards");
});

it.each(["/cards", "/pref/hokkaido/"])(
  "announces an empty search only once without zero counts: %s",
  (path) => {
    window.history.replaceState({}, "", `${path}?q=該当なし`);
    const { container } = render(<CardsPage />);
    expect(
      screen.getAllByRole("heading", {
        name: "「該当なし」に一致するカードはありません",
      }),
    ).toHaveLength(1);
    expect(
      container.querySelector(".catalog-results")!.textContent,
    ).not.toMatch(/0枚|ピンあり0|なし0|検索結果|基準日|2026-11-06/);
    expect(container.querySelector(".catalog-intro")!.textContent).not.toMatch(
      /0枚|ピンあり0|なし0/,
    );
    expect(
      screen.getByText("漢字の自治体名・施設名・県名・番号の一部で探せます"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "地域から探す" }).getAttribute("href"),
    ).toBe("/cards");
  },
);
// Whether the map has a pin is the map's to show: a line of the list names
// the facility, or says that none is registered.
it("says nothing of map pins in the list", () => {
  window.history.replaceState({ owner: "preserved" }, "", "/cards?q=検索市");
  render(<CardsPage />);
  expect(results().queryByText(/ピン/)).toBeNull();
  expect(results().getAllByText("配布場所の登録なし")).toHaveLength(49);
});

// The prefecture is chosen far down the contents; its page is read from the top.
it("opens a prefecture's page at its head, not where the contents were scrolled to", () => {
  render(<CardsPage />);
  const scrolled = vi.spyOn(document.documentElement, "scrollTop", "set");
  fireEvent.click(screen.getByRole("link", { name: /東京都.*枚/ }));
  expect(where()).toBe("/pref/tokyo/");
  expect(scrolled).toHaveBeenLastCalledWith(0);
});

it("shows regions only until a prefecture or submitted query is chosen", async () => {
  render(<CardsPage />);
  expect(screen.getByRole("region", { name: "地域から選ぶ" })).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
  expect(
    screen.queryByRole("navigation", { name: "一覧のページ送り" }),
  ).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "検索市" },
  });
  expect(screen.queryByRole("article")).toBeNull();
  fireEvent.submit(screen.getByRole("search"));
  expect(results().getAllByRole("article")).toHaveLength(50);
  await traverse("back", "/cards");
  expect(screen.queryByRole("article")).toBeNull();
});

it("opens the prefecture's cards from the region picker without duplicate navigation", () => {
  const { container } = render(<CardsPage />);
  expect(screen.queryByText("目次")).toBeNull();
  expect(
    screen.queryByRole("navigation", { name: "都道府県別の配布場所ページ" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /^北海道/ }));
  expect(where()).toBe("/pref/hokkaido/");
  expect(container.querySelector('a[href^="/pref/"]')).toBeNull();
  expect(
    results().getAllByRole("article")[0].querySelector('a[href^="/card/"]'),
  ).not.toBeNull();
});
it("filters to the received cards, pinned or not", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/me/records")
        return new Response('[{"cardId":"test-000","receivedOn":null}]');
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(
        '{"cardId":"test-000","receivedOn":null,"memo":null,"updatedAt":1}',
      );
    }),
  );
  render(
    <RecordsHost>
      <CardsPage />
    </RecordsHost>,
  );
  fireEvent.click(await screen.findByRole("radio", { name: "入手済み" }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByText("test-000")).toBeTruthy();
  expect(screen.getByText("配布場所の登録なし")).toBeTruthy();
});

// The head counts the prefecture's cards and the stamps among them; what a
// search leaves is the results' to say, or "1枚 うち入手 3枚" would be read.
it("counts the whole prefecture at the head of its page while a search narrows the results", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  history.replaceState(null, "", "/pref/hokkaido/?q=test-000");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify(
            ["test-000", "test-001", "test-002"].map((cardId) => ({
              cardId,
              receivedOn: null,
            })),
          ),
        ),
    ),
  );
  render(
    <RecordsHost>
      <CardsPage />
    </RecordsHost>,
  );
  await screen.findByRole("radio", { name: "入手済み" });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(document.querySelector(".techo-count")?.textContent).toBe(
    "51枚うち入手 3枚",
  );
  // Shown, not only read out: the head no longer says how many are listed.
  const results = screen.getByRole("heading", {
    level: 2,
    name: /北海道.*1.*枚/,
  });
  expect(results.closest(".catalog-sr-only")).toBeNull();
});

it("starts at page one when a receipt filter replaces a paginated catalog", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  history.replaceState(null, "", "/pref/hokkaido/?page=2");
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () => new Response('[{"cardId":"test-000","receivedOn":null}]'),
    ),
  );
  render(
    <RecordsHost>
      <CardsPage />
    </RecordsHost>,
  );
  fireEvent.click(await screen.findByRole("radio", { name: "入手済み" }));
  expect(where()).toBe("/pref/hokkaido/");
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("asks for the records only once the data has arrived, as before", async () => {
  vi.stubEnv("VITE_ACCOUNTS_ENABLED", "true");
  document.cookie = "signed_in=1; Path=/";
  const fetched = vi.fn(
    async () => new Response('[{"cardId":"test-000","receivedOn":null}]'),
  );
  vi.stubGlobal("fetch", fetched);
  loading.waiting = true;
  render(
    <RecordsHost>
      <CardsPage summary={builtSummary(data)} />
    </RecordsHost>,
  );
  expect(
    await screen.findByRole("link", { name: /北海道.*51.*枚/ }),
  ).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(fetched).not.toHaveBeenCalled();
  arrive();
  fireEvent.click(await screen.findByRole("radio", { name: "入手済み" }));
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(fetched).toHaveBeenCalledTimes(1);
});

// `?pref=` was the prefecture's list before it had a path of its own
// (#499): the entry is renamed, so a reload and a shared link name the page
// that search engines index.
it.each([
  ["/cards?pref=01", "/pref/hokkaido/"],
  ["/cards.html?pref=other&q=検索市&page=2", "/pref/other/?q=検索市&page=2"],
  ["/pref/tokyo/?pref=01", "/pref/tokyo/"],
])("renames the old prefecture URL %s in place", (old, renamed) => {
  window.history.replaceState({ owner: "preserved" }, "", old);
  const before = window.history.length;
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  expect(decodeURI(where())).toBe(renamed);
  expect(window.history.length).toBe(before);
  expect(window.history.state.owner).toBe("preserved");
  expect(screen.queryByRole("alert")).toBeNull();
});

// Only the prefecture moves into the path: what else the link carried is
// read as the list reads any URL, and kept for whoever put it there.
it("keeps the rest of an old prefecture URL, which the list then reads as usual", () => {
  window.history.replaceState(
    {},
    "",
    "/cards?pref=01&page=oops&utm_source=review#catalog-main",
  );
  render(<CardsPage />);
  expect(where() + window.location.hash).toBe(
    "/pref/hokkaido/?page=oops&utm_source=review#catalog-main",
  );
  // The page that is not one is still reported.
  expect(screen.getByRole("alert").textContent).toContain(
    "指定されたページは見つかりませんでした",
  );
  expect(screen.getByRole("combobox")).toHaveProperty("value", "01");
});

// A prefecture's list is a page of its own: the contents link to each, for
// a search engine reading the drawn page and for a new tab. A plain click
// still opens it in place.
it("lists each prefecture as a link to its list, which a plain click opens in place", () => {
  render(<CardsPage />);
  const links = [
    ...document.querySelectorAll<HTMLAnchorElement>(
      ".catalog-regions a[data-pref]",
    ),
  ];
  expect(links).toHaveLength(48);
  expect(
    Object.fromEntries(
      links
        .filter((link) => ["01", "13", "other"].includes(link.dataset.pref!))
        .map((link) => [link.dataset.pref, link.getAttribute("href")]),
    ),
  ).toEqual({
    "01": "/pref/hokkaido/",
    13: "/pref/tokyo/",
    other: "/pref/other/",
  });
  const tokyo = screen.getByRole("link", { name: /東京都.*1.*枚/ });
  const entries = window.history.length;
  // With a modifier the browser opens the link itself, in another tab.
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
    expect(fireEvent.click(tokyo, { [modifier]: true })).toBe(true);
    expect(where()).toBe("/cards");
  }
  expect(fireEvent.click(tokyo)).toBe(false);
  expect(where()).toBe("/pref/tokyo/");
  expect(window.history.length).toBe(entries + 1);
  expect(results().getAllByRole("article")).toHaveLength(1);
});

it("leaves an old URL of an unknown prefecture as it is, with the way back", () => {
  window.history.replaceState({}, "", "/cards?pref=99");
  render(<CardsPage />);
  expect(where()).toBe("/cards?pref=99");
  fireEvent.click(
    within(screen.getByRole("alert")).getByRole("button", {
      name: "条件をリセットして一覧へ戻る",
    }),
  );
  expect(where()).toBe("/cards");
});

// The head follows the prefecture shown (`app/catalog-screen.tsx` writes it).
it("tells which prefecture's list is shown, on arrival and at each change", async () => {
  window.history.replaceState({}, "", "/cards?pref=01");
  const shown = vi.fn();
  render(<CardsPage onPrefecture={shown} />);
  expect(shown.mock.calls).toEqual([["01"]]);
  fireEvent.click(
    within(screen.getByRole("navigation", { name: "地域の見出し" })).getByRole(
      "button",
      { name: "全国" },
    ),
  );
  expect(shown.mock.calls).toEqual([["01"], [null]]);
  await traverse("back", "/pref/hokkaido/");
  await waitFor(() => expect(shown.mock.calls).toHaveLength(3));
  expect(shown).toHaveBeenLastCalledWith("01");
});

it("does not name its prefecture while another screen is shown", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/");
  const shown = vi.fn();
  const page = (active: boolean) => (
    <ScreenActivity value={active}>
      <CardsPage onPrefecture={shown} />
    </ScreenActivity>
  );
  const { rerender } = render(page(false));
  expect(shown).not.toHaveBeenCalled();
  // On the way back the head is the list's again.
  rerender(page(true));
  expect(shown.mock.calls).toEqual([["01"]]);
});

it.each([
  ["再読み込み", "カード情報が更新されました。"],
  ["再試行", "カード情報を読み込めませんでした。"],
])(
  "keeps the contents under a failure (%s), each prefecture a link to its own page",
  (action, error) => {
    loading.waiting = true;
    loading.error = error;
    loading.action = action;
    loading.reload = vi.fn();
    render(<CardsPage summary={builtSummary(data)} />);
    const alert = within(screen.getByRole("alert"));
    expect(alert.getByText(error)).toBeTruthy();
    fireEvent.click(alert.getByRole("button", { name: action }));
    expect(loading.reload).toHaveBeenCalledOnce();
    // The page of the prefecture is served with the data of its generation.
    const tokyo = screen.getByRole("link", { name: /東京都.*1.*枚/ });
    expect(tokyo.getAttribute("href")).toBe("/pref/tokyo/");
    expect(fireEvent.click(tokyo)).toBe(true);
    expect(where()).toBe("/cards");
    expect(loadingStatus()).toBeNull();
  },
);

it("without the summary, says only that the data could not be read", () => {
  loading.waiting = true;
  loading.error = "カード情報を読み込めませんでした。";
  render(<CardsPage />);
  expect(screen.getByRole("alert").textContent).toContain(loading.error);
  expect(screen.queryByRole("region", { name: "地域から選ぶ" })).toBeNull();
  expect(loadingStatus()).toBeNull();
});

/** The heading the results of a prefecture or search are read from. */
const resultsHeading = () => results().getByRole("heading", { level: 2 });

it("focuses the prefecture's results when its link of the contents goes away", () => {
  render(<CardsPage />);
  const tokyo = screen.getByRole("link", { name: /東京都.*1.*枚/ });
  tokyo.focus();
  fireEvent.click(tokyo);
  expect(tokyo.isConnected).toBe(false);
  expect(document.activeElement).toBe(resultsHeading());
  expect(document.activeElement?.textContent).toContain("東京都");
});

it("before the data, focuses the prefecture's heading, then its results as they come", () => {
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  const tokyo = screen.getByRole("link", { name: /東京都.*1.*枚/ });
  tokyo.focus();
  fireEvent.click(tokyo);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: /^東京都/ }),
  );
  arrive();
  expect(document.activeElement).toBe(resultsHeading());
});

it("leaves the focus where the visitor has moved it while the data was on its way", () => {
  loading.waiting = true;
  render(<CardsPage summary={builtSummary(data)} />);
  const tokyo = screen.getByRole("link", { name: /東京都.*1.*枚/ });
  tokyo.focus();
  fireEvent.click(tokyo);
  const search = screen.getByRole("searchbox");
  search.focus();
  arrive();
  expect(document.activeElement).toBe(search);
});

it("focuses the page's heading when the index goes back to the whole country", () => {
  window.history.replaceState({}, "", "/pref/hokkaido/");
  render(<CardsPage />);
  const national = within(
    screen.getByRole("navigation", { name: "地域の見出し" }),
  ).getByRole("button", { name: "全国" });
  national.focus();
  fireEvent.click(national);
  expect(where()).toBe("/cards");
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "マンホールカード一覧" }),
  );
});
