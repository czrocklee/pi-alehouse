// The pinned SDK validator (pi-schema + coercion) must preserve the
// orchestration tools' closed schemas and constraints before any admission/callback.
// Reads installed SDK package metadata only; no session, provider, credentials,
// network or filesystem tool IO is used.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { piVersion } from "../../support/pi-baseline.mjs";
import { createStewardOwnerTools, fixtureRoles } from "../../support/owner-tools-fixture.mjs";
import { createCommunicationTools } from "../../../dist/packages/hearth/tools/communication-tools.js";
import { bindParentToolContext } from "../../../dist/packages/hearth/tools/parent-tool-context.js";
import { PARENT_TEXT_LIMITS } from "../../../dist/packages/hearth/tools/argument-limits.js";

const sdkEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const sdkRequire = createRequire(sdkEntry);
const corePackageURL = pathToFileURL(
  sdkRequire.resolve("@earendil-works/pi-agent-core/package.json"),
);
const corePackage = JSON.parse(readFileSync(corePackageURL, "utf8"));
assert.equal(corePackage.name, "@earendil-works/pi-agent-core");
assert.equal(corePackage.version, piVersion);
assert.equal(
  corePackage.exports["."].import,
  "./dist/index.js",
  "review a changed pinned SDK ESM entry",
);
const { runToolCall } = await import(new URL(corePackage.exports["."].import, corePackageURL));
const { wrapToolDefinitions } = await import(
  new URL("core/tools/tool-definition-wrapper.js", sdkEntry)
);
const sdkVersion = JSON.parse(readFileSync(new URL("../package.json", sdkEntry), "utf8")).version;
assert.equal(sdkVersion, piVersion);

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
let callId = 0;
async function invoke(definition, args, context = {}, hooks = {}) {
  const id = `schema-${++callId}`;
  const toolCall = { type: "toolCall", id, name: definition.name, arguments: args };
  const assistantMessage = {
    role: "assistant",
    api: "fixture",
    provider: "fixture",
    model: "controlled",
    content: [toolCall],
    stopReason: "toolUse",
    usage,
    timestamp: 0,
  };
  const tools = wrapToolDefinitions([definition], () => context);
  return runToolCall(toolCall, {
    tools,
    assistantMessage,
    context: { messages: [assistantMessage], tools, ...context },
    ...hooks,
  });
}

function ownerToolFixture({ publish, roles = fixtureRoles() } = {}) {
  const ownerId = randomUUID(),
    generation = randomUUID();
  const manager = { getSessionId: () => ownerId },
    registry = {};
  let admissionEffects = 0;
  const actionEffects = { lookup: 0, delivery: 0, answer: 0, publication: 0 };
  const publisher = Object.freeze({
    publishModelResult(_request, { validate }) {
      actionEffects.publication++;
      if (!publish) throw new Error("invalid text reached publication");
      validate();
      return publish();
    },
  });
  const controller = {
    identity: { owner_id: ownerId, generation },
    assertEffectAllowed() {},
    validateObservationEntry: (read) => read(),
    bindModelCommunication: () => publisher,
    findAgent() {
      actionEffects.lookup++;
      return { agent_id: "fixture-agent", run_id: "fixture-run" };
    },
    send() {
      actionEffects.delivery++;
      throw new Error("invalid text reached send");
    },
    answer() {
      actionEffects.answer++;
      throw new Error("invalid text reached answer");
    },
    submitPrepared() {
      admissionEffects++;
      throw new Error("invalid parameters reached admission");
    },
  };
  const context = { sessionManager: manager, modelRegistry: registry, cwd: "/fixture" };
  const tools = createStewardOwnerTools({
    controller,
    context,
    roles: roles,
    route: () => {
      throw new Error("schema test must not resolve routing");
    },
  });
  return {
    tools,
    get admissionEffects() {
      return admissionEffects;
    },
    actionEffects,
    controller,
    manager,
    registry,
    context,
  };
}

const spawnArgs = (rest = {}) => ({
  agent: "otter",
  prompt: "Check the local change",
  label: "Check the local change",
  role: "worker",
  reasoning_difficulty: 3,
  ...rest,
});
const isToolError = (result) => assert.equal(result.isError, true);

