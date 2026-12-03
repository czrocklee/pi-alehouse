export const FOOTER_INDICATOR_CLICK_EVENT: "pi-alehouse:lantern:footer-click:v1";
export const APPROVAL_INDICATOR: "approval";
export const HEALTH_INDICATOR: "session-health";
export const DELEGATION_INDICATOR: "alehouse-delegation";
export interface FooterIndicatorClick {
  readonly key: string;
  /** The session whose footer was clicked. */
  readonly sessionId: string;
  handled: boolean;
}
