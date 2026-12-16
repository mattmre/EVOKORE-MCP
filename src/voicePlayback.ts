import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { findExecutable } from "./utils/findExecutable";

// Audio playback and ffmpeg tempo post-processing for the voice sidecar. Nothing here shells out or interpolates a
// path into a command line: players and ffmpeg are resolved to absolute paths with an in-process PATH walk, and the
// Windows player reads the file name from the environment, so a hostile file name cannot become PowerShell code.

type Env = Record<string, string | undefined>;

/** Fixed script; the only variable input is $env:EVOKORE_AUDIO_FILE. Waits (<= 60 s) for the duration, then plays it out. */
export const WIN_PLAYBACK_SCRIPT =
  "Add-Type -AssemblyName PresentationCore; $p=New-Object System.Windows.Media.MediaPlayer; $p.Open((New-Object System.Uri($env:EVOKORE_AUDIO_FILE,[System.UriKind]::Absolute))); $p.Play(); " +
  "$t=0; while(-not $p.NaturalDuration.HasTimeSpan -and $t -lt 60){Start-Sleep -Milliseconds 100; $t+=0.1}; " +
  "if($p.NaturalDuration.HasTimeSpan){Start-Sleep -Milliseconds ([int]$p.NaturalDuration.TimeSpan.TotalMilliseconds + 250)}; $p.Close()";

export const AUDIO_FILE_ENV = "EVOKORE_AUDIO_FILE";

export interface PlayerCommand { command: string; args: string[]; env?: Env }

export interface PlaybackDeps {
  platform?: NodeJS.Platform;
  env?: Env;
  /** PATH lookup; default is the shared in-process walk. */
  find?: (cmd: string) => string | null;
  /** File existence probe for the fixed Windows PowerShell path. */
  exists?: (file: string) => boolean;
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  log?: (message: string) => void;
}

/** Windows PowerShell 5.1 lives at one fixed path under SystemRoot; never resolve `powershell` by bare name. */
export function windowsPowerShellPath(env: Env, exists: (file: string) => boolean = (f) => fs.existsSync(f)): string | null {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir ?? env.WINDIR;
  if (!root) return null;
  const candidate = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return exists(candidate) ? candidate : null;
}

const isShim = (file: string) => /\.(cmd|bat)$/i.test(file);

export function createVoicePlayback(deps: PlaybackDeps = {}) {
  const platform = deps.platform ?? process.platform;
  const env: Env = deps.env ?? process.env;
  const find = deps.find ?? ((cmd: string) => findExecutable(cmd, env, { platform }));
  const exists = deps.exists ?? ((file: string) => fs.existsSync(file));
  const spawn = deps.spawn ?? ((command, args, options) => nodeSpawn(command, args, options));
  const log = deps.log ?? ((message: string) => console.error(message));
  const active = new Set<ChildProcess>();

  // Linux player probe runs once: the answer cannot change under a running sidecar in any way we would act on.
  let linuxPlayers: Array<{ name: string; file: string }> | undefined;
  const probeLinux = () => {
    if (linuxPlayers) return linuxPlayers;
    linuxPlayers = [];
    for (const name of ["ffplay", "mpg123", "paplay", "mpv", "aplay"]) {
      const file = find(name);
      if (file) linuxPlayers.push({ name, file });
    }
    return linuxPlayers;
  };

  /** The command that plays `file`, or null when this machine has no usable player. */
  function playerFor(file: string): PlayerCommand | null {
    if (platform === "win32") {
      const powershell = windowsPowerShellPath(env, exists);
      if (!powershell) return null;
      return {
        command: powershell,
        args: ["-NoProfile", "-NonInteractive", "-Command", WIN_PLAYBACK_SCRIPT],
        env: { ...env, [AUDIO_FILE_ENV]: file },
      };
    }
    if (platform === "darwin") {
      const afplay = find("afplay") ?? "/usr/bin/afplay";
      return { command: afplay, args: [file] };
    }
    const wav = /\.wav$/i.test(file);
    for (const { name, file: exe } of probeLinux()) {
      // aplay (ALSA) and paplay (libsndfile) are PCM players: the sidecar's mp3 would play as silence or fail, so fall through.
      if ((name === "aplay" || name === "paplay") && !wav) continue;
      if (name === "ffplay") return { command: exe, args: ["-nodisp", "-autoexit", "-loglevel", "quiet", file] };
      if (name === "mpg123") return { command: exe, args: ["-q", file] };
      if (name === "mpv") return { command: exe, args: ["--no-terminal", file] };
      return { command: exe, args: [file] };
    }
    return null;
  }

  function track(proc: ChildProcess): void {
    active.add(proc);
    proc.once("close", () => active.delete(proc));
    proc.once("error", () => active.delete(proc));
  }

  /** Resolves (never rejects) when playback ends or fails; a playback failure must not crash the sidecar. */
  function playAudio(file: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const player = playerFor(file);
      if (!player) { log("[VoiceSidecar] Playback skipped: no audio player found on this machine"); resolve(); return; }
      let proc: ChildProcess;
      try {
        proc = spawn(player.command, player.args, { stdio: "ignore", windowsHide: true, ...(player.env ? { env: player.env } : {}) });
      } catch (err: any) {
        log(`[VoiceSidecar] Playback error: ${err?.message ?? err}`);
        resolve();
        return;
      }
      track(proc);
      proc.once("close", () => resolve());
      proc.once("error", (err) => { log(`[VoiceSidecar] Playback error: ${err.message}`); resolve(); });
    });
  }

  /** atempo accepts 0.5-2.0 per pass, so larger tempos chain passes. */
  function atempoFilter(tempo: number): string {
    const filters: string[] = [];
    let remaining = tempo;
    while (remaining > 2.0) { filters.push("atempo=2.0"); remaining /= 2.0; }
    filters.push(`atempo=${remaining.toFixed(4)}`);
    return filters.join(",");
  }

  function postProcessSpeed(input: string, output: string, tempo: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const ffmpeg = find("ffmpeg");
      // A .cmd/.bat shim cannot be started without a shell (and we never use one).
      if (!ffmpeg || (platform === "win32" && isShim(ffmpeg))) { resolve(false); return; }
      let proc: ChildProcess;
      try {
        proc = spawn(ffmpeg, ["-y", "-i", input, "-filter:a", atempoFilter(tempo), output], { stdio: "ignore", windowsHide: true });
      } catch { resolve(false); return; }
      track(proc);
      proc.once("close", (code) => resolve(code === 0));
      proc.once("error", () => resolve(false));
    });
  }

  /** Kill any player/ffmpeg still running (shutdown): the sidecar must not leave audio children behind. */
  function stopAll(): number {
    let killed = 0;
    for (const proc of active) { try { if (proc.kill()) killed++; } catch { /* already gone */ } }
    active.clear();
    return killed;
  }

  return { playerFor, playAudio, postProcessSpeed, atempoFilter, stopAll, get activeCount() { return active.size; } };
}

export type VoicePlayback = ReturnType<typeof createVoicePlayback>;
