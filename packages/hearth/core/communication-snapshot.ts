import type {
  CommunicationAction,
  CommunicationEnvelope,
  CommunicationReason,
  TaskEntry,
  ThinTaskEntry,
  UpdateEntry,
} from "./communication-envelope.ts";
import type { StopSource } from "./contracts.ts";
import type { QuestionId } from "./question-id.ts";
import type { ResultCursorIdentity } from "./result-cursor.ts";
import type { TaskMetadata } from "./task-metadata.ts";

/** Ordinary, immutable-by-contract data only. Projections and finished indices,
 * not live Run objects, cross the publisher boundary; the Owner retains their
 * provenance. No registry or persistence is introduced by these values. */
export interface ResultWindow {
  /** Captured requested window, starting at offset. May be live preview text. */
  readonly text: string;
  readonly offset: number;
  /** A live buffer can retain one more UTF-16 unit than it can safely show. */
  readonly retained_chars: number;
  readonly total_chars: number;
  /** Settled retention fact, independent of the requested page and known counts. */
  readonly truncated?: boolean;
  /** Required for EVERY stable terminal window, even when its captured page
   * ends at retained EOF; forbidden on live previews. A fixed-width locator is
   * reserved before text packing; its actual offset is computed AFTER packing. */
  readonly cursor?: ResultCursorIdentity;
}
export interface TaskSnapshot extends Partial<TaskMetadata> {
  /** Required control facts only; arbitrary strings belong in diagnostics. */
  readonly row: ThinTaskEntry;
  readonly settled: boolean;
  readonly question_id?: QuestionId;
  readonly question?: string;
  readonly result?: ResultWindow;
  readonly diagnostics?: Pick<TaskEntry, "error" | "host_error" | "unavailable_reason">;
  /** Optional bounded attribution, outside the required thin control row. */
  readonly stop_source?: StopSource;
  /** Optional: a user message was admitted to this task. No text, no delivery claim. */
  readonly user_steered?: true;
}
export interface FinishedSnapshot {
  readonly label?: string;
  readonly row: ThinTaskEntry;
  readonly stop_source?: StopSource;
  readonly user_steered?: true;
  /** Explicit original-Run association with a bound tasks row. Absence means
   * this candidate needs its own finished row; never infer identity from names,
   * task ordinals or statuses. The Owner validates the original references. */
  readonly task_index?: number;
}
export interface CommunicationSnapshot {
  readonly reason: CommunicationReason;
  readonly action?: CommunicationAction;
  readonly next?: true;
  readonly delegation_off?: true;
  /** Every bound task, already ordered at registration; maximum sixteen. */
  readonly tasks: readonly TaskSnapshot[];
  /** Already filtered to the typed scope, preserving the one Owner FIFO. */
  readonly updates: readonly UpdateEntry[];
  /** All settled, unpresented candidates, in settled_seq order. */
  readonly finished: readonly FinishedSnapshot[];
  readonly blocked?: string;
}
export interface CommunicationReferences {
  /** Snapshot indices shown through explicit task_index links or the ordered
   * finished-row prefix. Display-field equality never establishes provenance. */
  readonly finished: readonly number[];
  /** Present only when this publication actually reports delegation_unavailable. */
  readonly blocked?: string;
}
/** SDK-free structural final result; observe resolves this exact value. */
export interface CommunicationToolResult {
  readonly content: [{ readonly type: "text"; readonly text: string }];
  readonly details: undefined;
}
export interface PackedCommunication {
  readonly envelope: CommunicationEnvelope;
  readonly result: CommunicationToolResult;
  readonly references: CommunicationReferences;
}
