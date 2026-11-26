// The exact rebase message-editor fallback still goes through the real gates.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "../generate-workers.mjs";

export function applyRebaseEditorPatch(root, patch) {
  copyFileSync(
    join(packageRoot, "src/authority/rebase-editor-recheck.ts"),
    join(root, "src/access-intent/bash/rebase-editor-recheck.ts"),
  );
  copyFileSync(
    join(packageRoot, "src/extensions/lib/rebase-policy-files.ts"),
    join(root, "src/access-intent/bash/rebase-policy-files.ts"),
  );
  patch("src/index.ts", [
    [
      'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";',
      'import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";',
    ],
    [
      'import { createFailClosedToolCall } from "#src/handlers/tool-call-boundary";',
      `import { createFailClosedToolCall, recordToolCallDecision } from "#src/handlers/tool-call-boundary";
import { getEventInput } from "#src/handlers/permission-gate-handler";
import { requestedBashCommand } from "#src/access-intent/bash/managed-read-policy";
import { parseKeepRebaseMessage } from "#src/access-intent/bash/git-invocation";
import { bindRebaseWorktree, recheckRebaseEditorPolicy, type RebaseEditorGate } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "export default function piPermissionSystemExtension(pi: ExtensionAPI): void {",
      `export default function piPermissionSystemExtension(
  pi: ExtensionAPI,
  bindRebaseEditorGate?: (
    event: unknown,
    recheck: (source: string, execution: string, includeTarget: boolean) => string | true,
    sessionId: string | null,
  ) => { check: RebaseEditorGate["check"]; approve: (finish: (result: string | true) => void) => string | true },
  rebaseStaticDeny?: (source: string, execution: string, ctx: ExtensionContext) => string | undefined,
): void {`,
    ],
    [
      "  const servingPolicy: ServingPolicy = createServingPolicy(resolver);",
      `  const servingPolicy: ServingPolicy = createServingPolicy(resolver, (servingId, source, execution, agent, worktree) => {
    if (serviceLifecycle.currentSessionId() !== servingId ||
        session.getRuntimeContext()?.sessionManager.getSessionId() !== servingId ||
        getPermissionsService(servingId) !== permissionsService)
      return "Cannot verify the live serving authority for this rebase continuation.";
    return recheckRebaseEditorPolicy(permissionManager.getResolvedPolicyPaths(), hostFlavor, agent, source, execution, worktree);
  });`,
    ],
    [
      "      (event, ctx) => gates.handleToolCall(event, ctx),",
      `      async (event, ctx) => {
        const requested = bindRebaseEditorGate && (event as { toolName?: unknown })?.toolName === "bash"
          ? requestedBashCommand(getEventInput(event))
          : undefined;
        const request = parseKeepRebaseMessage(requested);
        if (!bindRebaseEditorGate || !request)
          return gates.handleToolCall(event, ctx);
        // Pin the actual authority principal before the async pipeline, not a
        // model claim. Check it again on every deny-only sample.
        const agent = session.peekToolCallAgentName(ctx);
        const sessionId = serviceLifecycle.currentSessionId();
        const cwd = ctx.cwd;
        const trusted = ctx.isProjectTrusted();
        const target = request.worktree;
        const worktreeRefusal = "Cannot verify the same Bash cwd and explicit Git worktree with a direct .git entry.";
        const { check, approve } = bindRebaseEditorGate(event, (source, execution, includeTarget) => {
          try {
            if (source !== requested || !sessionId || ctx.sessionManager.getSessionId() !== sessionId ||
                serviceLifecycle.currentSessionId() !== sessionId || getPermissionsService(sessionId) !== permissionsService ||
                ctx.cwd !== cwd || ctx.isProjectTrusted() !== trusted || session.peekToolCallAgentName(ctx) !== agent)
              throw new Error("Changed Bash principal");
          } catch {
            return "Cannot verify the admitted authority principal for this rebase continuation.";
          }
          // Another call may reactivate the same cwd and replace the
          // normalizer. Check the admitted cwd and filesystem identities,
          // not the lifetime of that helper object.
          if (target && (session.getRuntimeContext()?.cwd !== cwd || !rebase.worktree?.stable()))
            return worktreeRefusal;
          const local = recheckRebaseEditorPolicy(permissionManager.getResolvedPolicyPaths(), hostFlavor,
            agent ?? undefined, source, execution, includeTarget ? rebase.worktree : undefined);
          if (local !== true) return local;
          const staticDeny = rebaseStaticDeny?.(source, execution, ctx);
          if (staticDeny) return staticDeny;
          for (const checkServing of rebase.servingChecks) {
            const result = checkServing();
            if (result !== true) return result;
          }
          rebase.commands = { source, command: execution };
          return true;
        }, sessionId);
        const rebase: RebaseEditorGate = { check, sessionId, servingChecks: [] };
        if (target) rebase.bindWorktree = (normalizer, activeCwd, activeAgent) => {
          if (activeCwd !== cwd || activeAgent !== agent) return;
          try { return bindRebaseWorktree(normalizer, activeCwd, target); }
          catch { /* The real Bash gate reports the refusal before prompting. */ }
        };
        const outcome = await gates.handleToolCall(event, ctx, rebase);
        if (outcome.action === "block") return outcome;
        const finish = rebase.finish;
        if (!finish) return { action: "block", reason: "Cannot verify the Bash approval for this rebase continuation." };
        const result = approve(terminal => {
          recordToolCallDecision(audit, logger, event, terminal === true
            ? { action: "allow" }
            : { action: "block", reason: terminal });
          finish(terminal, "final_guard");
        });
        if (result === true) return { action: "allow", rebaseEditorPending: true };
        finish(result, "after_authority");
        return { action: "block", reason: result };
      },`,
    ],
  ]);
  patch("src/handlers/gates/types.ts", [
    ['  | { action: "allow" }', '  | { action: "allow"; rebaseEditorPending?: true }'],
  ]);
  patch("src/handlers/tool-call-boundary.ts", [
    [
      `      audit.recordDecision(outcome.action);
      tracer.debug("permission.decision", {
        toolName: bestEffortToolName(event),
        action: outcome.action,
        ...(outcome.action === "block" ? { reason: outcome.reason } : {}),
      });`,
      `      if (outcome.action !== "allow" || !outcome.rebaseEditorPending)
        recordToolCallDecision(audit, tracer, event, outcome);`,
    ],
    [
      "/**\n * Record a gate error without ever throwing.",
      `export function recordToolCallDecision(
  audit: DecisionRecorder, tracer: DecisionTracer, event: unknown, outcome: GateOutcome,
): void {
  audit.recordDecision(outcome.action);
  tracer.debug("permission.decision", {
    toolName: bestEffortToolName(event), action: outcome.action,
    ...(outcome.action === "block" ? { reason: outcome.reason } : {}),
  });
}

/**
 * Record a gate error without ever throwing.`,
    ],
  ]);
  patch("src/handlers/permission-gate-handler.ts", [
    [
      'import type { GateRunner } from "#src/handlers/gates/runner";',
      `import type { GateRunner } from "#src/handlers/gates/runner";
import type { RebaseEditorGate } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "    event: unknown,\n    ctx: ExtensionContext,\n  ): Promise<GateOutcome> {",
      "    event: unknown,\n    ctx: ExtensionContext,\n    rebaseEditor?: RebaseEditorGate,\n  ): Promise<GateOutcome> {",
    ],
    [
      "return await this.pipeline.evaluate(tcc, this.runner);",
      "return await this.pipeline.evaluate(tcc, this.runner, rebaseEditor);",
    ],
  ]);
  patch("src/handlers/before-agent-start.ts", [
    [
      'import { renderToolSurface } from "#src/exposure/tool-surface-prompt";',
      `import { renderToolSurface } from "#src/exposure/tool-surface-prompt";
import { REBASE_EDITOR_GUIDELINE } from "#src/access-intent/bash/git-invocation";`,
    ],
    [
      "      guidelinesByTool: registered.guidelinesByTool,",
      `      guidelinesByTool: new Map(registered.guidelinesByTool).set("bash", [
        ...(registered.guidelinesByTool.get("bash") ?? []), REBASE_EDITOR_GUIDELINE,
      ]),`,
    ],
  ]);
  patch("src/handlers/gates/tool-call-gate-pipeline.ts", [
    [
      'import { resolveBashCommandCheck, staticAllowExclusionOf } from "./bash-command";',
      `import { resolveBashCommandCheck, staticAllowExclusionOf } from "./bash-command";
import { isKeepRebaseMessageRequest } from "#src/access-intent/bash/git-invocation";
import type { RebaseEditorGate } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "    runner: GateRunner,\n  ): Promise<GateOutcome> {",
      "    runner: GateRunner,\n    rebaseEditor?: RebaseEditorGate,\n  ): Promise<GateOutcome> {",
    ],
    [
      "    const normalizer = this.inputs.getPathNormalizer();\n    const bashProgram = shell?.command",
      `    const normalizer = this.inputs.getPathNormalizer();
    // handleToolCall already activated the context. Bind from the same
    // normalizer and principal this pipeline will use for ordinary gates.
    if (rebaseEditor?.bindWorktree)
      rebaseEditor.worktree = rebaseEditor.bindWorktree(normalizer, tcc.cwd, tcc.agentName);
    // Check bounded policy reads before the ordinary resolver touches
    // the matched paths. An already failed exact request needs no parser.
    // Initial path denies can report on their ordinary surfaces. Before
    // an ask or approval the runner rechecks all target surfaces together.
    const preflight = rebaseEditor?.check(false);
    if (rebaseEditor && shell && typeof preflight === "string") {
      const check: PermissionCheckResult = {
        state: "deny", source: "bash", toolName: "bash", origin: "fail-closed", command: shell.command,
      };
      const descriptor = describeToolGate(tcc, check, new ToolPreviewFormatter(
        this.inputs.getToolPreviewLimits(), this.customFormatters,
      ), undefined, shell);
      descriptor.preCheck = check;
      descriptor.rebaseEditor = { gate: rebaseEditor, preflight };
      return runner.run(descriptor, tcc.agentName);
    }
    const bashProgram = shell?.command`,
    ],
    [
      `      () =>
        describeBashExternalDirectoryGate(
          tcc,
          bashProgram,
          this.resolver,
          normalizer,
        ),
      () => describeBashPathGate(tcc, bashProgram, this.resolver, normalizer),`,
      `      // The exact -C form has one target, which Git both reads and writes.
      // Gate the two directions separately so a read ask cannot grant a write,
      // and a serving parent receives the actual path and effect on each ask.
      ...(rebaseEditor?.worktree
        ? (["read", "write"] as const).flatMap(effect => {
            const { path, external } = rebaseEditor.worktree!;
            const candidate = { token: path.value(), path, effect: { effect, source: "managed-literal" as const } };
            const guardAsk = (gate: GateResult) => {
              if (gate && !("action" in gate)) gate.rebaseTarget = rebaseEditor;
              return gate;
            };
            return [
              () => external ? guardAsk(describeBashExternalDirectoryGate(tcc, bashProgram, this.resolver, normalizer, candidate)) : null,
              () => guardAsk(describeBashPathGate(tcc, bashProgram, this.resolver, normalizer, candidate)),
            ];
          })
        : [
            () => describeBashExternalDirectoryGate(tcc, bashProgram, this.resolver, normalizer),
            () => describeBashPathGate(tcc, bashProgram, this.resolver, normalizer),
          ]),`,
    ],
    [
      `        const toolCheck = privilegeFloor
          ? pickMostRestrictive([privilegeFloor, ordinaryToolCheck]) ?? ordinaryToolCheck
          : ordinaryToolCheck;`,
      `        const check = privilegeFloor
          ? pickMostRestrictive([privilegeFloor, ordinaryToolCheck]) ?? ordinaryToolCheck
          : ordinaryToolCheck;
        // Unlike a stripped assignment unit, this one-time ask names ALL
        // bytes that will run, in both the local and the forwarded prompt.
        const toolCheck = shell && (rebaseEditor || (check.state === "ask" && isKeepRebaseMessageRequest(forwardable)))
          ? { ...check, command: shell.command }
          : check;`,
    ],
    [
      "        toolDescriptor.preCheck = toolCheck;",
      `        toolDescriptor.preCheck = toolCheck;
        if (rebaseEditor && shell && tcc.toolName === "bash")
          toolDescriptor.rebaseEditor = { gate: rebaseEditor, preflight: rebaseEditor.check(false) };`,
    ],
  ]);
  for (const [gate, type, slice] of [
    ["bash-external-directory", "BashExternalPath", "externalAccesses"],
    ["bash-path", "BashPathRuleCandidate", "pathRuleCandidates"],
  ]) {
    patch(`src/handlers/gates/${gate}.ts`, [
      ["import type { BashProgram }", `import type { BashProgram, ${type} }`],
      [
        "  normalizer: PathNormalizer,\n): GateResult",
        `  normalizer: PathNormalizer,\n  worktree?: ${type},\n): GateResult`,
      ],
      [`= bashProgram.${slice}();`, `= worktree ? [worktree] : bashProgram.${slice}();`],
    ]);
  }
  patch("src/handlers/gates/descriptor.ts", [
    [
      'import type { DecisionSource } from "#src/authority/decision-source";',
      `import type { DecisionSource } from "#src/authority/decision-source";
import type { RebaseEditorGate } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "  preCheck?: PermissionCheckResult;",
      `  preCheck?: PermissionCheckResult;
  rebaseEditor?: { gate: RebaseEditorGate; preflight: string | true };
  rebaseTarget?: RebaseEditorGate;`,
    ],
    [
      "  const check = preResolvedCheckOf(gate);",
      `  if (gate.rebaseEditor && gate.rebaseEditor.preflight !== true) return true;
  const check = preResolvedCheckOf(gate);`,
    ],
  ]);
  patch("src/handlers/gates/runner.ts", [
    [
      'import type { AskEscalator } from "#src/authority/authorizer-selection";',
      `import type { AskEscalator } from "#src/authority/authorizer-selection";
import { beginRebaseHandoff, isRebaseEditorPolicyBlock, rebaseEditorDecider, type RebaseEditorFinish } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "    // 2. Session-hit fast path",
      `    // A fresh refusal is a policy decision, not a failed gate. Keep all
    // late refusals linked to this Bash gate's original request.
    const rebase = descriptor.rebaseEditor;
    const blockRebase = (reason: string, phase: string, reviewRecorded = false): GateOutcome => {
      if (!reviewRecorded) this.reporter.writeReviewLog("permission_request.blocked", {
        ...logContext, resolution: "policy_denied", decidedBy: rebaseEditorDecider,
        denialReason: reason, rebasePolicyPhase: phase,
      });
      this.emitDecision(requestId, buildDecisionEvent(descriptor.decision,
        rebaseEditorDecider, agentName, "deny", "policy_deny"));
      return { action: "block", reason };
    };
    const guarded = rebase?.gate ?? descriptor.rebaseTarget;
    const freshCheck = guarded?.check;
    if (typeof rebase?.preflight === "string") return blockRebase(rebase.preflight, "before_approval");
    if (check.state !== "deny") {
      const result = freshCheck?.();
      if (typeof result === "string") return blockRebase(result, "before_approval");
    }
    if (rebase && check.source === "session")
      return blockRebase("This rebase continuation requires a one-time decision.", "before_approval");
    let review: RebaseEditorFinish | undefined;
    let handoff: ReturnType<typeof beginRebaseHandoff> | undefined;
    const checkApproved = () => {
      try {
        const local = freshCheck?.() ?? true;
        return local === true ? handoff?.checkServing() ?? true : local;
      } catch { return "Cannot verify the admitted rebase approval."; }
    };
    const admitRebase = (publish: () => void): GateOutcome => {
      // The final static guard consumes this approval once. Until then the
      // user answer/yolo grant is not the terminal tool decision.
      rebase!.gate.finish = (result, phase) => {
        review?.(result, phase);
        handoff?.finish(result, phase);
        if (result === true) publish();
        else if (review) this.emitDecision(requestId, buildDecisionEvent(descriptor.decision,
          rebaseEditorDecider, agentName, "deny", "policy_deny"));
        else blockRebase(result, phase);
      };
      return { action: "allow" };
    };

    // 2. Session-hit fast path`,
    ],
    [
      '      this.reporter.writeReviewLog("permission_request.auto_approved", {',
      `      const publishYolo = () => {
      this.reporter.writeReviewLog("permission_request.auto_approved", {`,
    ],
    [
      'resolutionFor(decidedByYolo, { approved: true, forSession: false }),\n        ),\n      );\n      return { action: "allow" };',
      `resolutionFor(decidedByYolo, { approved: true, forSession: false }),
        ),
      );
      };
      if (rebase) return admitRebase(publishYolo);
      publishYolo();
      return { action: "allow" };`,
    ],
    [
      "        const decision = await this.prompter.escalate({",
      `        const commands = guarded?.commands;
        if (commands && guarded?.sessionId)
          handoff = beginRebaseHandoff(requestId, guarded.sessionId, agentName,
            commands.source, commands.command, descriptor.surface, guarded.check, guarded.worktree);
        try {
        return await this.prompter.escalate({`,
    ],
    [
      "        });\n        return decision;",
      `        }, freshCheck && {
          check: freshCheck,
          afterApproval: checkApproved,
          deferReview: record => { review = record; },
        });
        } catch (error) {
          handoff?.finish("The requesting gate could not verify the approval.", "child_gate");
          throw error;
        } finally {
          handoff?.unlink();
        }`,
    ],
    [
      "    // 5. Emit decision event\n    this.emitDecision(",
      `    // 5. Emit decision event (after the guard for rebase admissions).
    const publishDecision = () => this.emitDecision(`,
    ],
    [
      `        check,
        agentName,
        gateResult.action === "allow" ? "allow" : "deny",`,
      `        freshCheck && isRebaseEditorPolicyBlock(gateResult.decidedBy) ? rebaseEditorDecider : check,
        agentName,
        gateResult.action === "allow" ? "allow" : "deny",`,
    ],
    [
      "    // 6. Record session approval",
      `    if (gateResult.action === "allow" && handoff && guarded) {
      if (!rebase) {
        // The path gate has its own request and settles independently of Bash.
        // Recheck at its terminal boundary, not only when the reply arrives.
        const result = checkApproved();
        if (result !== true) {
          review?.(result, "child_gate");
          handoff.finish(result, "child_gate");
          return blockRebase(result, "child_gate", review !== undefined);
        }
      }
      guarded.servingChecks.push(handoff.checkServing);
    }
    if (rebase && gateResult.action === "allow") return admitRebase(publishDecision);
    if (gateResult.action === "block") handoff?.finish(gateResult.reason, "child_gate");
    else {
      review?.(true, "child_gate");
      handoff?.finish(true, "child_gate");
    }
    publishDecision();

    // 6. Record session approval`,
    ],
  ]);
  patch("src/authority/approval-escalator.ts", [
    [
      'import { join } from "node:path";',
      `import { join } from "node:path";
import { bindRebaseHandoffTarget } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      '    this.logger.review("forwarded_permission.request_created", {',
      `    if (!bindRebaseHandoffTarget(request.id, requesterSessionId, target.sessionId))
      return abandon("Cannot verify the serving target for this rebase approval");
    this.logger.review("forwarded_permission.request_created", {`,
    ],
  ]);
  patch("src/authority/authorizer-chain.ts", [
    [
      "  log: AuthorizerLog,\n): TerminalAuthorizer {\n  if (links.length === 0) {",
      `  log: AuthorizerLog,
  beforeAsk?: () => PermissionPromptDecision | undefined,
): TerminalAuthorizer {
  if (links.length === 0 && !beforeAsk) {`,
    ],
    [
      "      for (const link of links) {\n        const verdict",
      `      for (const link of links) {
        const refusal = beforeAsk?.();
        if (refusal) return refusal;
        const verdict`,
    ],
    [
      "      return terminal.authorize(details);",
      "      return beforeAsk?.() ?? terminal.authorize(details);",
    ],
  ]);
  patch("src/authority/authorizer-selection.ts", [
    [
      'import type { ExtensionContext } from "@earendil-works/pi-coding-agent";',
      `import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { rebaseEditorDecider, type RebaseEditorPrompt } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      'import type { PermissionPromptDecision } from "./permission-dialog";',
      'import { createDeniedPermissionDecision, type PermissionPromptDecision } from "./permission-dialog";',
    ],
    [
      "  escalate(details: PromptPermissionDetails): Promise<PermissionPromptDecision>;",
      "  escalate(details: PromptPermissionDetails, rebase?: RebaseEditorPrompt): Promise<PermissionPromptDecision>;",
    ],
    [
      "  escalate(\n    details: PromptPermissionDetails,\n  )",
      "  escalate(\n    details: PromptPermissionDetails,\n    rebase?: RebaseEditorPrompt,\n  )",
    ],
    [
      "      this.deps.getPermissionQuery(),\n      this.deps.logger,\n    );",
      `      this.deps.getPermissionQuery(),
      this.deps.logger,
      rebase && (() => {
        const result = rebase.check();
        if (result !== true) return { ...createDeniedPermissionDecision(result), decidedBy: rebaseEditorDecider };
      }),
    );`,
    ],
    [
      "return this.deps.prompter.prompt(chain, details);",
      "return this.deps.prompter.prompt(chain, details, rebase);",
    ],
  ]);
  patch("src/authority/permission-prompter.ts", [
    [
      'import type { TerminalAuthorizer } from "./authorizer";',
      `import type { TerminalAuthorizer } from "./authorizer";
import { isRebaseEditorPolicyBlock, rebaseEditorDecider, type RebaseEditorPrompt } from "#src/access-intent/bash/rebase-editor-recheck";
import { createDeniedPermissionDecision } from "./permission-dialog";`,
    ],
    [
      "    details: PromptPermissionDetails,\n  ): Promise<PermissionPromptDecision>;",
      "    details: PromptPermissionDetails,\n    rebase?: RebaseEditorPrompt,\n  ): Promise<PermissionPromptDecision>;",
    ],
    [
      "    details: PromptPermissionDetails,\n  ): Promise<PermissionPromptDecision> {",
      "    details: PromptPermissionDetails,\n    rebase?: RebaseEditorPrompt,\n  ): Promise<PermissionPromptDecision> {",
    ],
    [
      "    const decision = await authorizer.authorize(details);\n\n    this.writeReviewEntry(",
      `    const decision = await authorizer.authorize(details);
    // Local control, never passed to an authorizer or serialized on the wire.
    const blocked = (reason: string | undefined, phase: string, decidedBy: DecisionSource = rebaseEditorDecider) =>
      this.writeReviewEntry("permission_request.blocked", {
        ...details, resolution: "policy_denied", denialReason: reason,
        decidedBy, rebasePolicyPhase: phase,
      });
    const refusal = decision.approved ? (rebase?.afterApproval ?? rebase?.check)?.() : undefined;
    if (typeof refusal === "string") {
      blocked(refusal, "after_approval");
      return { ...createDeniedPermissionDecision(refusal), decidedBy: rebaseEditorDecider };
    }
    if (rebase && !decision.approved && isRebaseEditorPolicyBlock(decision.decidedBy)) {
      blocked(decision.denialReason, decision.decidedBy.kind === "forwarded" ? "serving_policy" : "before_approval", decision.decidedBy);
      return decision;
    }
    const publish = () => this.writeReviewEntry(`,
    ],
    [
      "    return decision;\n  }\n\n  // ── Private helpers",
      `    if (rebase?.deferReview && decision.approved) {
      rebase.deferReview((result, phase) => {
        if (result === true) publish();
        else blocked(result, phase);
      });
    } else publish();
    return decision;
  }

  // ── Private helpers`,
    ],
    ["      resolution?: string;", "      resolution?: string;\n      rebasePolicyPhase?: string;"],
    [
      "      resolution: details.resolution ?? null,",
      `      resolution: details.resolution ?? null,
      ...(details.rebasePolicyPhase ? { rebasePolicyPhase: details.rebasePolicyPhase } : {}),`,
    ],
  ]);
  patch("src/authority/forwarded-request-server.ts", [
    [
      'import { staticAllowExclusionOf } from "#src/handlers/gates/bash-command";',
      `import { staticAllowExclusionOf } from "#src/handlers/gates/bash-command";
import { isKeepRebaseMessageRequest, parseKeepRebaseMessage, rebaseBashSpellings } from "#src/access-intent/bash/git-invocation";
import { findRebaseHandoff, isRebaseEditorPolicyBlock, rebaseEditorDecider,
  type RebaseEditorCheck, type RebaseEditorFinish, type RebaseEditorPrompt, type RebaseHandoff, type RebaseWorktree } from "#src/access-intent/bash/rebase-editor-recheck";`,
    ],
    [
      "  resolve(intent: ForwardedAccessIntent): ServedCheck | Promise<ServedCheck>;",
      `  resolve(intent: ForwardedAccessIntent): ServedCheck | Promise<ServedCheck>;
  rebaseEditorCheck?(intent: ForwardedAccessIntent, handoff?: RebaseHandoff): RebaseEditorCheck | undefined;`,
    ],
    [
      '"checkPrivilegeBashRestriction" | "hasPrivilegeBashRestriction">>,',
      `"checkPrivilegeBashRestriction" | "hasPrivilegeBashRestriction" | "checkGitBashRestriction">>,
  recheckRebase?: (servingId: string, source: string, execution: string, agent: string, worktree?: RebaseWorktree) => string | true,`,
    ],
    [
      "    async resolve(intent) {",
      `    rebaseEditorCheck(intent, handoff) {
      if (!recheckRebase || (!handoff && !(intent.surface === "bash" &&
          isKeepRebaseMessageRequest(intent.requestedCommand)))) return;
      const servingId = handoff?.targetSessionId;
      const agent = handoff?.agentName;
      const unverifiable = () => "Cannot verify the live worker rebase approval handoff.";
      if (!handoff || !servingId || !agent || agent !== intent.principal.agentName ||
          handoff.surface !== intent.surface) return unverifiable;
      const { source, command, worktree } = handoff;
      const target = parseKeepRebaseMessage(source)?.worktree;
      if (intent.surface === "bash") {
        if (source !== intent.requestedCommand || intent.matchValues.length !== 1 ||
            command !== intent.matchValues[0]) return unverifiable;
      } else {
        const values = worktree?.path.matchValues();
        if (!values || values.length !== intent.matchValues.length ||
            !values.every((value, index) => value === intent.matchValues[index]) ||
            worktree?.path.boundaryValue() !== intent.boundaryValue) return unverifiable;
      }
      const caller = intent.requesterCwd;
      return () => {
        if (target && (!worktree || worktree.caller !== caller ||
            worktree.path.value() !== target || !worktree.stable()))
          return "Cannot verify the live worker cwd and explicit Git worktree.";
        // Reuse the private child binding, with freshly sampled policy of
        // the exact serving authority. The wire alone cannot supply this.
        return recheckRebase(servingId, source, command, agent, worktree);
      };
    },
    async resolve(intent) {`,
    ],
    [
      "      const check = privilege ? pickMostRestrictive([privilege, ordinary]) ?? ordinary : ordinary;",
      `      const source = intent.requestedCommand;
      const rebaseRestrictions = source !== undefined && isKeepRebaseMessageRequest(source)
        ? rebaseBashSpellings(source, intent.matchValues).flatMap(command => {
            const check = resolver.checkGitBashRestriction?.(command, intent.principal.agentName);
            return check ? [check] : [];
          })
        : [];
      const check = pickMostRestrictive([...(privilege ? [privilege] : []), ordinary, ...rebaseRestrictions]) ?? ordinary;`,
    ],
    [
      "  details: PromptPermissionDetails,\n  decision: PermissionPromptDecision,\n): PermissionDecisionEvent {",
      "  details: PromptPermissionDetails,\n  decision: PermissionPromptDecision,\n  rebase: boolean,\n): PermissionDecisionEvent {",
    ],
    [
      "    origin: null,\n    matchedPattern: null,\n    forwarding: details.forwarding ?? null,",
      `    origin: rebase && isRebaseEditorPolicyBlock(decision.decidedBy) ? rebaseEditorDecider.origin : null,
    matchedPattern: null,
    forwarding: details.forwarding ?? null,`,
    ],
    [
      "    const decision = await this.resolveDecision(\n      request,\n      forwardedPermissionLogDetails,\n    );",
      `    const handoff = findRebaseHandoff(request.id, request.requesterSessionId, currentSessionId);
    const decision = await this.resolveDecision(request, forwardedPermissionLogDetails, handoff);`,
    ],
    [
      "      this.applyGrantScope(request, decision, forwardedPermissionLogDetails),",
      "      this.applyGrantScope(request, decision, forwardedPermissionLogDetails, handoff),\n      handoff,",
    ],
    [
      "    logDetails: Record<string, unknown>,\n  ): PermissionPromptDecision {\n    if (decision.state",
      "    logDetails: Record<string, unknown>,\n    handoff?: RebaseHandoff,\n  ): PermissionPromptDecision {\n    if (decision.state",
    ],
    [
      `    if (request.sessionApproval) {
      const { grants } = request.sessionApproval;
      const approval = SessionApproval.forGrants(grants).atWidth(
        decision.sessionGrantWidth ?? "proven",
      );
      this.recorder.recordSessionApproval(approval);
      this.logger.review("forwarded_permission.session_recorded", {
        ...logDetails,
        grants: approval.grants,
      });
    }`,
      `    if (request.sessionApproval) {
      const { grants } = request.sessionApproval;
      const record = () => {
        const approval = SessionApproval.forGrants(grants).atWidth(decision.sessionGrantWidth ?? "proven");
        this.recorder.recordSessionApproval(approval);
        this.logger.review("forwarded_permission.session_recorded", { ...logDetails, grants: approval.grants });
      };
      if (handoff) handoff.onFinish(result => { if (result === true) record(); });
      else record();
    }`,
    ],
    [
      "    decision: PermissionPromptDecision,\n  ): void {\n    const responsePath",
      "    decision: PermissionPromptDecision,\n    handoff?: ReturnType<typeof findRebaseHandoff>,\n  ): void {\n    const responsePath",
    ],
    [
      `    this.logger.review(
      decision.approved
        ? "forwarded_permission.approved"`,
      `    const publishForwarded = (terminal: PermissionPromptDecision) => this.logger.review(
      terminal.approved
        ? "forwarded_permission.approved"`,
    ],
    [
      `        resolution: decision.state,
        denialReason: decision.denialReason ?? null,
        decidedBy: decision.decidedBy,
      },
    );
    try {`,
      `        resolution: terminal.state,
        denialReason: terminal.denialReason ?? null,
        decidedBy: terminal.decidedBy,
      },
    );
    if (handoff && decision.approved) {
      const affirmative = decision;
      handoff.onFinish(result => publishForwarded(result === true ? affirmative
        : { ...createDeniedPermissionDecision(result), decidedBy: rebaseEditorDecider }));
      if (!handoff.active()) {
        const reason = "The requesting gate is no longer waiting for this approval.";
        handoff.finish(reason, "child_gate");
        decision = { ...createDeniedPermissionDecision(reason), decidedBy: rebaseEditorDecider };
      }
    } else publishForwarded(decision);
    try {`,
    ],
    [
      "      } satisfies ForwardedPermissionResponse);\n    } catch (error) {",
      `      } satisfies ForwardedPermissionResponse);
      if (decision.approved && handoff?.active() && request.accessIntent)
        handoff.servingCheck = this.policy.rebaseEditorCheck?.(request.accessIntent, handoff);
    } catch (error) {
      if (handoff) {
        handoff.finish("The serving permission response could not be recorded.", "child_gate");
        safeDeleteFile(this.logger, requestPath, location.label + " forwarded permission request");
      }`,
    ],
    [
      "    logDetails: Record<string, unknown>,\n  ): Promise<PermissionPromptDecision> {",
      "    logDetails: Record<string, unknown>,\n    handoff?: ReturnType<typeof findRebaseHandoff>,\n  ): Promise<PermissionPromptDecision> {",
    ],
    [
      "    const check = await this.policy.resolve(request.accessIntent);",
      `    const recheck = this.policy.rebaseEditorCheck?.(request.accessIntent, handoff);
    const unavailable = "Cannot verify the live worker rebase approval handoff.";
    const checkApproval = recheck && (() => handoff?.active() ? recheck() : unavailable);
    const beforeAsk = checkApproval && (() => {
      // At the actual serving ask boundary, also sample the requester's
      // live local and static denies. The worker rechecks again on receipt.
      if (!handoff?.active()) return unavailable;
      try {
        const local = handoff.requesterCheck();
        return local === true ? checkApproval() : local;
      } catch { return unavailable; }
    });
    const preflight = beforeAsk?.();
    if (typeof preflight === "string")
      return { ...createDeniedPermissionDecision(preflight), decidedBy: rebaseEditorDecider };
    const check = await this.policy.resolve(request.accessIntent);
    // Resolution can await shell inspection; do not prompt or auto-approve
    // a newly denied explicit target after that gap.
    const refusal = handoff?.worktree && beforeAsk?.();
    if (typeof refusal === "string")
      return { ...createDeniedPermissionDecision(refusal), decidedBy: rebaseEditorDecider };`,
    ],
    [
      '      this.logger.review(\n        approved\n          ? "forwarded_permission.auto_approved"',
      '      const publishAutomatic = (allowed: boolean) => this.logger.review(\n        allowed\n          ? "forwarded_permission.auto_approved"',
    ],
    [
      "        { ...logDetails, decidedBy },\n      );\n      // A deny-with-reason",
      `        { ...logDetails, decidedBy: approved && !allowed ? rebaseEditorDecider : decidedBy },
      );
      if (handoff && approved) handoff.onFinish(result => publishAutomatic(result === true));
      else publishAutomatic(approved);
      // A deny-with-reason`,
    ],
    [
      "    const escalated = await this.escalateAsk(details);",
      `    let review: RebaseEditorFinish | undefined;
    const rebase = beforeAsk && handoff ? {
      check: beforeAsk,
      afterApproval: checkApproval,
      deferReview: (record: RebaseEditorFinish) => { review = record; },
    } : undefined;
    const escalated = await this.escalateAsk(details, rebase);`,
    ],
    [
      "    this.broadcaster.emitDecision(buildServedDecisionEvent(details, decision));",
      `    const publish = (terminal: PermissionPromptDecision) =>
      this.broadcaster.emitDecision(buildServedDecisionEvent(details, terminal, checkApproval !== undefined));
    if (rebase && handoff && decision.approved) {
      handoff.onFinish((result, phase) => {
        review?.(result, phase);
        publish(result === true ? decision
          : { ...createDeniedPermissionDecision(result), decidedBy: rebaseEditorDecider });
      });
    } else publish(decision);`,
    ],
    [
      "    details: PromptPermissionDetails,\n  ): Promise<PermissionPromptDecision> {\n    try {\n      return await this.escalator.escalate(details);",
      `    details: PromptPermissionDetails,
    rebase?: RebaseEditorPrompt,
  ): Promise<PermissionPromptDecision> {
    try {
      return await this.escalator.escalate(details, rebase);`,
    ],
  ]);
}
