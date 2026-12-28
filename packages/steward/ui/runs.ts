import { matchesKey } from "@earendil-works/pi-tui";
import type { RunIdentity, RunSummary } from "../../hearth/core/index.ts";
import type { HearthReader } from "../../hearth/index.ts";
import { movingKey } from "../../joinery/controls.ts";
import type { AgentsPanelViewport } from "./agents-panel-layout.ts";
import type { Theme, UsageThresholds } from "./format.ts";
import { renderRunInfo, renderRunSummary } from "./run-fields.ts";
import { active, sameRun } from "./run-presentation.ts";
import { RunResultReader, type ScrollPosition } from "./run-result.ts";
import { renderRunsFooter, renderRunsTable, renderRunTitle, type RunsHit } from "./runs-layout.ts";
import { clipPlainText, singleLineText, wrapPlainText } from "./text.ts";

export interface RunsSource {
  reader: Pick<HearthReader, "identity" | "listRuns" | "view" | "getResult" | "stats">;
  thresholds?: UsageThresholds;
}

interface Size extends AgentsPanelViewport {
  minHeight: number;
  isActive(): boolean;
  isCurrent(): boolean;
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));
const position = (offset = 0): ScrollPosition => ({ offset, moves: [] });
const detailPage = (info: boolean) => ({
  info,
  result: new RunResultReader(),
  resultScroll: position(),
  infoScroll: position(),
});

/** One list cursor, shared by the list and both pages of the selected Run.
 * Navigation uses the last displayed identities, not a new roster lookup. */
export class RunsView {
  private rows: RunSummary[] = [];
  private index = 0;
  private top = 0;
  private pageSize = 1;
  private detail?: ReturnType<typeof detailPage>;

  constructor(
    private readonly source: RunsSource,
    private readonly initialAgentId: string,
    private readonly initialRun?: RunIdentity,
  ) {}

  private get selected() {
    return this.rows[this.index];
  }

  private open(index: number, info = false) {
    if (index < 0 || index >= this.rows.length) return;
    this.index = index;
    this.detail = detailPage(info);
  }

  scroll(delta: number) {
    if (!this.detail) {
      this.index = clamp(this.index + delta, this.rows.length - 1);
      return;
    }
    // The last row may still be on an unread page. Home and End supersede
    // earlier moves; apply later ones in order once the bounds are known.
    const key = this.detail.info ? "infoScroll" : "resultScroll";
    if (delta === Infinity || delta === -Infinity) this.detail[key] = position(Math.max(0, delta));
    else this.detail[key].moves.push(delta);
  }

  input(data: string): "exit" | undefined {
    if (matchesKey(data, "escape")) {
      if (!this.detail) return "exit";
      this.detail = undefined;
      return;
    }
    const move = movingKey(data);
    if (move === "up" || move === "down") this.scroll(move === "up" ? -1 : 1);
    else if (move === "pageUp" || move === "pageDown")
      this.scroll(move === "pageUp" ? -this.pageSize : this.pageSize);
    else if (move === "home" || move === "end") this.scroll(move === "home" ? -Infinity : Infinity);
    else if (!this.detail) {
      if (matchesKey(data, "enter") || data === "\n") this.open(this.index);
    } else if (matchesKey(data, "i") || matchesKey(data, "shift+i"))
      this.detail.info = !this.detail.info;
    else if ((move === "left" || move === "right") && this.selected) {
      const { agent_id, task } = this.selected;
      const next = task + (move === "left" ? -1 : 1);
      this.open(
        this.rows.findIndex((row) => row.agent_id === agent_id && row.task === next),
        this.detail.info,
      );
    }
  }

  click({ op, target }: RunsHit): "exit" | undefined {
    const index = this.rows.findIndex((row) => sameRun(row, target));
    if (index < 0) return;
    if (op === "open" || op === "tab" || op === "left" || op === "right") {
      if (op === "open" || index !== this.index) this.open(index, this.detail?.info);
    } else if (index === this.index) {
      if (op === "up" || op === "down") this.scroll(op === "up" ? -1 : 1);
      else if (op === "back") this.detail = undefined;
      else if (op === "return" || op === "close") return "exit";
      else if (this.detail) this.detail.info = op === "info";
    }
  }

  private refresh(current: () => boolean) {
    const { reader } = this.source;
    const previous = this.selected ?? this.initialRun;
    const rows = reader.listRuns().toReversed();
    if (!current()) return;
    const match = previous
      ? rows.findIndex((row) => sameRun(previous, row))
      : rows.findIndex((row) => row.agent_id === this.initialAgentId);
    const index = Math.max(0, match);
    const selected = rows[index];
    if (!selected) return;
    const { owner_id, generation } = reader.identity;
    if (selected.owner_id !== owner_id || selected.generation !== generation) return;
    const view = reader.view(selected.run_id);
    if (!sameRun(selected, view) || !current()) return;
    const labels = (ids?: string[]) =>
      ids?.map((id) => {
        const row = rows.find((row) => row.run_id === id);
        return row ? `${singleLineText(row.name)} #${row.task}` : singleLineText(id);
      });
    const dependencyLabels = labels(view.blocked_by);
    let wait: string | undefined;
    if (view.queued_for === "dependencies")
      wait = `Waiting for ${dependencyLabels?.join(", ") || "dependencies"}`;
    else if (view.queued_for === "capacity") {
      wait = "Waiting for provider capacity";
      const provider = reader.stats().providers.find((p) => p.provider === view.spec.provider);
      if (provider)
        wait += ` · ${singleLineText(provider.provider)} ${provider.active}/${provider.limit}`;
    }
    return {
      rows,
      index,
      selected,
      detail: match < 0 ? undefined : this.detail,
      wait,
      input: {
        view: { ...view, dependencyLabels },
        afterLabels: labels(view.after),
        thresholds: this.source.thresholds,
      },
    };
  }

