import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const unused = {
  args: "all",
  argsIgnorePattern: "^_",
  caughtErrors: "all",
  caughtErrorsIgnorePattern: "^_",
  ignoreRestSiblings: true,
};

const typedSources = [
  "packages/hearth/**/*.ts",
  "packages/steward/**/*.ts",
  "packages/lantern/**/*.ts",
  "packages/joinery/**/*.ts",
  "src/commands/entry.ts",
  "src/settings/**/*.ts",
];

export default defineConfig(
  { basePath: import.meta.dirname, ignores: ["dist/**", ".build-*/**", "node_modules/**"] },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    basePath: import.meta.dirname,
    files: [
      "eslint.config.mjs",
      "scripts/build/*.mjs",
      "scripts/checks/check-pi-types.mjs",
      "scripts/checks/steward-artifact.mjs",
      "scripts/stage-package.mjs",
      "test/**/*.mjs",
      "src/shared/**/*.mjs",
      "packages/joinery/internal/*.mjs",
      ...typedSources,
    ],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.nodeBuiltin },
    rules: { "no-unused-vars": ["error", unused] },
  },
  {
    basePath: import.meta.dirname,
    files: typedSources,
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", unused],
      // Mutually referencing closures read a binding before its one assignment;
      // const would only add a temporal-dead-zone hazard there.
      "prefer-const": ["error", { ignoreReadBeforeAssign: true }],
      "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
      // Async SDK/port implementations retain their Promise/rejection contract
      // even when a particular implementation currently needs no await.
      "@typescript-eslint/require-await": "off",
    },
  },
);
