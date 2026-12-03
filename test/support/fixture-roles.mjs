// Explicit synthetic public roles for model-tool fixtures, never production defaults.
export const fixtureRoles = () => ({
  worker: {
    description: "Inspect local implementation.",
    instructions: "Inspect the fixture and report findings.",
    tools: ["read"],
  },
  scout: {
    description: "Compare local sources.",
    instructions: "Compare the supplied fixture sources.",
    tools: ["read"],
  },
});
