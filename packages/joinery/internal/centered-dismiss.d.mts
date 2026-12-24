export function createResizeClicks(): {
  clear(): void;
  record(event: { screenX?: number; screenY?: number }): void;
  repeats(press: import("./centered-resize.mjs").ResizeMouse): boolean;
};

/** One per centered view. Forward Pi's `focused` changes so a blur interrupts
 * a press even if the view regains focus before release. */
export function createBackdropDismiss(): {
  focused: boolean;
  resizeClicks: ReturnType<typeof createResizeClicks>;
  /** Call the returned disposer before hiding or unmounting the view. */
  attach(
    host: object,
    handle: {
      isFocused(): boolean;
      getBounds(): { row: number; col: number; width: number; height: number } | undefined;
    },
    dismiss: () => void,
  ): () => void;
};
