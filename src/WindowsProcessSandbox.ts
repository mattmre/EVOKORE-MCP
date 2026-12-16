import { ChildProcess, spawn } from "node:child_process";
import path from "node:path";

type Job = { assign: (pid: number) => void; terminateAndClose: () => void };
let native: (() => Job) | undefined;

/** A private job, assigned before IPC permits any payload to start. */
function createJob(): Job {
  if (!native) {
    const koffi = require("koffi") as typeof import("koffi");
    const kernel = koffi.load("kernel32.dll");
    const basic = koffi.struct({
      PerProcessUserTimeLimit: "int64_t", PerJobUserTimeLimit: "int64_t", LimitFlags: "uint32_t",
      MinimumWorkingSetSize: "size_t", MaximumWorkingSetSize: "size_t", ActiveProcessLimit: "uint32_t",
      Affinity: "uintptr_t", PriorityClass: "uint32_t", SchedulingClass: "uint32_t",
    });
    const counters = koffi.struct({
      ReadOperationCount: "uint64_t", WriteOperationCount: "uint64_t", OtherOperationCount: "uint64_t",
      ReadTransferCount: "uint64_t", WriteTransferCount: "uint64_t", OtherTransferCount: "uint64_t",
    });
    const extended = koffi.struct({
      BasicLimitInformation: basic, IoInfo: counters, ProcessMemoryLimit: "size_t", JobMemoryLimit: "size_t",
      PeakProcessMemoryUsed: "size_t", PeakJobMemoryUsed: "size_t",
    });
    const make = kernel.func("void * __stdcall CreateJobObjectW(void *attributes, const char16_t *name)");
    const configure = kernel.func("int __stdcall SetInformationJobObject(void *job, int informationClass, const void *info, uint32_t size)");
    const open = kernel.func("void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)");
    const assign = kernel.func("int __stdcall AssignProcessToJobObject(void *job, void *process)");
    const terminate = kernel.func("int __stdcall TerminateJobObject(void *job, uint32_t exitCode)");
    const close = kernel.func("int __stdcall CloseHandle(void *handle)");
    const lastError = kernel.func("uint32_t __stdcall GetLastError()");
    const failure = (operation: string) => new Error(`Windows sandbox ${operation} failed: error ${lastError()}`);
    native = () => {
      // Null security attributes make this unnamed handle non-inheritable.
      const handle = make(null, null);
      if (!handle) throw failure("CreateJobObjectW");
      const limits = {
        BasicLimitInformation: { PerProcessUserTimeLimit: 0, PerJobUserTimeLimit: 0, LimitFlags: 0x2000,
          MinimumWorkingSetSize: 0, MaximumWorkingSetSize: 0, ActiveProcessLimit: 0, Affinity: 0, PriorityClass: 0, SchedulingClass: 0 },
        IoInfo: { ReadOperationCount: 0, WriteOperationCount: 0, OtherOperationCount: 0,
          ReadTransferCount: 0, WriteTransferCount: 0, OtherTransferCount: 0 },
        ProcessMemoryLimit: 0, JobMemoryLimit: 0, PeakProcessMemoryUsed: 0, PeakJobMemoryUsed: 0,
      };
      // KILL_ON_JOB_CLOSE. Deliberately omit both breakaway flags.
      if (!configure(handle, 9, koffi.as(limits, koffi.pointer(extended)), koffi.sizeof(extended))) {
        const error = failure("SetInformationJobObject");
        close(handle);
        throw error;
      }
      let closed = false;
      return {
        assign(pid) {
          const processHandle = open(0x0101, 0, pid); // PROCESS_SET_QUOTA | PROCESS_TERMINATE
          if (!processHandle) throw failure("OpenProcess");
          try { if (!assign(handle, processHandle)) throw failure("AssignProcessToJobObject"); }
          finally { if (!close(processHandle)) throw failure("CloseHandle(process)"); }
        },
        terminateAndClose() {
          if (closed) return;
          const terminated = terminate(handle, 1);
          const terminationError = terminated ? undefined : failure("TerminateJobObject");
          if (!close(handle)) throw failure("CloseHandle(job)");
          closed = true;
          if (terminationError) throw terminationError;
        },
      };
    };
  }
  return native();
}

// Reuse the same fail-closed job factory for owned BHK collector trees.
export { createJob as createWindowsProcessJob };

export interface WindowsSandboxProcessOptions {
  cwd: string;
  env: Record<string, string>;
  timeout: number;
  maxOutputSize: number;
}

export function runWindowsSandboxProcess(command: string, args: string[], options: WindowsSandboxProcessOptions): Promise<{
  stdout: string; stderr: string; exitCode: number; timedOut: boolean;
}> {
  // Missing native support is an error. Never fall back to an uncontained spawn.
  const job = createJob();
  return new Promise((resolve, reject) => {
    let stdout: Buffer = Buffer.alloc(0), stderr: Buffer = Buffer.alloc(0);
    let timedOut = false, receipt: number | undefined, setupError: Error | undefined, cleanupError: Error | undefined;
    let assigned = false;
    // Preserve the existing per-stream cap; discard excess chunks without copying the cap again.
    const append = (current: Buffer, chunk: Buffer) => current.length >= options.maxOutputSize ? current
      : Buffer.concat([current, chunk.subarray(0, Math.max(0, options.maxOutputSize - current.length))]);
    let child: ChildProcess;
    try {
      child = spawn(process.execPath, [path.join(__dirname, "SandboxProcessSupervisor.js")], {
        cwd: options.cwd, env: options.env, windowsHide: true, shell: false,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
    } catch (error) {
      try { job.terminateAndClose(); } catch (cleanup) { reject(cleanup); return; }
      reject(error);
      return;
    }
    const stop = () => {
      try { job.terminateAndClose(); }
      catch (error) { cleanupError = error instanceof Error ? error : new Error(String(error)); }
      // Only this owned supervisor may be outside the job after setup failure.
      if (!assigned) { try { child.kill("SIGKILL"); } catch { /* already exited */ } }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeout);
    child.stdout?.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
    child.once("spawn", () => {
      if (timedOut || setupError) { stop(); return; }
      try {
        if (!child.pid) throw new Error("Windows sandbox supervisor has no PID");
        job.assign(child.pid);
        assigned = true;
        child.send({ type: "start", command, args }, (error) => {
          if (error) { setupError = error; stop(); }
        });
      } catch (error) {
        setupError = error instanceof Error ? error : new Error(String(error));
        stop();
      }
    });
    child.on("message", (message: unknown) => {
      const result = message as { type?: unknown; code?: unknown } | null;
      if (!result || result.type !== "sandbox-exit" || !Number.isInteger(result.code) || receipt !== undefined) {
        setupError = new Error("Windows sandbox supervisor returned an invalid exit receipt");
      } else {
        receipt = result.code as number;
        // Execution is finished; cleanup and pipe drain cannot turn it into a timeout.
        clearTimeout(timer);
      }
      stop();
    });
    child.once("error", (error) => { setupError = error; stop(); });
    // Only close proves that killed descendants released the inherited pipes.
    child.once("close", () => {
      clearTimeout(timer);
      stop();
      if (cleanupError) { reject(cleanupError); return; }
      if (setupError || (!timedOut && receipt === undefined)) {
        const error = setupError || new Error("Windows sandbox supervisor exited without a payload receipt");
        stderr = append(stderr, Buffer.from(`${error.message}\n`));
      }
      resolve({ stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"),
        exitCode: timedOut ? -1 : setupError ? 1 : receipt ?? 1, timedOut });
    });
  });
}