test("real SDK validates parent TypeBox enum schemas as the same closed wire enums", async () => {
  const fixture = ownerToolFixture();
  const spawn = fixture.tools.find((tool) => tool.name === "agent_spawn");
  const wait = fixture.tools.find((tool) => tool.name === "agent_wait");
  assert(spawn && wait);
  const { description: _roleDescription, ...roleSchema } = spawn.parameters.properties.role;
  assert.deepEqual(roleSchema, { type: "string", enum: ["worker", "scout"] });
  assert.deepEqual(wait.parameters.properties.mode, {
    type: "string",
    enum: ["all", "any"],
    default: "all",
    description:
      "all (default): every selected task ends; any: one ends. Other events may return earlier.",
  });
  assert.equal(spawn.parameters.additionalProperties, false);
  const prepared = spawn.prepareArguments(spawnArgs());
  assert.equal(prepared.role, "worker", "the TypeBox Check layer accepts its local enum values");
  assert.equal(spawn.prepareArguments(spawnArgs({ role: "scout" })).role, "scout");
  assert.equal(fixture.admissionEffects, 0);

  // Bypass only the orchestration prepareArguments layer to exercise the actual
  // SDK's pi-schema validator directly against the project's registered schema.
  // The SDK coerces a valid numeric string; schema-invalid values never call
  // execute. The production adapter still performs its stricter raw-input check.
  const captured = [];
  const schemaProbe = {
    name: spawn.name,
    label: spawn.label,
    description: spawn.description,
    parameters: spawn.parameters,
    async execute(_id, args) {
      captured.push(args);
      return { content: [{ type: "text", text: "validated" }], details: undefined };
    },
  };
  const valid = await invoke(schemaProbe, spawnArgs({ reasoning_difficulty: "3" }));
  assert.equal(valid.isError, false);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].reasoning_difficulty, 3);
  const dependent = spawnArgs({ role: "scout", after: ["sparrow"] });
  assert.deepEqual(spawn.prepareArguments(dependent).after, ["sparrow"]);
  assert.equal((await invoke(schemaProbe, dependent)).isError, false);
  assert.deepEqual(captured[1].after, ["sparrow"]);
  assert.equal(captured.length, 2);
  const unknownObject = spawnArgs({ role: "scout", extra_field: { agent: "robin" } });
  for (const args of [
    unknownObject,
    spawnArgs({ role: "editor" }),
    spawnArgs({ role: "researcher" }),
    spawnArgs({ extra: true }),
    spawnArgs({ prompt: "" }),
    { ...dependent, after: [] },
    { ...dependent, after: ["Not A Name"] },
    { ...dependent, after: ["a", "b", "c", "d", "e"] },
  ]) {
    isToolError(await invoke(schemaProbe, args));
    assert.equal(captured.length, 2, "invalid model arguments cannot reach tool execution");
  }

  // The real adapter's TypeBox Check runs before SDK coercion. Fractional or
  // string difficulty must not turn into admitted work even though pi-schema's
  // generic integer coercion can normalize such values.
  const rawInputContext = {
    sessionManager: fixture.manager,
    modelRegistry: fixture.registry,
    cwd: fixture.context.cwd,
  };
  let hooks = 0;
  isToolError(
    await invoke(spawn, unknownObject, rawInputContext, {
      beforeToolCall() {
        hooks++;
      },
    }),
  );
  assert.equal(hooks, 0, "raw rejection precedes host hooks");
  const injected = await invoke(spawn, spawnArgs({ role: "scout" }), rawInputContext, {
    beforeToolCall({ args }) {
      hooks++;
      args.extra_field = unknownObject.extra_field;
    },
  });
  assert.equal(hooks, 1);
  isToolError(injected);
  assert.equal(JSON.parse(injected.result.content[0].text).error.code, "INVALID_PARAMETERS");
  for (const args of [
    spawnArgs({ reasoning_difficulty: 3.5 }),
    spawnArgs({ reasoning_difficulty: "3" }),
    spawnArgs({ extra: "shared" }),
    spawnArgs({ extra: null }),
    // The local TypeBox-backed enums must also close the raw TypeBox Check.
    spawnArgs({ role: "editor" }),
    spawnArgs({ role: "researcher" }),
  ]) {
    isToolError(await invoke(spawn, args, rawInputContext));
  }
  // Role/difficulty precedence is unchanged by the field-specific schema
  // diagnostics: these remain their own errors, not generic parameter failures.
  const errorCode = (response) => JSON.parse(response.result.content[0].text).error.code;
  assert.deepEqual(fixture.actionEffects, { lookup: 0, delivery: 0, answer: 0, publication: 0 });
  assert.equal(
    errorCode(await invoke(spawn, spawnArgs({ role: "editor" }), rawInputContext)),
    "INVALID_ROLE",
  );
  assert.equal(
    errorCode(await invoke(spawn, spawnArgs({ reasoning_difficulty: 3.5 }), rawInputContext)),
    "INVALID_DIFFICULTY",
  );
  assert.equal(fixture.admissionEffects, 0, "raw type/bound failures have no admission effects");
});

