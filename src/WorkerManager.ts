// @AI:NAV[SEC:imports] Import declarations
import path from "path";
import { namespacedSessionId } from "./stateNamespace";
import fs from "node:fs";
import { privateDirectory } from "./factory/privateState";
import { captureFiles } from "./factory/capture";
import { isLegitimatelyMissingStateFile } from "./stateFileStatus";
import { RETRY_ATTEMPTS, RETRY_CODES, RETRY_DELAYS_MS } from "./atomicReplace";
import { Tool } from "@modelcontextprotocol/sdk/types.js";
// @AI:NAV[END:imports]

const ALLOWED_WORKER_TYPES = ["test_run", "repo_analysis", "security_scan", "benchmark"] as const;
type WorkerType = (typeof ALLOWED_WORKER_TYPES)[number];
type WorkerArgs = {session_id?: string; worker_id?: string; worker_type?: string; options?: Record<string, unknown>};
const workerBoundary = require(path.resolve(__dirname, "../scripts/workers/worker-boundaries.js")) as {
  assertPublicWorkerIdentifiers(sessionId: string, workerId?: string): void;
  assertPublicWorkerOptions(options: unknown): void;
  assertPublicWorkerRecord(record: unknown): void;
  assertFactoryWorkerIdentifiers(sessionId: string, workerId?: string): void;
};

// @AI:NAV[SEC:interface-workerstate] interface WorkerState
export interface WorkerState {
  workerId: string;
  workerScript: string;
  status: "pending" | "running" | "complete" | "error";
  startedAt: string;
  completedAt?: string;
  result?: unknown;
  error?: string;
  options?: Record<string, unknown>;
}
// @AI:NAV[END:interface-workerstate]

/**
 * WorkerManager exposes two MCP tools that wrap the Node-side
 * `scripts/workers/worker-dispatcher.js` so background work (test runs,
 * repo analysis, security scans, benchmarks) can be kicked off from any
 * MCP client without blocking the request.
 *
 * - `worker_dispatch`: forks a worker, returns `{ workerId }` immediately.
 * - `worker_context`:  returns the latest persisted state for a workerId.
 *
 * State persists at `~/.evokore/workers/{sessionId}/{workerId}.json` and is
 * also surfaced into purpose-gate's `additionalContext` so the model sees
 * completed background results on subsequent prompts.
 */
// @AI:NAV[SEC:class-workermanager] class WorkerManager
/**
 * win32 transient capture failure: an errno in RETRY_CODES (checked on the error and its cause), or the NT status
 * capture.ts embeds in its "relative native open failed (NTSTATUS xxxxxxxx)" refusal when a worker's atomic rename briefly
 * holds the file: sharing violation c0000043, access denied c0000022, delete pending c0000056. Every other refusal
 * (reparse/hardlink/size/identity/descriptor-escape, a coded permanent error) is deterministic: retrying only stalls the
 * server thread (Atomics.wait ~1.4 s), so it is unavailable at once.
 */
export function transientCaptureFailure(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | undefined;
  if (RETRY_CODES.has(String(e?.code ?? "")) || RETRY_CODES.has(String(e?.cause?.code ?? ""))) return true;
  if (e?.code !== undefined || e?.cause?.code !== undefined) return false; // a coded permanent error
  return /NTSTATUS (c0000043|c0000022|c0000056)\)/i.test(String(e?.message ?? ""));
}
export class WorkerManager {
  private dispatcherPath: string;

  constructor(dispatcherPath?: string) {
    // Resolve to scripts/workers/worker-dispatcher.js relative to repo root.
    // dist/ runs from `dist/`, so default needs `..` to climb out.
    this.dispatcherPath =
      dispatcherPath ?? path.resolve(__dirname, "..", "scripts", "workers", "worker-dispatcher.js");
  }

