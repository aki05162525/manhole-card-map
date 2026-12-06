import {
  RecordsBoundary,
  RecordFilter,
} from "../../features/records/records-entry";
import {
  inactive,
  RecordsContext,
  useRecords,
  type Records,
} from "../../features/records/records-context";
import type { FriendRecords } from "../../features/friends/friend-map";
import { receiptPins } from "../../domain/records";
import {
  lazy,
  Suspense,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { routeHistory } from "../../shared/browser/app-history";
import {
  ScreenActivity,
  useScreenActive,
} from "../../shared/browser/screen-activity";
import { LocateFixed } from "lucide-react";
import { areas, prefectures } from "../../prefectures";
import { visiblePins } from "../../domain/card-selection";
import type { Pin } from "../../domain/types";
import { MapStage } from "../../features/map/map-stage";
import { useMapController } from "../../features/map/use-map-controller";
import {
  useCardData,
  useDetailWarmup,
  useSearchIndex,
} from "../../features/card-data/use-card-data";
import { MapSearch } from "./map-search";
import { useMapNavigation } from "./use-map-navigation";
import { useDetailSelection, useKeptPins } from "./use-detail-selection";
import { useDetailSheet } from "./use-detail-sheet";
import { useExplorerLayout } from "./use-explorer-layout";
import { useSelectionMetrics } from "./use-selection-metrics";
import { MapDetailSheet } from "./map-detail-sheet";
import { MapNotices } from "./map-notices";
import { mapSurround } from "./map-surround";

const FriendMap = /* @__PURE__ */ lazy(
  () => import("../../features/friends/friend-map"),
);

const NO_RECEIPTS = new Map<string, never>();
const EMPTY_PINS: Pin[] = [];
const entries = routeHistory("map");
const readFriend = () =>
  import.meta.env.VITE_ACCOUNTS_ENABLED === "true"
    ? new URLSearchParams(location.search).get("friend")
    : null;
/** The friend whose map the current entry shows, or null for one's own. */
function useFriend() {
  const [friend, setFriend] = useState(readFriend);
  useEffect(() => {
    const arrive = () => {
      if (entries.owns()) setFriend(readFriend());
    };
    const stop = entries.subscribe(arrive);
    // An arrival between the render and this effect.
    arrive();
    return stop;
  }, []);
  return friend;
}

/**
 * A friend's map is this same map with that friend's records in place of
 * one's own: only the context value changes, so switching between friends
 * or back to one's own keeps the map. The friend's records are fetched while
 * the map is shown, again on each visit, and dropped when it is hidden.
 */
function FriendLayer({
  friend,
  ready,
  aliases,
  children,
}: {
  friend: string | null;
  ready: boolean;
  aliases: Record<string, string> | undefined;
  children: ReactNode;
}) {
  // As the provider handed it on: each part below checks the owner of the
  // value it is handed as it draws (`useRecords`), the friend's included.
  const own = use(RecordsContext);
  const active = useScreenActive();
  const [shown, setShown] = useState<FriendRecords | null>(null);
  // Until the friend's answer; nothing of another friend's.
  const [loadingFriend] = useState<Records>(() => ({
    ...inactive,
    phase: "loading",
    friendName: "",
    filter: "received",
  }));
  const value =
    friend === null
      ? own
      : shown?.friendId === friend
        ? shown.value
        : loadingFriend;
  return (
    <>
      {friend !== null && active && (
        <Suspense fallback={null}>
          <FriendMap
            key={friend}
            friendId={friend}
            ready={ready}
            aliases={aliases}
            onChange={setShown}
          />
        </Suspense>
      )}
      <RecordsContext value={value}>{children}</RecordsContext>
    </>
  );
}

export default function MapPage() {
  const dataResult = useCardData();
  const controller = useMapController();
  const friend = useFriend();
  const ready = !!dataResult.pins && controller.mapState !== "loading";
  const content = (
    <MapContent dataResult={dataResult} controller={controller} />
  );
  // One's own records wait for one's own map.
  return import.meta.env.VITE_ACCOUNTS_ENABLED === "true" ? (
    <RecordsBoundary
      ready={ready && friend === null}
      aliases={dataResult.pins?.cardAliases}
    >
      <FriendLayer
        friend={friend}
        ready={ready}
        aliases={dataResult.pins?.cardAliases}
      >
        {content}
      </FriendLayer>
    </RecordsBoundary>
  ) : (
    content
  );
}
function MapContent({
  dataResult,
  controller,
}: {
  dataResult: ReturnType<typeof useCardData>;
  controller: ReturnType<typeof useMapController>;
}) {
  const { pins: loadedPins, error: dataError, fixture } = dataResult;
  const records = /* @__PURE__ */ useRecords();
  const {
    adapterRef,
    mapState,
    message,
    locationDenied,
    dismissMessage,
    mapError,
    mapWarning,
    mapReady,
    locate,
    locating,
  } = controller;
  const { focus, changeFocus } = useMapNavigation();
  const countPinsSource = useKeptPins(
    useMemo(() => visiblePins(loadedPins, false), [loadedPins]),
  );
  const explorerRef = useRef<HTMLElement>(null);
  const detail = useDetailSelection(loadedPins, adapterRef);
  const loading = mapState === "loading" && !dataError;
  const active = useScreenActive();
  const sheet = useDetailSheet(explorerRef, detail, !loading);
  const {
    data,
    selection,
    searching,
    pins,
    selectedPins,
    search,
    openSearch,
    closeSearch,
    updateSearch,
    selectCard,
    issues,
    closeCard,
  } = detail;
  const friendView =
    import.meta.env.VITE_ACCOUNTS_ENABLED === "true" &&
    records.friendName !== undefined;
  const received =
    import.meta.env.VITE_ACCOUNTS_ENABLED === "true" ? records.records : null;
  const receiptFilter =
    import.meta.env.VITE_ACCOUNTS_ENABLED === "true" ? records.filter : "all";
  const visibleReceipts = friendView ? (received ?? NO_RECEIPTS) : received;
  const filteredPins = /* @__PURE__ */ useMemo(
    () => receiptPins(pins, visibleReceipts, receiptFilter),
    [pins, visibleReceipts, receiptFilter],
  );
  const filteredSelected = /* @__PURE__ */ useMemo(
    () => receiptPins(selectedPins, visibleReceipts, receiptFilter),
    [selectedPins, visibleReceipts, receiptFilter],
  );
  const filteredCounts = /* @__PURE__ */ useMemo(
    () => receiptPins(countPinsSource, visibleReceipts, receiptFilter),
    [countPinsSource, visibleReceipts, receiptFilter],
  );
  const { dismissFromMap, selectFromMap, show, noteMapClick } = sheet;
  // Looking at the map reads the pins alone. The search reads the national
  // index once it is opened, and stays read for the way back to it.
  const searchIndex = useSearchIndex(!friendView && search.phase !== "map");
  // On a prefecture, its cards' details are read ahead of the first tap.
  const focusedPref = prefectures.find(
    (pref) => pref.name === focus.pref,
  )?.code;
  useDetailWarmup(loadedPins, focusedPref);
  // The detail's heading and its timing wait for the details.
  useSelectionMetrics(sheet.detailRef, !loading && data ? selection : null);
  useExplorerLayout(
    explorerRef,
    sheet.detailRef,
    selection,
    searching,
    sheet.sheetState,
    sheet.layoutFull,
    sheet.mobile,
    data,
    friendView,
  );

  return (
    <>
      {loading && (
        <p className="map-loading" role="status">
          地図を読み込んでいます…
        </p>
      )}
      <main
        inert={loading}
        aria-hidden={loading || undefined}
        ref={explorerRef}
        className={`explorer ${selection && !searching ? "has-detail" : ""}`}
      >
        {friendView ? (
          <RecordFilter showFriend />
        ) : (
          <>
            <h1 className="map-search-sr-only">マンホールカード地図</h1>
            <ScreenActivity value={active && !loading}>
              <MapSearch
                index={searchIndex.index}
                session={search}
                onOpen={openSearch}
                onClose={closeSearch}
                onClosed={() => {
                  // The detail is inert until the modal's exit has finished.
                  if (search.phase === "detail") {
                    sheet.detailRef.current
                      ?.querySelector<HTMLElement>("h2")
                      ?.focus({ preventScroll: true });
                  }
                }}
                onUpdate={updateSearch}
                dataError={searchIndex.error}
                onRetry={searchIndex.retry}
                retryLabel={searchIndex.action}
                onSelect={(card) => {
                  selectCard(card.id);
                  show([card.id], card.id);
                }}
                pref={focusedPref}
              />
            </ScreenActivity>
          </>
        )}
        <div
          id="map"
          className="map-stage"
          aria-label="カードの地図"
          onClickCapture={(event) => noteMapClick(event.timeStamp)}
        >
          {/* Created at once; the pins are drawn when they arrive. */}
          {!dataError && (
            <MapStage
              pinsLoaded={!!loadedPins}
              focus={focus}
              onFocus={changeFocus}
              countPinsSource={
                import.meta.env.VITE_ACCOUNTS_ENABLED === "true"
                  ? filteredCounts
                  : countPinsSource
              }
              pins={
                import.meta.env.VITE_ACCOUNTS_ENABLED === "true"
                  ? filteredPins
                  : pins
              }
              selectedPins={
                searching
                  ? EMPTY_PINS
                  : import.meta.env.VITE_ACCOUNTS_ENABLED === "true"
                    ? filteredSelected
                    : selectedPins
              }
              onSelect={selectFromMap}
              onDismiss={dismissFromMap}
              onReady={mapReady}
              onError={mapError}
              onWarning={mapWarning}
              surround={mapSurround}
            />
          )}
        </div>
        {/* One row beside the search bar on a wide screen; on a phone each
          part is placed on its own (map-status.css, map-overlays.css). */}
        <div className="map-top">
          <MapNotices
            recordsControl={
              import.meta.env.VITE_ACCOUNTS_ENABLED === "true" &&
              !friendView &&
              records.phase !== "signed-out" ? (
                <RecordFilter />
              ) : null
            }
            mapFailed={!dataError && mapState === "failed"}
            friendView={friendView}
            fixture={fixture}
            issues={issues}
            closeCard={closeCard}
            dataError={dataError}
            message={message}
            locationDenied={locationDenied}
            dismissMessage={dismissMessage}
            asOf={loadedPins?.evaluatedAt || loadedPins?.updated}
          />
          {focus.area && (
            <nav className="map-actions" aria-label="地図の移動">
              <span className="breadcrumbs">
                <button
                  type="button"
                  onClick={() => changeFocus({ area: null, pref: null })}
                >
                  全国
                </button>
                {(areas.find((a) => a.id === focus.area)?.prefs.length ?? 0) >
                  1 && (
                  <>
                    {" > "}
                    <button
                      type="button"
                      onClick={() =>
                        changeFocus({ area: focus.area, pref: null })
                      }
                    >
                      {areas.find((a) => a.id === focus.area)?.name}
                    </button>
                  </>
                )}
                {focus.pref && (
                  <>
                    {" > "}
                    <span>{focus.pref}</span>
                  </>
                )}
              </span>
            </nav>
          )}
        </div>
        <button
          id="locate"
          type="button"
          aria-label="現在地"
          aria-busy={locating}
          disabled={mapState !== "ready" || locating}
          onClick={locate}
        >
          <LocateFixed aria-hidden="true" size={20} />
        </button>
        {(!friendView || selection?.ids.every((id) => received?.has(id))) && (
          <MapDetailSheet data={data} detail={detail} sheet={sheet} />
        )}
      </main>
    </>
  );
}
