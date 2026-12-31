import { isMap } from "yaml";
import schema from "../../docs/reference/settings/alehouse.schema.json" with { type: "json" };
import { parseSettingsYaml } from "../../src/settings/document.ts";
import { Ajv } from "./settings-design-deps.mjs";

// The editor schema is a separate, whole-document oracle. Only this fixture
// uses Ajv; installed consumers share the YAML format but own their sections.
const schemaId = "urn:pi-alehouse:settings-design";
const ajv = new Ajv({
  jsonPointers: true,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  unknownKeywords: true,
});
ajv.addSchema(schema, schemaId);
const validators = {
  user: ajv.getSchema(schemaId),
  workspace: ajv.getSchema(`${schemaId}#/definitions/workspace`),
};

function schemaFailure(doc, error, fail) {
  const pointer = error.instancePath ?? error.dataPath ?? "";
  const parent = pointer
    ? pointer
        .slice(1)
        .split("/")
        .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    : [];
  const key = error.params.additionalProperty ?? error.params.missingProperty ?? error.propertyName;
  const path = key === undefined ? parent : [...parent, key];
  const map =
    key !== undefined || error.keyword === "false schema"
      ? doc.getIn(path.slice(0, -1), true)
      : undefined;
  const keyNode = isMap(map)
    ? map.items.find(({ key }) => key.value === path.at(-1))?.key
    : undefined;
  const at = keyNode ?? doc.getIn(path, true) ?? doc.getIn(parent, true) ?? doc.contents;
  // Only echo short, ordinary field paths. Arbitrary keys still get a location.
  const field = path.join(".");
  const label =
    field && field.length <= 128 && path.every((part) => part && !/[^A-Za-z0-9_.-]/.test(part))
      ? `${field}: `
      : "";
  const reason =
    {
      additionalProperties: "unknown field",
      required: "required field is missing",
      "false schema": "field is user-only",
    }[error.keyword] ??
    error.message?.replace(/^should\b/, "must").replace("NOT be longer than", "NOT have more than");
  fail(`${label}${reason}`, at?.range?.[0]);
}

export function parseSettingsDocument(text, scope) {
  if (scope !== "user" && scope !== "workspace")
    throw new Error('editor schema scope: expected "user" or "workspace"');
  const { doc, fail } = parseSettingsYaml(text, scope);
  const data = doc.toJS({ maxAliasCount: 0 });
  const validate = validators[scope];
  if (!validate(data)) schemaFailure(doc, validate.errors[0], fail);
  return data;
}
