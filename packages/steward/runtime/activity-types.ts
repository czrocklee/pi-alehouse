/** Plain identifying metadata for a tool that has actually started execution. */
export interface ActiveTool {
  name: string;
  /** Already-encoded identifying argument text. Consumers must not encode
   * backslashes again or apply ordinary metadata whitespace normalization. */
  detail?: string;
}

/** Ephemeral, provider-public output for the supervision view only. */
export interface GenerationPreview {
  /** Ordinary assistant prose, never thinking. */
  preview: string;
  thinking?: string;
  channel?: "thinking" | "text";
  /** Draft tool name only, not evidence of execution. Empty means unknown. */
  preparing_tool?: string;
}
