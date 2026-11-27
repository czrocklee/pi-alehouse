export interface SdkPromptObserver {
  readonly held: boolean;
  /** Future hold transitions only; read `held` for the current state. */
  subscribe(listener: (held: boolean) => void): () => void;
  dispose(this: void): void;
}

export function observeSdkPrompts(source: {
  on?(event: "ui_prompt_start" | "ui_prompt_end", handler: () => void): (() => void) | undefined;
}): SdkPromptObserver;