  render(size: Size, theme: Theme, frame: number, canReturn: boolean) {
    // A host read can move the cursor or paint another task synchronously.
    // Never pair the old snapshot with the new task's result cache.
    const previous = this.selected;
    const opened = this.detail;
    const info = opened?.info;
    const scrollKey = info ? "infoScroll" : "resultScroll";
    const pending = opened?.[scrollKey];
    const moveCount = pending?.moves.length;
    const stillReading = () =>
      size.isActive() &&
      this.detail === opened &&
      opened?.info === info &&
      opened?.[scrollKey] === pending &&
      pending?.moves.length === moveCount;
    const current = () => stillReading() && size.isCurrent() && this.selected === previous;
    let selection;
    try {
      selection = this.refresh(current);
    } catch {
      return;
    }
    if (!selection || !current()) return;
    const { rows, index, selected, input, wait, detail } = selection;
    const { view } = input;
    const { width, height, x, y } = size;
    const siblings = detail
      ? rows.filter((row) => row.agent_id === selected.agent_id).reverse()
      : [];
    const hits: RunsHit[] = [];
    const title = detail
      ? renderRunTitle(selected, size.titleWidth, theme, rows)
      : theme.fg("accent", theme.bold("Runs"));
    const rule = height >= 5;
    const available = height - (rule ? 2 : 1);
    const header = !detail && available >= 4 && width >= 42;
    const from = header ? 1 : 0;
    const viewport = available - from;
    const pageSize = Math.max(viewport, 1);
    // New admissions prepend. Keep the selected row at its old screen position.
    let top = this.top + (previous ? index - this.index : 0);
    let total = rows.length;
    let start: number;
    let body: string[];
    let note = wait;
    if (!detail || !pending) {
      top = clamp(top, total - pageSize);
      top = Math.max(index - pageSize + 1, Math.min(top, index));
      start = top;
      const window = rows.slice(start, start + viewport);
      const table = renderRunsTable(window, selected, width, theme, frame);
      body = header ? [table.header, ...table.rows] : table.rows;
      window.forEach((target, i) =>
        hits.push({
          kind: "runs-action",
          op: "open",
          target,
          y: y + from + i,
          from: x,
          to: x + width,
        }),
      );
    } else {
      let lines: string[];
      if (detail.info) lines = renderRunInfo(input, theme, width);
      else if (view.status === "queued") {
        lines = wrapPlainText(wait || "Queued.", width);
        note = undefined;
      } else {
        const result = detail.result.read(this.source.reader, view, width, pending, {
          height: viewport,
          stillReading,
        });
        if (!result) return;
        ({ lines, note } = result);
      }
      total = lines.length;
      const last = total - viewport;
      start = clamp(pending.offset, last);
      for (const move of pending.moves) start = clamp(start + move, last);
      body = lines.slice(start, start + viewport);
    }
    const minimum = Math.min(available, size.minHeight - (height - available));
    while (body.length < minimum) body.push("");
    const readingRows = body.length;
    if (rule) body.push(theme.fg("borderMuted", "─".repeat(width)));
    if (note) {
      const color = note.startsWith("✗") ? "error" : note.includes("!") ? "warning" : "muted";
      body.push(theme.fg(color, clipPlainText(note, width)));
    } else body.push(...renderRunSummary(input, theme, width, { spinnerFrame: frame }));
    const footer = renderRunsFooter(
      selected,
      siblings,
      {
        width: size.edgeWidth,
        x: size.edgeX,
        y: size.edgeY(body.length),
        theme,
        frame,
        escape: detail ? "back" : canReturn ? "return" : "close",
        info: !!detail?.info,
        position: `${index + 1} of ${rows.length}`,
      },
      hits,
    );
    const scroll = {
      from,
      height: readingRows - from,
      offset: start,
      total,
      divider: rule ? readingRows : undefined,
      key: JSON.stringify([
        selected.owner_id,
        selected.generation,
        selected.run_id,
        detail?.info,
        start,
      ]),
    };
    if (!current()) return;
    this.rows = rows;
    this.index = index;
    this.top = top;
    this.pageSize = pageSize;
    this.detail = detail;
    if (detail && pending) {
      pending.offset = start;
      pending.anchor = undefined;
      pending.moves.length = 0;
    }
    return {
      title,
      body,
      footer,
      hits,
      scroll,
      animating: (detail ? siblings : rows).some(active),
    };
  }
}