test("real SDK accepts an authored reader role, rejects unconfigured roles, and rechecks after hooks", async () => {
  const fixture = ownerToolFixture({ roles: { reader: fixtureRoles().scout } });
  const spawn = fixture.tools.find((tool) => tool.name === "agent_spawn");
  let hooks = 0;
  for (const role of ["worker", "scout", "constructor", "reader"]) {
    const result = await invoke(spawn, spawnArgs({ role }), fixture.context, {
      beforeToolCall({ args }) {
        hooks++;
        args.role = "worker";
      },
    });
    isToolError(result);
    const error = JSON.parse(result.result.content[0].text).error;
    assert.deepEqual(error, {
      code: "INVALID_ROLE",
      parameter: "role",
      allowed: ["reader"],
    });
    assert.equal(hooks, role === "reader" ? 1 : 0);
  }
  assert.equal(fixture.admissionEffects, 0);
});

test("real SDK requires short spawn/run titles and raw checks enforce UTF-16 bounds", async () => {
  const fixture = ownerToolFixture();
  for (const [name, args] of [
    ["agent_spawn", spawnArgs()],
    [
      "agent_run",
      {
        agent: "otter",
        continues: "Earlier inspection",
        prompt: "Follow up",
        label: "Follow up on inspection",
      },
    ],
  ]) {
    const tool = fixture.tools.find((value) => value.name === name);
    assert(tool.parameters.required.includes("label"));
    assert.equal(tool.parameters.properties.label.maxLength, 72);
    let executions = 0;
    const schemaProbe = {
      name,
      label: tool.label,
      description: tool.description,
      parameters: tool.parameters,
      async execute(_id, input) {
        executions++;
        assert.equal(input.label, args.label);
        return { content: [{ type: "text", text: "validated" }], details: undefined };
      },
    };
    const { label: _label, ...missing } = args;
    for (const invalid of [
      missing,
      ...["", " ", "x".repeat(73)].map((label) => ({ ...args, label })),
    ]) {
      isToolError(await invoke(schemaProbe, invalid));
      isToolError(await invoke(tool, invalid, fixture.context));
    }
    assert.equal(executions, 0, "invalid titles cannot reach SDK tool execution");
    for (const label of ["x", "界".repeat(72), "🚀".repeat(36)]) {
      args.label = label;
      assert.equal((await invoke(schemaProbe, args)).isError, false);
      assert.equal(tool.prepareArguments(args).label, label);
    }
    const overlong = { ...args, label: "🚀".repeat(37) };
    assert.throws(() => tool.prepareArguments(overlong));
    isToolError(await invoke(tool, overlong, fixture.context));
  }
  assert.equal(fixture.admissionEffects, 0, "invalid titles never reach admission");
});

