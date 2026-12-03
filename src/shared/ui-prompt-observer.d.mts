export const APPROVAL_UI_EVENT: "pi-alehouse:shared:approval-ui:v1";
/** The approval dialogs open on each session, from the moment it is created.
 * Create it when the plugin loads, so that a view binding to its session later
 * still learns of a dialog that opened first. */
export interface ApprovalLedger {
  /** The dialogs open on `sessionId` now, by request ID. */
  open(sessionId: string | undefined): string[];
  dispose(this: void): void;
}
export function approvalLedger(bus: {
  on(channel: string, listener: (value: unknown) => void): () => void;
}): ApprovalLedger;
export function observeApprovalUi(
  bus: { on(channel: string, listener: (value: unknown) => void): () => void },
  currentSessionId: () => string | undefined,
  notify: (phase: "open" | "close", requestId: string) => void,
): () => void;

export interface SdkPromptObserver {
  readonly held: boolean;
  /** Future hold transitions only; read `held` for the current state. */
  subscribe(listener: (held: boolean) => void): () => void;
  dispose(this: void): void;
}

export function observeSdkPrompts(source: {
  on?(event: "ui_prompt_start" | "ui_prompt_end", handler: () => void): (() => void) | undefined;
}): SdkPromptObserver;
