import { Suspense, lazy } from "react";
import { MapBoundary } from "./map-boundary";
import type { CardMapProps } from "./card-map";

const CardMap = lazy(() => import("./card-map"));
export function MapStage(props: CardMapProps) {
  return (
    <MapBoundary onError={props.onError}>
      <Suspense fallback={null}>
        <CardMap {...props} />
      </Suspense>
    </MapBoundary>
  );
}
