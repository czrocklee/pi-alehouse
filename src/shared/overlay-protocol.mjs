/** A footer status segment was clicked; the payload is
 * `{ key, sessionId, handled }`. The extension that owns `key` in that session
 * claims the click by setting `handled` synchronously. An unclaimed click falls back to Cost only if configured. */
export const FOOTER_INDICATOR_CLICK_EVENT = "pi-alehouse:lantern:footer-click:v1";
/** The status a permission integration may publish for its approval mode. */
export const APPROVAL_INDICATOR = "approval";
/** Observed main-session activity/attention; opens the separate Stats view. */
export const HEALTH_INDICATOR = "session-health";
/** Steward's delegation state for new Agents: `lead/vibe-pro`, or `off`.
 * Steward claims its footer click to open the Delegation panel. */
export const DELEGATION_INDICATOR = "alehouse-delegation";
