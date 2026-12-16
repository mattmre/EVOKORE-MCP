import { STTProvider, STTOptions, STTResult } from "../STTProvider";
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { describeMissingCommand, findExecutable } from "../utils/findExecutable";

export interface ResolveWhisperOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  cwd?: string;
  /** Replaces the filesystem probe (for tests). */
  check?: (candidate: string) => boolean;
}

/**
 * Absolute path of the whisper executable, or null. In-process, same on every OS (no where/which spawn):
 * a path (absolute, or with a directory separator) is checked as given (X_OK on POSIX; an existing regular
 * file on win32); a bare name is walked on PATH (win32: PATHEXT entries .exe/.com only, since the result is
 * spawned without a shell and CreateProcess cannot run a .cmd/.bat shim or a .py script).
 */
export function resolveWhisperExecutable(whisperPath: string, opts: ResolveWhisperOptions = {}): string | null {
  const platform = opts.platform || process.platform;
  const win = platform === "win32";
  const P = win ? path.win32 : path.posix;
  const env = opts.env || process.env;
  const name = win ? String(whisperPath || "").trim().replace(/^"(.*)"$/, "$1") : String(whisperPath || "").trim();
  if (!name) return null;
  const check = opts.check || ((candidate: string) => {
    try {
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return false;
      if (!win) fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
  if (P.isAbsolute(name) || (win ? /[\\/]/.test(name) : name.includes("/"))) {
    const candidate = P.resolve(opts.cwd || process.cwd(), name);
    // A win32 .cmd/.bat cannot be spawned without a shell (EINVAL); report it unavailable up front.
    if (win && /\.(cmd|bat)$/i.test(candidate)) return null;
    return check(candidate) ? candidate : null;
  }
  return findExecutable(name, env, { platform, cwd: opts.cwd, direct: true, check });
}

/**
 * Local Whisper CLI-based STT provider.
 *
 * Uses a locally installed `whisper` CLI (from openai-whisper Python package)
 * to transcribe audio without sending data to cloud APIs.
 *
 * Falls back gracefully if the whisper CLI is not installed.
 */
export class LocalSTTProvider implements STTProvider {
  readonly name = "local-whisper";

  private whisperPath: string;
  private defaultModel: string;
  private available: boolean | null = null;
  private resolvedPath: string | null = null;

  constructor() {
    this.whisperPath = process.env.EVOKORE_WHISPER_PATH || "whisper";
    this.defaultModel = process.env.EVOKORE_STT_LOCAL_MODEL || "base";
  }

  isAvailable(): boolean {
    if (this.available !== null) {
      return this.available;
    }

    this.resolvedPath = resolveWhisperExecutable(this.whisperPath);
    this.available = this.resolvedPath !== null;

    return this.available;
  }

  async transcribe(audioBuffer: Buffer, options?: STTOptions): Promise<STTResult> {
    if (!this.isAvailable()) {
      throw new Error(
        "LocalSTTProvider: whisper CLI is not installed. " +
        `${describeMissingCommand(this.whisperPath)} ` +
        "Install with: pip install openai-whisper"
      );
    }

    if (audioBuffer.length === 0) {
      throw new Error("LocalSTTProvider: audio buffer is empty");
    }

    const model = options?.model || this.defaultModel;
    const tmpDir = os.tmpdir();
    const tmpInput = path.join(tmpDir, `evokore-stt-input-${Date.now()}.wav`);
    const tmpOutputBase = path.join(tmpDir, `evokore-stt-output-${Date.now()}`);
    const tmpOutputTxt = `${tmpOutputBase}.txt`;

    try {
      // Write audio buffer to temp file
      fs.writeFileSync(tmpInput, audioBuffer);

      // Build whisper CLI arguments
      const args: string[] = [
        tmpInput,
        "--model", model,
        "--output_format", "txt",
        "--output_dir", tmpDir,
      ];

      // Rename output to our expected filename by using --output_dir
      // whisper outputs to <input_filename_without_ext>.txt in the output dir

      if (options?.language) {
        args.push("--language", options.language);
      }

      // Run whisper CLI with a 60-second timeout
      execFileSync(this.resolvedPath || this.whisperPath, args, {
        stdio: "ignore",
        timeout: 60000,
      });

      // Read the output file
      // Whisper names output after the input file: evokore-stt-input-<timestamp>.txt
      const inputBaseName = path.basename(tmpInput, path.extname(tmpInput));
      const actualOutput = path.join(tmpDir, `${inputBaseName}.txt`);

      let text = "";
      if (fs.existsSync(actualOutput)) {
        text = fs.readFileSync(actualOutput, "utf-8").trim();
        // Clean up output file
        try { fs.unlinkSync(actualOutput); } catch { /* ignore */ }
      } else if (fs.existsSync(tmpOutputTxt)) {
        text = fs.readFileSync(tmpOutputTxt, "utf-8").trim();
        try { fs.unlinkSync(tmpOutputTxt); } catch { /* ignore */ }
      }

      return {
        text,
      };
    } finally {
      // Clean up temp input file
      try { fs.unlinkSync(tmpInput); } catch { /* ignore */ }
    }
  }
}
