/**
 * Shared EVOKORE runtime home resolution.
 * All managers/scripts that persist under ~/.evokore MUST use this helper
 * so EVOKORE_HOME / EVOKORE_SESSION_DIR stay consistent (C2 residual class).
 */
import * as os from "node:os";
import * as path from "node:path";

export function resolveEvokoreHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.EVOKORE_HOME;
  if (override && String(override).trim()) {
    return path.resolve(String(override).trim());
  }
  return path.join(os.homedir(), ".evokore");
}

export function resolveEvokoreSessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.EVOKORE_SESSION_DIR;
  if (override && String(override).trim()) {
    return path.resolve(String(override).trim());
  }
  return path.join(resolveEvokoreHome(env), "sessions");
}

export function resolveEvokoreStateDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolveEvokoreHome(env);
}
