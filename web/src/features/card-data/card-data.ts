import { diagnosticsEnabled } from "../../shared/browser/explorer-metrics";
import { assertPublicData } from "../../domain/public-data";
import {
  detailData,
  partialPins,
  withoutPins,
  pinsView,
  searchView,
  type MapPins,
  type DetailFile,
  type PinsFile,
  type PlacesFile,
  type SearchFile,
} from "../../domain/public-views";
import type { Data } from "../../domain/types";
import { prefectures } from "../../prefectures";

// The files of one data generation (`domain/public-views.ts`). The catalog
// reads `full`. The map reads a prefecture's facilities (`places-NN`) when
// it is chosen, `pins` with the map engine, `search` when the search opens
// and a prefecture's `detail-NN` when one of its cards is chosen, so that
// looking at the map reads no card's details. Where the catalog of the same
// document has read everything, the map takes its part from that.
type Files = {
  full: Data;
  pins: PinsFile;
  search: SearchFile;
  detail: DetailFile;
  places: PlacesFile;
};

// A real build names its data generation (`vite.config.ts`) and reads the
// copy under that name, which is kept without revalidation and never holds
// another generation. Fixture and dev data keep the plain, revalidated URL.
function dataUrl(name: string) {
  const version: unknown = import.meta.env.VITE_DATA_VERSION;
  return typeof version === "string" && version
    ? `/data-v/${version}/${name}.json`
    : `/data/${name}.json`;
}
// Synthetic builds (`vite build --mode fixture`) warn on every data page.
export const fixtureBuild = import.meta.env.MODE === "fixture";

/**
 * How a file could not be read. `"gone"`: the server has no such file, as
 * when a deployment has replaced this document's generation; the same URL
 * will not answer, and the page has to be opened again. `"failed"`:
 * anything else, which asking again may mend.
 */
export type Failure = "failed" | "gone";
class Gone extends Error {}
/** How a load given up with `error` failed. */
export const failureOf = (error: unknown): Failure =>
  error instanceof Gone ? "gone" : "failed";

// A real build's files cannot be of two generations: the URL names the
// generation. Under the plain URLs of fixture and dev, where the data can be
// made again while a document is open, the dates say which data a file was
// cut from: the first file received gives them, and a file with other dates
// is refused. Data made again with the same dates is not told apart.
let generation: string | undefined;
async function json<K extends keyof Files>(
  kind: K,
  name: string,
  retry: boolean,
  ahead: RequestPriority | false,
  signal: AbortSignal,
): Promise<Files[K]> {
  const url = dataUrl(name);
  // Read ahead of a choice, a file yields the line to what is shown now
  // (the map's tiles); browsers without fetch priority ignore the option.
  const init: RequestInit = {
    ...(retry ? { cache: "reload" } : {}),
    ...(ahead ? { priority: ahead } : {}),
    signal,
  };
  let response = await fetch(url, init);
  // Any failure is asked once more past the HTTP cache: a kept failure, such
  // as a 404 from another deployment, would otherwise stay.
  if (!response.ok && !retry)
    response = await fetch(url, { cache: "reload", signal });
  if (response.status === 404 || response.status === 410)
    throw new Gone(`${url}: ${response.status}`);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const value: unknown = await response.json();
  assertPublicData(kind, value);
  const dates = `${value.updated} ${value.evaluatedAt ?? ""}`;
  generation ??= dates;
  if (dates !== generation) throw new Error("データの版が一致しない");
  return value;
}

// The map retries by reloading the document. A fresh module has forgotten
// the failed generation, but the immutable HTTP response can still be cached.
const navigation = performance.getEntriesByType?.("navigation")[0];
const reloaded =
  !!navigation && "type" in navigation && navigation.type === "reload";

