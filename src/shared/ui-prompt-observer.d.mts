export function refreshPanelFrame(tui: object): boolean;

export const APPROVAL_UI_EVENT: "pi-alehouse:shared:approval-ui:v1";
export const MAX_OPEN_APPROVALS: 128;
export interface ApprovalSnapshot {
  ids: string[];
  /** At least one open ID could not be retained. An empty list no longer proves idle. */
  saturated: boolean;
}
/** Create at plugin load. Seed a session's own watch from this bounded history at bind time. */
export interface ApprovalLedger {
  snapshot(sessionId: string | undefined): ApprovalSnapshot;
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
