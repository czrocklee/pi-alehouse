import { closed, invalid, mapping } from "../../../src/settings/fields.ts";
import type { SettingsLayers } from "../../../src/settings/layers.ts";
import { communicationToolNames, parentToolNames } from "../../hearth/index.ts";
import { delegationFields, isDelegationRoleName } from "./delegation.ts";

export type UserRole = { description: string; instructions: string; tools: string[] };

const ROLES = "delegation.roles";
const ROLE = `${ROLES}.*`;
/** A tool name as model providers accept it. Which tools a child can get is
 * decided where it opens, from the parent's session; the editor schema agrees. */
export const ROLE_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const MAX_ROLE_TOOLS = 64;
const COMMUNICATION = new Set<string>(communicationToolNames);
const PARENT = new Set<string>(parentToolNames);
export const ROLE_FIELDS = ["description", "instructions", "tools"] as const;

function readRole(value: unknown): UserRole {
  const role = closed("user", ROLE, value, ROLE_FIELDS);
  const { description, instructions, tools } = role;
  if (
    !Object.hasOwn(role, "description") ||
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 160 ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(description)
  ) {
    invalid(
      "user",
      `${ROLE}.description`,
      "expected a nonblank printable line of up to 160 UTF-16 units",
    );
  }
  if (
    !Object.hasOwn(role, "instructions") ||
    typeof instructions !== "string" ||
    !instructions.trim() ||
    instructions.length > 8192 ||
    /[^\P{Cc}\t\n]|[\p{Cf}\p{Cs}]/u.test(instructions)
  ) {
    invalid(
      "user",
      `${ROLE}.instructions`,
      "expected nonblank text of up to 8192 UTF-16 units, without controls except tabs and line feeds",
    );
  }
  const at = `${ROLE}.tools`;
  if (!Object.hasOwn(role, "tools") || !Array.isArray(tools)) {
    invalid("user", at, "expected an explicit tool list");
  }
  if ((tools as unknown[]).length > MAX_ROLE_TOOLS)
    invalid("user", at, `expected at most ${MAX_ROLE_TOOLS} tools`);
  const selected = new Set<string>();
  for (const tool of tools as unknown[]) {
    if (typeof tool !== "string" || !ROLE_TOOL_NAME.test(tool))
      invalid("user", at, "expected tool names of 1-64 letters, digits, underscores or hyphens");
    if (COMMUNICATION.has(tool)) invalid("user", at, `${tool} is always available; do not list it`);
    if (PARENT.has(tool)) invalid("user", at, `${tool} is a parent tool; a child never gets it`);
    if (selected.has(tool)) invalid("user", at, "duplicate tool");
    selected.add(tool);
  }
  return { description, instructions, tools: [...selected] };
}

/** Resolve requested user roles without checking runtime tool ceilings. */
export function resolveRoleSettings({ user, workspace }: SettingsLayers): Record<string, UserRole> {
  const u = delegationFields(user?.delegation, "user");
  const w = delegationFields(workspace?.delegation, "workspace");
  if (Object.hasOwn(w, "roles")) invalid("workspace", ROLES, "field is user-only");

  const roles = Object.create(null) as Record<string, UserRole>;
  if (!Object.hasOwn(u, "roles")) return roles;
  const definitions = Object.entries(mapping("user", ROLES, u.roles));
  if (definitions.length > 16) invalid("user", ROLES, "expected at most 16 roles");
  for (const [name, definition] of definitions) {
    if (!isDelegationRoleName(name)) {
      invalid("user", ROLES, "invalid or reserved role name");
    }
    roles[name] = readRole(definition);
  }
  return roles;
}
