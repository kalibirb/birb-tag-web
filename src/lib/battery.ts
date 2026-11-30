/**
 * Battery helpers for the tag's supply-rail reading (MSD bytes 14-15, in 10 mV
 * units, refreshed at most every 30 s). Two CR2450 cells in PARALLEL, so the
 * nominal supply is 3.0 V, not 6 V (AVDD is read with no divider, limit 3.8 V).
 */

export type BatteryLevel = 'ok' | 'low' | 'critical'

/** Below this, refuse a firmware update: on cells this tired an update's
 *  erase, writes and restart could stop part way. */
export const UPDATE_MIN_MV = 2700
/** Below this, warn before a firmware update. */
export const UPDATE_WARN_MV = 2900

/** The advert's rest reading, as the tag judges it (live-spec 2.23): 'low'
 *  at 2800 mV or less (its LOW_REST_MV). 'critical' under 2700 mV: coin cells
 *  sag 0.15-0.3 V in a paint, so a rest reading of about 2.70-2.85 V reaches
 *  the 2.66"'s ~2.6 V floor. In the tag's own units, which read ~2 % low. */
const LOW_AT_MV = 2800
const CRITICAL_BELOW_MV = 2700
/** A last paint that read under this (INFO's paint_mv) is 'critical' whatever
 *  the rest reading: the 2.66" paints down to ~2.6 V, less the reading's ~2 %. */
export const PAINT_REPLACE_MV = 2550

/**
 * Non-finite and 0 mV readings are 'critical', so update gating fails safe:
 * check for a missing reading first.
 */
export function batteryLevel(mv: number): BatteryLevel {
  if (!Number.isFinite(mv) || mv < CRITICAL_BELOW_MV) return 'critical'
  if (mv <= LOW_AT_MV) return 'low'
  return 'ok'
}

/**
 * Estimated charge (mV -> %) from the resting supply voltage, in the tag's
 * units: lithium coin cells hold a plateau for most of their capacity, with a
 * steep edge at 3.00-2.97 V, then a knee. An estimate, not a fuel gauge: cold
 * and a recent refresh both pull the reading down.
 */
const CURVE: [mv: number, pct: number][] = [
  [3100, 100], [3000, 75], [2970, 50], [2870, 30], [2800, 20], [2700, 12], [2600, 8], [2400, 0],
]

export function batteryPercent(mv: number): number {
  if (!Number.isFinite(mv)) return 0
  if (mv >= CURVE[0][0]) return 100
  const last = CURVE[CURVE.length - 1]
  if (mv <= last[0]) return 0
  for (let i = 0; i < CURVE.length - 1; i++) {
    const [hiMv, hiPct] = CURVE[i]
    const [loMv, loPct] = CURVE[i + 1]
    if (mv >= loMv) return Math.round(loPct + (mv - loMv) / (hiMv - loMv) * (hiPct - loPct))
  }
  return 0
}

/**
 * What the battery card shows: the advert reading's level and percent, raised
 * by the tag's own word ('low' while it says its cells are low, 'critical'
 * when its last paint read under PAINT_REPLACE_MV; 0: none since boot). The
 * percent is capped at that level's top, so gauge, badge and tag agree.
 */
export function batteryShown(mv: number, tag?: { batteryLow?: boolean; paintMv?: number | null } | null): { level: BatteryLevel; pct: number } {
  let level = batteryLevel(mv)
  if (tag?.paintMv && tag.paintMv < PAINT_REPLACE_MV) level = 'critical'
  else if (tag?.batteryLow && level === 'ok') level = 'low'
  const top = level === 'critical' ? batteryPercent(CRITICAL_BELOW_MV) : level === 'low' ? batteryPercent(LOW_AT_MV) : 100
  return { level, pct: Math.min(batteryPercent(mv), top) }
}
