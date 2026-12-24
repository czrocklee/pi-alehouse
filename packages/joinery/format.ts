/** Numbers as every panel prints them. Text and a level, never a color. */

type Figure = number | null | undefined;

const known = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export interface PartialFigure {
  /** Some of it was not reported, so the figure is only the known part. */
  readonly partial?: boolean | undefined;
}

/** A missing part leaves nothing to say about a zero. */
const reported = (value: unknown, partial: boolean | undefined): value is number =>
  known(value) && !(partial && value === 0);

/** One decimal below ten, whole above: `8.0k`, `42k`. */
function scaled(count: number, unit: number, mark: string): string {
  const value = count / unit;
  if (value < 10) {
    const tenths = value.toFixed(1);
    if (tenths !== "10.0") return tenths + mark;
  }
  return value.toFixed(0) + mark;
}

/** `640`, `8.0k`, `42k`, `1.2M`, and `42k+?` if a part of the count is unknown. */
export function formatTokens(count: Figure, { partial }: PartialFigure = {}): string {
  const whole = known(count) ? Math.round(count) : count;
  if (!reported(whole, partial)) return "?";
  // Rounding can reach the next unit: 999 500 is `1.0M`, not `1000k`.
  const shown =
    whole < 1e3
      ? String(whole)
      : whole < 999_500
        ? scaled(whole, 1e3, "k")
        : scaled(whole, 1e6, "M");
  return partial ? `${shown}+?` : shown;
}

export interface CostFigure extends PartialFigure {
  /** Two (the default) for one Agent, three where many small amounts compare. */
  readonly digits?: 2 | 3 | undefined;
}

const costFormats: Record<2 | 3, { floor?: Intl.NumberFormat; halfExpand?: Intl.NumberFormat }> = {
  2: {},
  3: {},
};

/**
 * A price in dollars: `$1.23`. A price too small to show is `<$0.01`, not free.
 * With a part missing it is a floor, rounded down: `≥$1.23`.
 */
export function formatCost(amount: Figure, { partial, digits = 2 }: CostFigure = {}): string {
  if (!reported(amount, partial)) return "?";
  // Round the reported decimal directly. Scaling first can turn 1.005 into 1004.999…
  const roundingMode = partial ? "floor" : "halfExpand";
  const format = (costFormats[digits][roundingMode] ??= new Intl.NumberFormat("en-US", {
    useGrouping: false,
    signDisplay: "never",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    roundingMode,
  }));
  const text = format.format(amount);
  const zero = text === (digits === 2 ? "0.00" : "0.000");
  if (partial) return `${zero ? ">" : "≥"}$${text}`;
  if (zero && amount > 0) return digits === 2 ? "<$0.01" : "<$0.001";
  return `$${text}`;
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/** A time that is still counting, in whole seconds: `9s`, `1m04s`, `2h05m`. */
export function formatClock(milliseconds: Figure): string {
  if (!known(milliseconds)) return "?";
  const seconds = Math.floor(milliseconds / 1e3);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${twoDigits(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h${twoDigits(minutes % 60)}m`;
}

/**
 * How long something took: `850ms`, `9.4s`, `42s`, `1m04s`, `2h05m`. Always
 * rounded down, so `≥42s` holds when a part of the time was not measured.
 */
export function formatDuration(milliseconds: Figure, { partial }: PartialFigure = {}): string {
  // At least nothing says nothing.
  if (!known(milliseconds) || (partial && milliseconds < 1)) return "?";
  const text =
    milliseconds < 1e3
      ? `${Math.floor(milliseconds)}ms`
      : milliseconds < 1e4
        ? `${(Math.floor(milliseconds / 100) / 10).toFixed(1)}s`
        : formatClock(milliseconds);
  return partial ? `≥${text}` : text;
}

/** How long ago something happened: `now`, `4s ago`, `3m ago`, `2h ago`. */
export function formatAge(milliseconds: Figure): string {
  if (!known(milliseconds)) return "?";
  if (milliseconds < 1e3) return "now";
  if (milliseconds < 6e4) return `${Math.floor(milliseconds / 1e3)}s ago`;
  if (milliseconds < 36e5) return `${Math.floor(milliseconds / 6e4)}m ago`;
  return `${Math.floor(milliseconds / 36e5)}h ago`;
}

/** A model and its effort: `opus/high`. A missing one takes the slash with it. */
export function formatModel(model: string | undefined, effort: string | undefined): string {
  return [model, effort].filter(Boolean).join("/");
}

/**
 * A percentage, not a fraction: `40` gives `40%`. `<1%` and `>99%` avoid
 * rounding a positive share below 100 to none or all. Unknown gives `?`;
 * values over 100 are not capped.
 */
export function formatPercent(percent: Figure): string {
  if (!known(percent)) return "?";
  const rounded = Math.round(percent);
  if (percent > 0 && rounded === 0) return "<1%";
  if (percent < 100 && rounded === 100) return ">99%";
  return `${rounded}%`;
}

/** The theme color of the same name says it on screen. */
export type OccupancyLevel = "warning" | "error";
/** From high to low. */
const OCCUPANCY_LEVELS: readonly (readonly [number, OccupancyLevel])[] = [
  [90, "error"],
  [70, "warning"],
];

/**
 * Occupancy as a percentage, on the same scale as `formatPercent`:
 * `warning` from 70% and `error` from 90%. The figure never rounds up to a limit
 * the share has not reached: 69.9 is `69%`, without a level.
 */
export function formatOccupancy(percent: Figure): {
  readonly text: string;
  readonly level?: OccupancyLevel;
} {
  if (!known(percent)) return { text: "?" };
  const next = OCCUPANCY_LEVELS.findLast(([limit]) => percent < limit);
  const level = OCCUPANCY_LEVELS.find(([limit]) => percent >= limit)?.[1];
  const text = next && Math.round(percent) >= next[0] ? `${next[0] - 1}%` : formatPercent(percent);
  return level ? { text, level } : { text };
}

/** Where a list or a text is: `1–12 of 60`. */
export function formatRange(first: number, last: number, total: number): string {
  return `${first}–${last} of ${total}`;
}
