export const NAME: "alehouse.yaml";
export const SAVING: "alehouse.yaml.saving";
export const MAX_BYTES: number;
export function directory(path: unknown, reject?: (message: string) => never): string;
/** Compare with the expected bytes: may include one extra byte if the file grew. */
export function readSettingsBytes(fd: number, size?: number): Buffer<ArrayBuffer>;

/** Exclude aliases of the untrusted workspace before a user save probes its destination. */
export function checkUserSettingsDirectory(agentDir: string, cwd: string): void;

/** Internal, read-only acquisition of the user and trusted workspace YAML text.
 * Undefined means absent or withheld by project trust; an empty file is present.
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
