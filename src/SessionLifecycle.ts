import { randomUUID } from "node:crypto";

/** A captured generation remains closed even after its registry entry is freed. */
export interface SessionLease {
  readonly sessionId: string;
  readonly generation: string;
  phase: "active" | "closing" | "deleted";
  pending: Promise<void>;
}

/** Tracks current generations, never historical deleted session IDs. */
export class SessionLifecycle {
  private current = new Map<string, SessionLease>();
  private readers = new WeakMap<SessionLease, { count: number; retained: boolean }>();
  private deletions = new WeakMap<SessionLease, Promise<void>>();

  get size(): number { return this.current.size; }
  get(sessionId: string): SessionLease | undefined { return this.current.get(sessionId); }

  create(sessionId: string): SessionLease {
    if (this.current.has(sessionId)) throw new Error("Session generation already exists");
    const lease: SessionLease = { sessionId, generation: randomUUID(), phase: "active", pending: Promise.resolve() };
    this.current.set(sessionId, lease);
    return lease;
  }

  captureRead(sessionId: string): { lease: SessionLease; retain: () => void; release: () => void } {
    let lease = this.current.get(sessionId);
    let state = lease ? this.readers.get(lease) : undefined;
    if (!lease) {
      lease = this.create(sessionId);
      state = { count: 0, retained: false };
      this.readers.set(lease, state);
    } else if (!state) {
      state = { count: 0, retained: true };
      this.readers.set(lease, state);
    }
    const captured = lease;
    const ownership = state!;
    ownership.count++;
    let released = false;
    return {
      lease: captured,
      retain: () => { ownership.retained = true; },
      release: () => {
        if (released) return;
        released = true;
        ownership.count--;
        if (ownership.count === 0 && !ownership.retained && this.isActive(captured)) {
          captured.phase = "deleted";
          this.current.delete(sessionId);
        }
      },
    };
  }

  isActive(lease: SessionLease): boolean {
    return lease.phase === "active" && this.current.get(lease.sessionId) === lease;
  }

  invalidate(lease: SessionLease): void {
    if (!this.isActive(lease)) return;
    lease.phase = "deleted";
    this.current.delete(lease.sessionId);
  }

  write(lease: SessionLease, operation: () => Promise<void>): Promise<void> {
    if (!this.isActive(lease)) return Promise.reject(new Error("Session is closing or stale"));
    const readers = this.readers.get(lease);
    if (readers) readers.retained = true;
    return this.enqueue(lease, operation);
  }

  private enqueue(lease: SessionLease, operation: () => Promise<void>): Promise<void> {
    const result = lease.pending.catch(() => {}).then(operation);
    // Retain the settled outcome for deletion ordering, without unhandled rejections.
    lease.pending = result;
    void result.catch(() => {});
    return result;
  }

  remove(lease: SessionLease, operation: () => Promise<void>): Promise<void> {
    if (lease.phase === "deleted") return Promise.resolve();
    const running = this.deletions.get(lease);
    if (running) return running;
    if (this.current.get(lease.sessionId) !== lease) return Promise.reject(new Error("Stale session generation"));
    lease.phase = "closing";
    const attempt = this.enqueue(lease, operation).then(() => {
      lease.phase = "deleted";
      if (this.current.get(lease.sessionId) === lease) this.current.delete(lease.sessionId);
    }).finally(() => { this.deletions.delete(lease); });
    this.deletions.set(lease, attempt);
    void attempt.catch(() => {});
    return attempt;
  }
}