test("real SDK parent preparation and post-hook execution enforce every UTF-16 text boundary", async () => {
  const fixture = ownerToolFixture();
  const bound = bindParentToolContext(fixture.controller, { context: fixture.context });
  const followup = {
    agent: "otter",
    continues: "Earlier inspection",
    prompt: "Follow up",
    label: "Follow up",
  };
  const cases = [
    ["agent_spawn", spawnArgs(), "label", PARENT_TEXT_LIMITS.label],
    ["agent_run", followup, "label", PARENT_TEXT_LIMITS.label],
    ["agent_spawn", spawnArgs(), "prompt", PARENT_TEXT_LIMITS.prompt],
    ["agent_run", followup, "prompt", PARENT_TEXT_LIMITS.prompt],
    ["agent_run", followup, "continues", PARENT_TEXT_LIMITS.continues],
    ["agent_send", { agent: "otter", message: "Steer" }, "message", PARENT_TEXT_LIMITS.message],
    [
      "agent_answer",
      { agent: "otter", question_id: `q_${"a".repeat(32)}`, answer: "yes" },
      "answer",
      PARENT_TEXT_LIMITS.answer,
    ],
    ["agent_read", { agent: "otter", cursor: "cursor" }, "cursor", PARENT_TEXT_LIMITS.cursor],
  ];
  const mutate = (args, path, value) => {
    if (value === undefined) delete args[path];
    else args[path] = value;
    return args;
  };
  const set = (args, path, value) => mutate(structuredClone(args), path, value);
  const textAt = (token, size) =>
    token.repeat(Math.floor(size / token.length)) + "x".repeat(size % token.length);
  const failure = (response, path, limit, missing = false) => {
    isToolError(response);
    const detail = JSON.parse(response.result.content[0].text).error;
    assert.equal(detail.code, "INVALID_PARAMETERS");
    assert.equal(detail.parameter, path);
    assert.equal(Object.hasOwn(detail, "path"), false);
    assert.match(detail.resolution, new RegExp(`${limit} characters`));
    if (path === "label")
      assert.match(
        detail.resolution,
        missing ? /label is required.*nonblank task title/ : /label must be a nonblank task title/,
      );
  };
  for (const [name, args, path, limit] of cases) {
    const tool = fixture.tools.find((value) => value.name === name);
    let executions = 0;
    // Same production binding/schema, with an action probe instead of Owner IO.
    const probe = bound.define(name, tool.description, tool.parameters, (input) => {
      executions++;
      assert.deepEqual(input, expected);
      return { content: [{ type: "text", text: "validated" }], details: undefined };
    });
    let expected;
    for (const token of ["a", "🚀", "e\u0301", "👩‍💻"]) {
      expected = set(args, path, textAt(token, limit));
      assert.equal((await invoke(probe, expected, fixture.context)).isError, false);
      // Direct execution independently repeats the same raw check.
      await probe.execute("boundary-direct", expected, undefined, undefined, fixture.context);
      const overlong = textAt(token, limit + 1);
      failure(await invoke(tool, set(args, path, overlong), fixture.context), path, limit);
      let hookCalls = 0;
      failure(
        await invoke(tool, args, fixture.context, {
          beforeToolCall({ args: validated }) {
            hookCalls++;
            mutate(validated, path, overlong);
          },
        }),
        path,
        limit,
      );
      assert.equal(hookCalls, 1, "valid arguments reached the real SDK hook before mutation");
    }
    assert.equal(executions, 8, "exact maximum reaches action on real SDK and direct routes");
    for (const value of [undefined, null, 12, "", " \n\t"]) {
      if (name === "agent_read" && value === undefined) continue;
      failure(
        await invoke(tool, set(args, path, value), fixture.context),
        path,
        limit,
        value === undefined,
      );
      failure(
        await invoke(tool, args, fixture.context, {
          beforeToolCall({ args: validated }) {
            mutate(validated, path, value);
          },
        }),
        path,
        limit,
        value === undefined,
      );
    }
  }
  assert.equal(fixture.admissionEffects, 0);
  assert.deepEqual(fixture.actionEffects, { lookup: 0, delivery: 0, answer: 0, publication: 0 });
});

