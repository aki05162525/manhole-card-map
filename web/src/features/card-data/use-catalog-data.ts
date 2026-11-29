import { useEffect, useState } from "react";
import {
  failureOf,
  fixtureBuild,
  loadedCardData,
  sharedCardData,
  type Failure,
} from "./card-data";
import { recovery } from "./recovery";
import type { Data } from "../../domain/types";

/** Independent of map initialization and map performance measurements. */
export function useCatalogData() {
  // The map in the same document may have loaded the data already.
  const [data, setData] = useState<Data | null>(() => loadedCardData() ?? null);
  const [failure, setFailure] = useState<Failure>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // Nothing to cancel: an answer after the screen has gone sets nothing,
    // and an attempt still unanswered is the same shared load as the next.
    void sharedCardData().then(setData, (error: unknown) =>
      setFailure(failureOf(error)),
    );
  }, [attempt]);
  const { error, action, retry } = recovery(failure, () => {
    // The retry itself takes the old failure away, before its own answer.
    setFailure(undefined);
    setAttempt((value) => value + 1);
  });
  return { data, error, action, fixture: fixtureBuild, reload: retry };
}
