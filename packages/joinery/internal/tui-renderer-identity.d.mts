/** Resolve the current concrete renderer behind Pi's stable TUI reference. */
export function resolveTuiRenderer(host?: object): object | undefined;

export type ButtonTarget = { entry: object; row: number; col: number } | "local";
/** Topmost painted overlay and origin at the screen cell, or `local` for structural dispatch. */
export function paintedButtonTarget(
  host: object | undefined,
  event: { type: string; screenX?: number; screenY?: number },
): ButtonTarget | undefined;
export function sameButtonTarget(
  press: ButtonTarget | undefined,
  release: ButtonTarget | undefined,
): boolean;