test("real SDK accepts only a raw agent_run max_turns integer and forwards that override", async () => {
  const fixture = ownerToolFixture({
    publish: async () => ({
      content: [{ type: "text", text: "observed" }],
      details: undefined,
    }),
  });
  const spawn = fixture.tools.find((tool) => tool.name === "agent_spawn");
  const run = fixture.tools.find((tool) => tool.name === "agent_run");
  assert(spawn && run);
  assert.equal(run.parameters.additionalProperties, false);
  assert.equal(Object.keys(run.parameters.properties).at(-1), "max_turns");
  assert.equal(run.parameters.required.includes("max_turns"), false);
  assert.equal(run.parameters.properties.max_turns.type, "integer");
  assert.equal(run.parameters.properties.max_turns.minimum, 1);
  assert.equal(run.parameters.properties.max_turns.maximum, 10000);
  const followup = () => ({
    agent: "otter",
    continues: "Earlier inspection",
    prompt: "Follow up",
    label: "Follow up",
  });
  // The raw Check reports the public field and the exact violated direction
  // instead of the old generic schema diagnostic; no raw value is echoed.
  const parameterError = (result, expected) => {
    isToolError(result);
    const detail = JSON.parse(result.result.content[0].text).error;
    assert.equal(detail.code, "INVALID_PARAMETERS");
    assert.equal(detail.parameter, "max_turns");
    assert.match(detail.resolution, expected);
  };
  // The probe uses the registered schema without prepareArguments, so it shows
  // what pi-schema itself rejects. Production rejection is the raw check below.
  const captured = [];
  const schemaProbe = {
    name: run.name,
    label: run.label,
    description: run.description,
    parameters: run.parameters,
    async execute(_id, args) {
      captured.push(structuredClone(args));
      return { content: [{ type: "text", text: "validated" }], details: undefined };
    },
  };
  assert.equal(schemaProbe.parameters, run.parameters);
  for (const max_turns of [1, 10000]) {
    assert.equal((await invoke(schemaProbe, { ...followup(), max_turns })).isError, false);
    assert.equal(captured.at(-1).max_turns, max_turns);
  }
  assert.equal((await invoke(schemaProbe, followup())).isError, false);
  assert.equal(Object.hasOwn(captured.at(-1), "max_turns"), false);
  for (const max_turns of [0, -1, 10001]) {
    isToolError(await invoke(schemaProbe, { ...followup(), max_turns }));
    assert.equal(captured.length, 3, "schema-invalid turn limits never reach the probe");
  }

  // prepareArguments runs before pi-schema coercion, including after a hook mutates
  // a value the SDK already accepted.
  const invalid = [0, -1, 10001, 1.5, "256", null, NaN, Infinity];
  for (const max_turns of invalid) {
    const expected =
      max_turns === 10001
        ? /at most 10000/
        : max_turns === 0 || max_turns === -1
          ? /at least 1/
          : /must be an integer/;
    parameterError(await invoke(spawn, spawnArgs({ max_turns }), fixture.context), expected);
    parameterError(await invoke(run, { ...followup(), max_turns }, fixture.context), expected);
    let hooks = 0;
    parameterError(
      await invoke(run, followup(), fixture.context, {
        beforeToolCall({ args }) {
          hooks++;
          args.max_turns = max_turns;
        },
      }),
      expected,
    );
    parameterError(
      await invoke(spawn, spawnArgs(), fixture.context, {
        beforeToolCall({ args }) {
          hooks++;
          args.max_turns = max_turns;
        },
      }),
      expected,
    );
    assert.equal(hooks, 2);
  }
  assert.equal(fixture.admissionEffects, 0);
  assert.deepEqual(fixture.actionEffects, {
    lookup: 0,
    delivery: 0,
    answer: 0,
    publication: 0,
  });

  const forwarded = [];
  fixture.controller.view = () => ({ status: "completed", has_question: false });
  fixture.controller.submitPrepared = (_id, submission, prepare) => {
    forwarded.push(prepare(submission));
    return { run_id: "accepted-run" };
  };
  for (const max_turns of [1, 10000, undefined]) {
    const args = followup();
    if (max_turns !== undefined) args.max_turns = max_turns;
    assert.equal((await invoke(run, args, fixture.context)).isError, false);
    const request = forwarded.at(-1);
    assert.equal(request.resume, "fixture-agent");
    assert.equal(request.prompt, args.prompt);
    assert.equal(request.description, args.label);
    assert.equal(Object.hasOwn(request, "continues"), false);
    assert.equal(Object.hasOwn(request, "config"), false);
    if (max_turns === undefined) assert.equal(Object.hasOwn(request, "max_turns"), false);
    else assert.equal(request.max_turns, max_turns);
  }
  assert.equal(fixture.admissionEffects, 0);
  assert.equal(fixture.actionEffects.lookup > 0, true);
  assert.equal(fixture.actionEffects.delivery, 0);
  assert.equal(fixture.actionEffects.answer, 0);
  assert.equal(fixture.actionEffects.publication, 3);
});

