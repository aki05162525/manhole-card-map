import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  dataRevision,
  fixtureBuild,
  loadedDetails,
  loadedPins,
  loadedSearch,
  requestDetail,
  requestSearch,
  searchFailed,
  sharedPins,
  subscribeData,
} from "./card-data";
import { recovery } from "./recovery";
import {
  diagnosticsEnabled,
  metrics,
} from "../../shared/browser/explorer-metrics";
import { detailShard, type PinsFile } from "../../domain/public-views";

const useDataRevision = () =>
  useSyncExternalStore(subscribeData, dataRevision, dataRevision);

export function useCardData() {
  // Another screen of the document may have loaded them already, or may
  // load them (the catalog reads the whole data).
  useDataRevision();
  const [pins, setPins] = useState<PinsFile | null>(() => loadedPins() ?? null);
  const kept = loadedPins();
  if (kept && kept !== pins) setPins(kept);
  const [error, setError] = useState("");
  useEffect(() => {
    if (loadedPins()) return;
    const measuring = diagnosticsEnabled();
    let cancelled = false;
    sharedPins().then(
      (value) => {
        if (cancelled) return;
        setPins(value);
        if (measuring) {
          performance.mark("pins-ready");
          performance.measure("pins-load", "data-requested", "pins-ready");
        }
      },
      (error: unknown) => {
        if (cancelled) return;
        if (measuring) metrics.errors.push(String(error));
        setError(
          "カード情報を読み込めませんでした。通信を確認して再読み込みしてください。",
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Pins that came another way (the catalog's whole data) mend the failure.
  return { pins, error: pins ? "" : error, fixture: fixtureBuild };
}

/**
 * The details of the cards chosen: their prefectures' files, asked for as
 * the cards are chosen and without waiting for the pins. `data` is null
 * until all of them have arrived, and holds those prefectures' cards only.
 */
export function useDetailData(
  pins: PinsFile | null,
  cardIds: readonly string[],
) {
  useDataRevision();
  const chosen = cardIds.join();
  const wanted = useMemo(
    () => [...new Set(chosen ? chosen.split(",").map(detailShard) : [])].sort(),
    [chosen],
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // Again for each choice and each retry: a failed file is asked again.
    for (const shard of wanted)
      if (!pins || pins.shards.includes(shard)) requestDetail(shard);
  }, [wanted, pins, attempt]);
  const details = loadedDetails(pins, wanted);
  const failure = typeof details === "string" ? details : undefined;
  return {
    data: typeof details === "string" ? null : details,
    ...recovery(failure, () => setAttempt((value) => value + 1)),
  };
}

/** The national search index, read once the search has been opened. */
export function useSearchIndex(wanted: boolean) {
  useDataRevision();
  useEffect(() => {
    if (wanted) requestSearch();
  }, [wanted]);
  return {
    index: loadedSearch() ?? null,
    ...recovery(searchFailed(), requestSearch),
  };
}

/** Reads a prefecture's details ahead of a choice, when the map goes there. */
export function useDetailWarmup(
  pins: PinsFile | null,
  shard: string | undefined,
) {
  useEffect(() => {
    if (shard && pins?.shards.includes(shard)) requestDetail(shard, true);
  }, [pins, shard]);
}
