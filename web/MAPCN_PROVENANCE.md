# mapcn source provenance

Installed on 2026-11-05 with the official shadcn registry command (`bunx shadcn@latest add @mapcn/map --yes`). The generated component is committed at `src/components/ui/map.tsx`; installs/builds do not download a fresh component. Runtime versions are pinned in `package.json` and `bun.lock`.

- Registry: https://www.mapcn.dev/r/map.json
- Registry response SHA256: `a3ec4afa7b6f4e7f0922baeafa48828f03b6bf82ebee6ab915805acf85bc4dd1`
- Registry component content before local formatting/change SHA256: `ba55810f9ada1e3b0aa0a1384074540fe89ace78535113f3f8dcc5a23bd4ed87`
- License: MIT, Copyright (c) 2025 Anmoldeep Singh; full text in `MAPCN_LICENSE.txt`, also copied into build artifacts. This also covers the official skill restored by APM under `.agents/skills/mapcn` at repository root (generated, not committed).

Local changes to the component: Oxfmt formatting and `setWorkerUrl` with the installed MapLibre worker imported as `maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url` instead of the default unpkg URL. Self-hosting follows https://www.mapcn.dev/docs/installation. Vite emits the worker as a content-hashed asset under `assets/`.

`unicorn/no-useless-fallback-in-spread`, `typescript/no-floating-promises`, `typescript/no-unnecessary-type-assertion`, `react/set-state-in-effect`, `react/refs` (the upstream `Map` writes its callback and option refs while rendering) and `react/jsx-no-constructed-context-values` (the upstream `MapMarker` builds its context value inline; the app does not render `MapMarker`) are disabled only for this generated component, preserving the upstream expressions. `typescript/no-unsafe-type-assertion` (the upstream casts MapLibre's sources, features and paint names) is disabled for it and for `src/lib/utils.ts`, the `cn` helper the shadcn setup generated. All other configured lint rules still run. Application behavior lives in `src/features/map/` (map rendering) and `src/pages/map/` (the map page).

The APM lockfile pins the **skill**, not this registry response. Update either explicitly, inspect the source diff and rerun tests. No shadcn CLI execution is required in CI.

Local changes (phase 3): optional `transformStyle` is passed to MapLibre's initial
`setStyle` and subsequent style replacements so the application can transform
the received JSON before rendering. Optional `hideDefaultLoader` allows the
application to supply its delayed, reduced-motion-aware loading state.

Local changes (phase 3 review): optional `onError` receives initial MapLibre
errors through a listener registered immediately after construction and before
`setStyle`. The initial listener is released on load; subsequent tile warnings
remain owned by the application runtime. DOM tests exercise the generated
component itself with a style error emitted before child effects can run.

Local changes (map focus on reload, PR #357): optional `createOptions` receives
the laid-out container as MapLibre is constructed and returns options merged
after the other props and before the viewport, so the application can open the
camera with padding measured from its panels instead of an estimate.

Local changes (early region selection, PR #481): the context also carries
`isStyleLoaded`, true from MapLibre's `style.load`, so the application can add
its own sources and layers while the basemap's first tiles still load.
`isLoaded` is unchanged (`load` and `style.load`).

The `MapClusterLayer` click listener reports a failed cluster expansion through
MapLibre's `error` event. When the listener has been removed, it discards the
pending result so it cannot zoom the map or report an obsolete error.

Local changes (map controls): the zoom buttons pass `{ originalEvent }` with the
click's native event to `zoomTo`, so a zoom pressed by the user reaches the
application's `zoomstart` listener as a gesture and collapses the floating detail
as a pinch does (`src/features/map/map-dismiss.ts`), unlike its own camera moves. Their accessible names are Japanese (「拡大」
「縮小」): `MapControls` draws its own buttons, so MapLibre's
`NavigationControl.*` locale entries never reach them. The other control
labels are upstream's; the app shows only the zoom buttons.
