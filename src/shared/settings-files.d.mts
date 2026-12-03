/** Internal, read-only acquisition of the user and trusted workspace YAML text.
 * No parsing, fallback, directory creation or persistent edits. */
export function readSettingsFiles(options: {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
}): { user: string | undefined; workspace: string | undefined };