const listeners = new Set<() => void>();
let revision = 0;
/** For `useSyncExternalStore`: each arrival and each failure is a revision. */
export function subscribeData(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const dataRevision = () => revision;
function changed() {
  revision++;
  for (const listener of listeners) listener();
}

let requested = false;
/**
 * The files of one kind, by name: one load of each, shared by the screens of
 * a document. A failed load is kept as failed until the next call, which
 * asks again, past the HTTP cache from then on. One still on its way at a
 * low priority is asked again at a high one, when it becomes the one that
 * is waited for, and the low request is dropped.
 */
function files<K extends keyof Files>(kind: K) {
  type Entry = {
    promise: Promise<Files[K]>;
    ahead: RequestPriority | false;
    stop: AbortController;
    value?: Files[K];
    failed?: Failure;
  };
  const entries = new Map<string, Entry>();
  const failures = new Set<string>();
  function load(
    name: string = kind,
    ahead: RequestPriority | false = false,
  ): Promise<Files[K]> {
    const kept = entries.get(name);
    const sooner =
      !!kept && !kept.value && kept.ahead === "low" && ahead === "high";
    if (kept && !kept.failed && !sooner) return kept.promise;
    if (sooner) kept.stop.abort();
    if (!requested && diagnosticsEnabled()) performance.mark("data-requested");
    requested = true;
    const stop = new AbortController();
    const entry: Entry = {
      promise: json(
        kind,
        name,
        reloaded || failures.has(name),
        ahead,
        stop.signal,
      ),
      ahead,
      stop,
    };
    entries.set(name, entry);
    entry.promise.then(
      (value) => {
        entry.value = value;
        changed();
      },
      (error: unknown) => {
        // Dropped for the same file asked again: that one tells.
        if (entries.get(name) !== entry) return;
        entry.failed = failureOf(error);
        failures.add(name);
        changed();
      },
    );
    // Asked again after a failure: the failure is no longer what is shown.
    if (kept) changed();
    return entry.promise;
  }
  return {
    load,
    ask: (name: string = kind, ahead: RequestPriority | false = false) =>
      void load(name, ahead).catch(() => {}),
    received: (name: string = kind) => entries.get(name)?.value,
    failed: (name: string = kind) => entries.get(name)?.failed,
    /** Asked for, and neither arrived nor failed yet. */
    pending: (name: string = kind) => {
      const entry = entries.get(name);
      return !!entry && !entry.value && !entry.failed;
    },
    /** A value that was not fetched: taken from the whole data. */
    keep(value: Files[K]) {
      entries.set(kind, {
        promise: Promise.resolve(value),
        ahead: false,
        stop: new AbortController(),
        value,
      });
      return value;
    },
  };
}
const full = files("full");
const pins = files("pins");
const search = files("search");
const details = files("detail");
const places = files("places");

/** The catalog's: everything. */
export const sharedCardData = () => full.load();
export const loadedCardData = () => full.received();

/** The map's pins. */
export function loadedPins(): PinsFile | undefined {
  const whole = full.received();
  return pins.received() ?? (whole && pins.keep(pinsView(whole)));
}
export function sharedPins(): Promise<PinsFile> {
  const kept = loadedPins();
  return kept ? Promise.resolve(kept) : pins.load();
}

/** The national search index: read when the search is opened. */
export function loadedSearch(): SearchFile | undefined {
  const whole = full.received();
  return search.received() ?? (whole && search.keep(searchView(whole)));
}
export function requestSearch() {
  if (!loadedSearch()) search.ask();
}
export const searchFailed = () => search.failed();
const pinsFailed = () => !!pins.failed() && !loadedPins();

/**
 * Starts reading one prefecture's details (`detailShard`); `ahead` of a
 * choice when the map has only gone there.
 */
export function requestDetail(shard: string, ahead = false) {
  if (!full.received()) details.ask(`detail-${shard}`, ahead && "low");
}

/**
 * A prefecture's facilities, by its code: what its drawing shows before the
 * map engine. `ahead` of a choice (the prefectures of a region chosen), a
 * file yields the line to the one chosen, which is asked for again at a
 * high priority if it was already on its way at a low one.
 */
export function requestPlaces(code: string, ahead = false) {
  places.ask(`places-${code}`, ahead ? "low" : "high");
}
export const loadedPlaces = (code: string) => places.received(`places-${code}`);
export const placesFailed = (code: string) => places.failed(`places-${code}`);
export const placesPending = (code: string) => places.pending(`places-${code}`);

let partial: { files: PlacesFile[]; shards: string[]; value: MapPins } | null =
  null;
/**
 * The pins of the prefectures read so far (`partialPins`), the same object
 * while they are the same; null before any.
 */
export function placesPinsRead(shards: string[]): MapPins | null {
  const files = prefectures.flatMap((pref) => loadedPlaces(pref.code) ?? []);
  if (!files.length) return null;
  if (
    partial?.shards !== shards ||
    partial.files.length !== files.length ||
    partial.files.some((file, index) => file !== files[index])
  )
    partial = { files, shards, value: partialPins(files, shards) };
  return partial.value;
}

const merged = new Map<
  string,
  { pins: PinsFile | null; parts: DetailFile[]; data: Data }
>();
/**
 * The details of these shards as one `Data`, the same object while they are
 * the same; `null` until every one has arrived, and how it failed when one
 * could not be read. A shard the pins do not list has no cards. The whole
 * data stands for any of them. When the pins themselves could not be read,
 * the details are shown without them: the search still leads to a card.
 */
export function loadedDetails(
  source: PinsFile | undefined | null,
  shards: readonly string[],
): Data | Failure | null {
  const base = source ?? null;
  if ((!base && !pinsFailed()) || !shards.length) return null;
  const whole = full.received();
  if (whole) return whole;
  const listed = base
    ? shards.filter((shard) => base.shards.includes(shard))
    : [...shards];
  const failures = listed.map((shard) => details.failed(`detail-${shard}`));
  if (failures.includes("gone")) return "gone";
  if (failures.includes("failed")) return "failed";
  const parts: DetailFile[] = [];
  for (const shard of listed) {
    const part = details.received(`detail-${shard}`);
    if (!part) return null;
    parts.push(part);
  }
  const key = listed.join();
  const kept = merged.get(key);
  if (
    kept?.pins === base &&
    kept.parts.every((part, index) => part === parts[index])
  )
    return kept.data;
  const first = parts[0];
  const pinned = base ?? (first && withoutPins(first));
  if (!pinned) return null;
  const data = detailData(pinned, parts);
  merged.set(key, { pins: base, parts, data });
  return data;
}
