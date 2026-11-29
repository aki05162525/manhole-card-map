import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../shared/browser/reload-page", () => ({ reloadPage: vi.fn() }));

// Each test is a new document: the store keeps the document's loads.
async function fresh() {
  vi.resetModules();
  const [hook, page] = await Promise.all([
    import("./use-catalog-data"),
    import("../../shared/browser/reload-page"),
  ]);
  return { useCatalogData: hook.useCatalogData, reloadPage: page.reloadPage };
}
const full = {
  schema: 1,
  updated: "same",
  pins: [],
  cards: [],
  places: [],
  relations: [],
};
/** Answers each request with the next status; 200 is the whole data. */
function serve(...statuses: number[]) {
  const fetched = vi.fn(async (_url: string, _init?: RequestInit) => {
    const status = statuses.shift() ?? 200;
    return status === 200
      ? new Response(JSON.stringify(full))
      : new Response("", { status });
  });
  vi.stubGlobal("fetch", fetched);
  return fetched;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([404, 410])(
  "opens the page again at its URL when the data of its generation is gone (%i)",
  async (status) => {
    // Asked again past the HTTP cache, the file is still not there.
    const fetched = serve(status, status);
    const { useCatalogData, reloadPage } = await fresh();
    const { result } = renderHook(() => useCatalogData());
    await waitFor(() => expect(result.current.error).toContain("更新"));
    expect(result.current.action).toBe("再読み込み");
    const asked = fetched.mock.calls.length;
    act(() => result.current.reload());
    expect(reloadPage).toHaveBeenCalledOnce();
    // The URL of the old generation is not asked again.
    expect(fetched.mock.calls.length).toBe(asked);
  },
);

it("asks the same file again after a failed request, and shows the retry's own answer", async () => {
  const fetched = serve(503, 503);
  const { useCatalogData, reloadPage } = await fresh();
  const { result } = renderHook(() => useCatalogData());
  await waitFor(() => expect(result.current.error).not.toBe(""));
  expect(result.current.action).toBe("再試行");

  act(() => result.current.reload());
  // Still unanswered: the banner of the attempt before is gone meanwhile.
  expect(result.current.error).toBe("");
  expect(result.current.data).toBeNull();
  await waitFor(() => expect(result.current.data).toEqual(full));
  expect(result.current.error).toBe("");
  expect(reloadPage).not.toHaveBeenCalled();
  expect(new Set(fetched.mock.calls.map(([url]) => url))).toEqual(
    new Set(["/data/full.json"]),
  );
});