  getTools(): Tool[] {
    return [
      {
        name: "worker_dispatch",
        description:
          "Dispatch a background worker task (test_run, repo_analysis, security_scan, benchmark). Non-blocking -- returns immediately with { workerId }. Poll with worker_context to retrieve results.",
        inputSchema: {
          type: "object" as const,
          properties: {
            session_id: {
              type: "string",
              description: "Session identifier to scope the worker output to.",
            },
            worker_type: {
              type: "string",
              enum: [...ALLOWED_WORKER_TYPES],
              description:
                "Which worker script to run. test_run = vitest, repo_analysis = git status/log, security_scan = src/ pattern grep, benchmark = startup/CPU probe.",
            },
            options: {
              type: "object",
              description: "Optional worker-specific options forwarded via WORKER_OPTIONS env.",
              additionalProperties: true,
            },
          },
          required: ["session_id", "worker_type"],
        },
        annotations: {
          title: "Dispatch Background Worker",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      } as Tool,
      {
        name: "worker_context",
        description:
          "Get the current status and results of a dispatched worker. Returns the persisted state JSON: { workerId, workerScript, status: pending|running|complete|error, startedAt, completedAt?, result?, error? }.",
        inputSchema: {
          type: "object" as const,
          properties: {
            session_id: {
              type: "string",
              description: "Session identifier the worker was dispatched under.",
            },
            worker_id: {
              type: "string",
              description: "The workerId returned by worker_dispatch.",
            },
          },
          required: ["session_id", "worker_id"],
        },
        annotations: {
          title: "Get Worker Context",
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      } as Tool,
    ];
  }

  isWorkerTool(name: string): boolean {
    return name === "worker_dispatch" || name === "worker_context";
  }

  async handleToolCall(toolName: string, args: WorkerArgs, namespace?: string) {
    try {
      if (toolName === "worker_dispatch") {
        return this.handleDispatch(args, namespace);
      }
      if (toolName === "worker_context") {
        return this.handleContext(args, namespace);
      }
      return null;
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: err?.message || String(err) }],
      };
    }
  }

  private loadDispatcher(): {
    dispatchWorker: (sessionId: string, workerType: string, options?: Record<string, unknown>) => { workerId: string };
    readWorkerState: (sessionId: string, workerId: string) => WorkerState | null;
  } {
    // Lazy require so unit tests can swap dispatcherPath before first call.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const dispatcher = require(this.dispatcherPath);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const store = require(path.join(path.dirname(this.dispatcherPath), "worker-store.js"));
    return {
      dispatchWorker: dispatcher.dispatchWorker,
      readWorkerState: store.readWorkerState,
    };
  }

  /** Internal entry; callers must first persist a claim and check worker permission. */
  dispatchFactoryWorker(sessionId: string, workerType: string, options: Record<string, unknown>, workerId: string): { workerId: string } {
    const store = require(path.join(path.dirname(this.dispatcherPath), "worker-store.js"));
    const directory = store.factoryWorkersDirFor(sessionId);
    fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
    captureFiles(path.dirname(directory), []);
    // Only this factory-owned session leaf is protected; legacy worker paths
    // keep their existing behavior. A populated unqualified leaf fails closed.
    privateDirectory(directory);
    return require(this.dispatcherPath).dispatchFactoryWorker(sessionId, workerType, options, workerId);
  }

  /**
   * null = no usable observation: invalid identity, a legitimately absent state file (parent-exists check, S5-5), or
   * content that is not JSON. An unreadable state file (EACCES/EIO/EBUSY, a regular file where a directory belongs) is
   * NOT absent (D2-2): it throws FACTORY_WORKER_STATE_UNAVAILABLE so the caller retries instead of parking the dispatch
   * as "missing-or-foreign". win32 alone retries first (a worker's atomic rename briefly blocks a reader); `capture`,
   * `platform`, `sleep` and `isMissing` are injectable so every branch runs on every host.
   */
  readFactoryWorkerState(sessionId: string, workerId: string, deps: { capture?: typeof captureFiles; platform?: NodeJS.Platform; sleep?: (ms: number) => void; isMissing?: (file: string) => boolean } = {}): WorkerState | null {
    const store = require(path.join(path.dirname(this.dispatcherPath), "worker-store.js"));
    let directory: string, file: string;
    try {
      workerBoundary.assertFactoryWorkerIdentifiers(sessionId, workerId);
      directory = store.factoryWorkersDirFor(sessionId); file = path.join(directory, workerId + ".json");
    } catch { return null; }
    const capture = deps.capture ?? captureFiles, sleep = deps.sleep ?? ((ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
    for (let attempt = 0; ; attempt++) {
      let bytes: Buffer;
      try { bytes = capture(directory, [workerId + ".json"], 8 * 1024 * 1024, [], 8 * 1024 * 1024).files[0].bytes; }
      catch (cause) {
        if ((deps.isMissing ?? isLegitimatelyMissingStateFile)(file)) return null;
        if (attempt < RETRY_ATTEMPTS - 1 && (deps.platform ?? process.platform) === "win32" && transientCaptureFailure(cause)) { sleep(RETRY_DELAYS_MS[attempt]); continue; }
        throw Object.assign(new Error("Factory worker state is unavailable", { cause }), { code: "FACTORY_WORKER_STATE_UNAVAILABLE" });
      }
      try { return JSON.parse(bytes.toString("utf8")); } catch { return null; }
    }
  }

  private handleDispatch(args: WorkerArgs, namespace?: string) {
    const sessionId: string | undefined = args?.session_id;
    const workerType: WorkerType | string | undefined = args?.worker_type;
    const options: Record<string, unknown> | undefined = args?.options;

    if (!sessionId || typeof sessionId !== "string") {
      return { isError: true, content: [{ type: "text", text: "Missing required argument: session_id" }] };
    }
    if (!workerType || typeof workerType !== "string") {
      return { isError: true, content: [{ type: "text", text: "Missing required argument: worker_type" }] };
    }
    if (!ALLOWED_WORKER_TYPES.includes(workerType as WorkerType)) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Unknown worker_type '${workerType}'. Allowed: ${ALLOWED_WORKER_TYPES.join(", ")}.`,
          },
        ],
      };
    }

    workerBoundary.assertPublicWorkerIdentifiers(sessionId);
    workerBoundary.assertPublicWorkerOptions(options);
    const { dispatchWorker } = this.loadDispatcher();
    const { workerId } = dispatchWorker(namespacedSessionId(namespace, sessionId), workerType, options || {});

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              workerId,
              workerType,
              sessionId,
              status: "pending",
              hint: "Poll worker_context with this workerId to read the result.",
            },
            null,
            2
          ),
        },
      ],
    };
  }

  private handleContext(args: WorkerArgs, namespace?: string) {
    const sessionId: string | undefined = args?.session_id;
    const workerId: string | undefined = args?.worker_id;

    if (!sessionId || typeof sessionId !== "string") {
      return { isError: true, content: [{ type: "text", text: "Missing required argument: session_id" }] };
    }
    if (!workerId || typeof workerId !== "string") {
      return { isError: true, content: [{ type: "text", text: "Missing required argument: worker_id" }] };
    }

    workerBoundary.assertPublicWorkerIdentifiers(sessionId, workerId);
    const { readWorkerState } = this.loadDispatcher();
    const state = readWorkerState(namespacedSessionId(namespace, sessionId), workerId);
    workerBoundary.assertPublicWorkerRecord(state);
    if (!state) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Worker ${workerId} not found for session ${sessionId}.`,
          },
        ],
      };
    }

    return {
      content: [{ type: "text", text: JSON.stringify(state, null, 2) }],
    };
  }
}
// @AI:NAV[END:class-workermanager]
