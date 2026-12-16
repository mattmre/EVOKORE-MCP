/**
 * Merge an inherited environment with configured overrides into the env a child process gets.
 *
 * Windows environment names are case-insensitive, but a plain `{ ...process.env, ...overrides }`
 * keeps both `Path` (inherited) and `PATH` (a config override or the MCP SDK's default env) as
 * separate keys; which one the OS then honours is undefined. On win32 every case-insensitive
 * duplicate collapses to one key, the override wins, and PATH is always spelled `PATH`.
 * On POSIX names are case-sensitive and the merge is a plain spread.
 */
export function mergeChildEnv(
  base: NodeJS.ProcessEnv,
  overrides: Record<string, string | undefined> = {},
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (platform !== "win32") {
    for (const [key, value] of Object.entries({ ...base, ...overrides })) if (value !== undefined) out[key] = value;
    return out;
  }
  const seen = new Map<string, string>(); // lower-case name -> spelled key in `out`
  const put = (key: string, value: string | undefined): void => {
    const folded = key.toLowerCase();
    const spelled = folded === "path" ? "PATH" : key;
    const previous = seen.get(folded);
    if (previous !== undefined && previous !== spelled) delete out[previous];
    if (value === undefined) { seen.delete(folded); delete out[spelled]; return; }
    seen.set(folded, spelled);
    out[spelled] = value;
  };
  for (const [key, value] of Object.entries(base)) put(key, value);
  for (const [key, value] of Object.entries(overrides)) put(key, value);
  return out;
}
