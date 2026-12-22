/** Exclude aliases of the untrusted workspace before a user save probes its destination. */
export function checkUserSettingsDirectory(agentDir: string, cwd: string): void;

/** Internal, read-only acquisition of the user and trusted workspace YAML text.
 * No parsing, fallback, directory creation or persistent edits. */
export function readSettingsFiles(options: {
  agentDir: string;
  cwd: string;
  projectTrusted: boolean;
}): { user: string | undefined; workspace: string | undefined };

/** Same read, including the physical user name for cooperative locking. */
export function readSettingsSnapshot(options: Parameters<typeof readSettingsFiles>[0]): {
  files: ReturnType<typeof readSettingsFiles>;
  userSource: string | undefined;
};
