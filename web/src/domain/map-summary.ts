import { areas, prefectures } from "../prefectures.ts";

/** Cards per prefecture (by name) and per area (by id). */
export type LevelCounts = {
  prefs: Record<string, number>;
  areas: Record<string, number>;
};

/**
 * Cards per prefecture and area. A card at several facilities has a pin at
 * each, so count distinct card IDs rather than pins. A facility counts where
 * it stands (`pin.pref`), whichever prefecture numbered its cards.
 */
export function countPins(
  pins: { pref: string; cardIds: string[] }[],
): LevelCounts {
  const prefCards = new Map<string, Set<string>>();
  const areaCards = new Map<string, Set<string>>();
  const add = (sets: Map<string, Set<string>>, key: string, id: string) => {
    const set = sets.get(key) ?? new Set<string>();
    set.add(id);
    sets.set(key, set);
  };
  for (const pin of pins) {
    const p = prefectures.find((p) => p.name === pin.pref);
    if (!p) continue;
    for (const id of pin.cardIds) {
      add(prefCards, p.name, id);
      add(areaCards, p.area, id);
    }
  }
  return {
    prefs: Object.fromEntries(
      prefectures.map((p) => [p.name, prefCards.get(p.name)?.size ?? 0]),
    ),
    areas: Object.fromEntries(
      areas.map((a) => [a.id, areaCards.get(a.id)?.size ?? 0]),
    ),
  };
}
