export const STATS_SOURCE_ATTACH: "pi-alehouse:lantern:stats-source-attach:v1";
/** Small metadata-only interface across separately bundled extensions. */
export interface SourceStatsSink {
  /** Open the reported run. Observations outside a run are ignored. */
  beginRun(): void;
  /** Begin a busy interval within this run for request and tool timings. */
  startActivity(): void;
  settleActivity(): void;
  requestStart(model: string, provider?: string): void;
  /** A nonempty effective delta was seen; never transport its content. */
  delta(kind: "text_delta" | "thinking_delta" | "toolcall_delta"): void;
  messageEnd(message: SourceStatsMessage): void;
  toolStart(id: string, name: string): void;
  /** An observed execution time, including a measured zero. Omit if not timed. */
  toolEnd(id: string, isError: boolean, durationMs?: number): void;
  endRun(kind: "success" | "error" | "aborted"): void;
  /** Close this observation stream. Further calls on this sink are inert. */
  dispose(): void;
}
export interface SourceStatsMessage {
  role: "assistant";
  provider?: string;
  model?: string;
  responseModel?: string;
  stopReason?: string;
  /** Failed responses only: a bounded, safe summary supplied by the producer.
   * Do not forward free-form provider diagnostics, headers or request/response bodies. */
  errorMessage?: string;
  usage?: { output?: number; cost?: { total?: number } };
}
export interface SourceStatsAttachment {
  /** Pi session whose observation window should receive this stream. */
  sessionId: string;
  /** Opaque key for an open stream in that window. Repeated attachment while
   * open returns the same sink; reuse after dispose opens a new connection. */
  sourceId: string;
  /** Filled synchronously by the matching observer; no listener means no sink. */
  sink?: SourceStatsSink;
}
