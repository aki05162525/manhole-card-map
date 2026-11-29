import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useScreenActive } from "../../shared/browser/screen-activity";
import { transitionMap, type MapPhase } from "./mapcn-lifecycle";
import type { CardMapProps } from "./card-map";
import type { Adapter } from "./types";
export class MapBoundary extends Component<
  { children: ReactNode; onError(message: string): void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(String(error));
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

type Callbacks = Pick<CardMapProps, "onError" | "onWarning" | "onReady">;

const LOAD_TIMEOUT = 20000;
function watchVisibility(change: () => void) {
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
}
const tabShown = () => document.visibilityState !== "hidden";

/**
 * The map's lifecycle as its owner hears it: ready once, a failure before
 * that or a fatal one as an error, a later one as a warning, and an error
 * when it has not loaded in time. `failed` takes the map away.
 *
 * The time counts only while the map can be seen: a background tab draws no
 * frames, and a map behind another screen is not handed over (map-runtime),
 * so neither can load it.
 */
export function useMapFailure(props: Callbacks) {
  const [failed, setFailed] = useState(false);
  // The map's listeners outlive a render: they call the props of the latest
  // one committed.
  const callbacks = useRef(props);
  useLayoutEffect(() => {
    callbacks.current = props;
  });
  const phase = useRef<MapPhase>("loading");
  const report = useCallback(
    (message: string, fatal: boolean, to: Callbacks) => {
      const next = transitionMap(phase.current, fatal ? "fatal" : "error");
      phase.current = next.state;
      if (next.notification === "error") {
        setFailed(true);
        to.onError(message);
      } else if (next.notification === "warning") {
        to.onWarning?.(message);
      }
    },
    [],
  );
  const tab = useSyncExternalStore(watchVisibility, tabShown, () => true);
  const screen = useScreenActive();
  const inView = tab && screen;
  const remaining = useRef(LOAD_TIMEOUT);
  useEffect(() => {
    if (!inView || phase.current !== "loading") return;
    const started = Date.now();
    const timeout = setTimeout(() => {
      if (phase.current !== "loading") return;
      phase.current = "failed";
      setFailed(true);
      callbacks.current.onError("地図の読み込みがタイムアウトしました。");
    }, remaining.current);
    return () => {
      clearTimeout(timeout);
      remaining.current -= Date.now() - started;
    };
  }, [inView]);
  const onError = useCallback(
    (message: string) => report(message, false, callbacks.current),
    [report],
  );
  // A render that throws is caught before the layout effect above runs: the
  // boundary tells the props of that render, not the ref.
  const onFatal = (message: string) => report(message, true, props);
  const onReady = useCallback((adapter: Adapter) => {
    const next = transitionMap(phase.current, "ready");
    phase.current = next.state;
    if (next.notification === "ready") callbacks.current.onReady(adapter);
  }, []);
  return { failed, onError, onFatal, onReady };
}
