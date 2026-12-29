/** Hearth: the Pi subagent runtime (`@pi-alehouse/hearth`). Importing it starts
 * nothing; a host or plugin explicitly opens a session for a live parent. The
 * SDK-free Owner core is `@pi-alehouse/hearth/core`. */
export {
  openHearthSession,
  openPluginSession,
  reserveParentForHost,
  type HearthAgentSpec,
  type HearthCapacity,
  type HearthChildBinding,
  type HearthChildIdentity,
  type HearthHost,
  type HearthPolicy,
  type HearthReader,
  type HearthRole,
  type HearthRouter,
  type HearthRunView,
  type HearthSession,
  type HearthSessionOptions,
  type HearthStopResult,
  type OpenHearthSession,
  type PluginSessionOptions,
  type PluginToolIssue,
  type Route,
  type RouteRequest,
  type RouteValue,
} from "./runtime/session.ts";
export { bindAgentTools, type AgentToolsOpenResult } from "./runtime/tool-binding.ts";
export {
  createPiChildOpener,
  type PiChildHost,
  type PiChildIdentity,
  type PiChildLifecycle,
  type PiChildResources,
} from "./runtime/pi-child-opener.ts";
export type {
  HearthChildObserver,
  ChildHandle,
  ChildOpener,
  ChildRequest,
} from "./runtime/child-opener.ts";
export type { SpawnFields } from "./tools/parent-schemas.ts";
export { communicationToolNames } from "./tools/communication-tools.ts";
export { parentToolNames } from "./tools/tool-names.ts";
export { USER_STEER_MAX_UNITS, userSteerLead } from "./presentation/user-steer-text.ts";
export {
  OrchestrationError,
  SessionInitializationError,
  isSessionInitializationError,
  type OwnerLease,
} from "./core/ports.ts";