test("real SDK rejects undeclared and missing fields before any action", async () => {
  const fixture = ownerToolFixture();
  const bound = bindParentToolContext(fixture.controller, { context: fixture.context });
  const followup = () => ({
    agent: "otter",
    continues: "Earlier inspection",
    prompt: "Follow up",
    label: "Follow up",
  });
  const detailOf = (response) => {
    isToolError(response);
    return JSON.parse(response.result.content[0].text).error;
  };
  const thrownDetail = (read) => {
    try {
      read();
    } catch (error) {
      return JSON.parse(error.message).error;
    }
    assert.fail("expected a thrown parameter error");
  };
  const assertDetail = (detail, expected) => {
    assert.equal(detail.code, expected.code);
    assert.equal(detail.parameter, expected.parameter);
    assert.equal(typeof detail.resolution, "string");
    assert(detail.resolution.length <= 512, "resolutions stay bounded");
    for (const pattern of [expected.resolution].flat()) assert.match(detail.resolution, pattern);
    // Raw values and unknown property names never cross the error boundary.
    for (const absent of expected.absent ?? []) assert.doesNotMatch(JSON.stringify(detail), absent);
  };
  for (const name of ["agent_spawn", "agent_run"]) {
    const tool = fixture.tools.find((value) => value.name === name);
    const args = (rest = {}) =>
      name === "agent_spawn" ? spawnArgs(rest) : { ...followup(), ...rest };
    const executions = [];
    // Same production schema and raw checks, with an action probe instead of Owner IO.
    const probe = bound.define(name, tool.description, tool.parameters, (input) => {
      executions.push(structuredClone(input));
      return { content: [{ type: "text", text: "validated" }], details: undefined };
    });
    assert.equal((await invoke(probe, args(), fixture.context)).isError, false);
    assert.equal(executions.length, 1);
    // An undeclared field fails at preparation and again after a mutating SDK
    // hook, without echoing its name or value.
    const undeclared = {
      code: "INVALID_PARAMETERS",
      parameter: undefined,
      resolution: [/undeclared field/],
      absent: [/private_field|private\.txt/],
    };
    for (const extra of [
      { private_field: "private.txt" },
      { private_field: { paths: ["private.txt"] } },
    ]) {
      const input = args(extra);
      assertDetail(
        thrownDetail(() => tool.prepareArguments(input)),
        undeclared,
      );
      assertDetail(detailOf(await invoke(tool, input, fixture.context)), undeclared);
      let hookCalls = 0;
      assertDetail(
        detailOf(
          await invoke(probe, args(), fixture.context, {
            beforeToolCall({ args: validated }) {
              hookCalls++;
              Object.assign(validated, structuredClone(extra));
            },
          }),
        ),
        undeclared,
      );
      assert.equal(hookCalls, 1, "the valid arguments reached the real SDK hook");
      assert.equal(executions.length, 1, "an undeclared hook field reaches no action");
    }
    // Required fields name the missing known field, not the whole schema.
    const missingAgent = name === "agent_spawn" ? spawnArgs() : followup();
    delete missingAgent.agent;
    const required = {
      code: "INVALID_PARAMETERS",
      parameter: "agent",
      resolution: [/agent/, /required/i],
    };
    assertDetail(
      thrownDetail(() => tool.prepareArguments(missingAgent)),
      required,
    );
    assertDetail(detailOf(await invoke(tool, missingAgent, fixture.context)), required);
  }
  // Root structural failures stay generic: no invented field or raw value.
  const run = fixture.tools.find((tool) => tool.name === "agent_run");
  for (const raw of [null, [], "not an object", 12]) {
    const detail = detailOf(await invoke(run, raw, fixture.context));
    assert.equal(detail.code, "INVALID_PARAMETERS");
    assert.equal(detail.parameter, undefined);
    assert.match(detail.resolution, /do not match this tool's schema/);
  }
  const extraDetail = thrownDetail(() =>
    fixture.tools
      .find((tool) => tool.name === "agent_spawn")
      .prepareArguments(spawnArgs({ extra_field: "raw-value" })),
  );
  assert.equal(extraDetail.code, "INVALID_PARAMETERS");
  assert.equal(extraDetail.parameter, undefined);
  assert.match(extraDetail.resolution, /undeclared field/);
  assert.doesNotMatch(JSON.stringify(extraDetail), /extra_field|raw-value/);
  assert.equal(fixture.admissionEffects, 0, "invalid arguments never reach admission");
  assert.deepEqual(fixture.actionEffects, {
    lookup: 0,
    delivery: 0,
    answer: 0,
    publication: 0,
  });
});

test("real SDK rejects combining question_id tokens with copy-token guidance", async () => {
  const fixture = ownerToolFixture();
  const answer = fixture.tools.find((tool) => tool.name === "agent_answer");
  assert(answer);
  const validId = `q_${"a".repeat(32)}`;
  // 34 UTF-16 units but only 18 approximate graphemes: TypeBox minLength fails
  // even though the raw length is not short. The diagnostic must not claim the
  // token is under 34 UTF-16 units; it must ask for the exact pending token.
  const combiningId = `q_${"a\u0301".repeat(16)}`;
  assert.equal(combiningId.length, 34);
  const answerArgs = (question_id) => ({ agent: "otter", question_id, answer: "yes" });
  const detailOf = (response) => {
    isToolError(response);
    return JSON.parse(response.result.content[0].text).error;
  };
  const thrownDetail = (read) => {
    try {
      read();
    } catch (error) {
      return JSON.parse(error.message).error;
    }
    assert.fail("expected a thrown parameter error");
  };
  const guidance = (detail, parameter) => {
    assert.equal(detail.code, "INVALID_PARAMETERS");
    assert.equal(detail.parameter, parameter);
    for (const fact of [/(copy|exact)/i, /(wait|read)/i, /token/i, /q_/, /32/, /(hex|lowercase)/i])
      assert.match(detail.resolution, fact);
    assert.doesNotMatch(detail.resolution, /at least 34/i);
    assert(!JSON.stringify(detail).includes(combiningId), "the raw token is never echoed");
  };

  guidance(
    thrownDetail(() => answer.prepareArguments(answerArgs(combiningId))),
    "question_id",
  );
  guidance(detailOf(await invoke(answer, answerArgs(combiningId), fixture.context)), "question_id");

  // Hooks run after preparation: a valid token mutated into the combining one
  // must be rejected again before any action or admission.
  let hooks = 0;
  guidance(
    detailOf(
      await invoke(answer, answerArgs(validId), fixture.context, {
        beforeToolCall({ args }) {
          hooks++;
          args.question_id = combiningId;
        },
      }),
    ),
    "question_id",
  );
  assert.equal(hooks, 1);
  assert.equal(fixture.admissionEffects, 0);
  assert.deepEqual(fixture.actionEffects, {
    lookup: 0,
    delivery: 0,
    answer: 0,
    publication: 0,
  });
});

test("real SDK rejects child schema violations before update/question callbacks", async () => {
  const effects = [];
  const callbacks = {
    update(message) {
      return effects.push(["update", message]);
    },
    question: (question) => {
      effects.push(["question", question]);
      return "recorded";
    },
  };
  const tools = createCommunicationTools(() => ({ callbacks, task: 1 }), {
    accepting: true,
    stopped: false,
  });
  const update = tools.find((tool) => tool.name === "tell_parent");
  const ask = tools.find((tool) => tool.name === "ask_parent");
  assert(update && ask);
  assert.equal(update.parameters.additionalProperties, false);
  assert.equal(ask.parameters.additionalProperties, false);
  for (const [tool, args] of [
    [update, {}],
    [update, { message: " " }],
    [update, { message: "x".repeat(8193) }],
    [update, { message: "valid", extra: true }],
    [ask, {}],
    [ask, { question: "valid", extra: true }],
  ]) {
    isToolError(await invoke(tool, args));
    assert.deepEqual(effects, [], "invalid child arguments cannot enqueue or record anything");
  }
  for (const [tool, key] of [
    [update, "message"],
    [ask, "question"],
  ]) {
    let hooks = 0;
    const mutated = await invoke(
      tool,
      { [key]: "valid" },
      {},
      {
        beforeToolCall({ args }) {
          hooks++;
          args[key] = "🚀".repeat(4096) + "x"; // 8193 UTF-16 units, only 4097 code points.
        },
      },
    );
    assert.equal(hooks, 1);
    isToolError(mutated);
    assert.match(mutated.result.content[0].text, /INVALID_PARAMETERS/);
    assert.deepEqual(effects, []);
  }
  const accepted = await invoke(update, { message: "synthetic fact" });
  assert.equal(accepted.isError, false);
  assert.deepEqual(accepted.result.content, [
    { type: "text", text: "Task #1, Update #1 queued. Continue working." },
  ]);
  const coerced = await invoke(update, { message: 123 });
  assert.equal(
    coerced.isError,
    false,
    "SDK pi-schema coercion preserves the shared TypeBox behavior",
  );
  assert.deepEqual(coerced.result.content, [
    { type: "text", text: "Task #1, Update #2 queued. Continue working." },
  ]);
  const question = "🚀".repeat(4096);
  assert.equal((await invoke(ask, { question })).isError, false);
  assert.deepEqual(effects, [
    ["update", "synthetic fact"],
    ["update", "123"],
    ["question", question],
  ]);
});
