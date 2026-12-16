/**
 * MemorySessionStore — In-memory session store implementation.
 *
 * Wraps a plain Map<string, SessionState> and implements the SessionStore
 * interface. This is the default store used by SessionIsolation when no
 * external store is configured. Behavior matches the original in-memory
 * implementation exactly.
 */

import type { SessionState } from "../SessionIsolation";
import {legacySessionUpgrade,sameLegacySession} from "../SessionStore";
import { type VersionedSessionStore, type SessionVersion, serializeSessionState, deserializeSessionState, validateSessionVersion } from "../SessionStore";

export class MemorySessionStore implements VersionedSessionStore {
  private sessions: Map<string, SessionState> = new Map();

  async upgradeLegacyIfCurrent(sessionId: string, expected: SessionState, generation: string): Promise<boolean> {
    const upgraded = legacySessionUpgrade(sessionId, expected, generation);
    const current = this.sessions.get(sessionId);
    if (!current || !sameLegacySession(current, expected)) return false;
    this.sessions.set(sessionId, upgraded);
    return true;
  }

  private snapshot(state: SessionState): SessionState {
    return deserializeSessionState(JSON.parse(JSON.stringify(serializeSessionState(state))));
  }

  private matches(state: SessionState | undefined, expected: SessionVersion): boolean {
    return !!state && state.generation === expected.generation && state.revision === expected.revision && state.tenantId === expected.tenantId;
  }

  async createIfAbsent(sessionId: string, state: SessionState): Promise<boolean> {
    if (state.sessionId !== sessionId || state.revision !== 0) throw new Error("Invalid initial session version");
    validateSessionVersion({ generation: state.generation!, revision: state.revision, tenantId: state.tenantId });
    if (this.sessions.has(sessionId)) return false;
    this.sessions.set(sessionId, this.snapshot(state));
    return true;
  }

  async updateIfCurrent(sessionId: string, state: SessionState, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected, true);
    if (!this.matches(this.sessions.get(sessionId), expected)) return false;
    if (state.revision !== expected.revision) return false;
    if (state.sessionId !== sessionId || state.generation !== expected.generation || state.tenantId !== expected.tenantId) return false;
    this.sessions.set(sessionId, this.snapshot({ ...state, revision: expected.revision + 1 }));
    return true;
  }

  async deleteIfCurrent(sessionId: string, expected: SessionVersion): Promise<boolean> {
    validateSessionVersion(expected);
    if (!this.matches(this.sessions.get(sessionId), expected)) return false;
    this.sessions.delete(sessionId);
    return true;
  }

  async get(sessionId: string, tenantId?: string): Promise<SessionState | undefined> {
    const state = this.sessions.get(sessionId);
    return state && (tenantId === undefined || state.tenantId === tenantId) ? (state.generation ? this.snapshot(state) : state) : undefined;
  }

  async set(sessionId: string, state: SessionState): Promise<void> {
    this.sessions.set(sessionId, state.generation ? this.snapshot(state) : state);
  }

  async delete(sessionId: string, tenantId?: string): Promise<void> {
    if (tenantId !== undefined) {
      const state = this.sessions.get(sessionId);
      if (!state || state.tenantId !== tenantId) return;
    }
    this.sessions.delete(sessionId);
  }

  async list(): Promise<string[]> {
    return Array.from(this.sessions.keys());
  }

  async cleanup(maxAgeMs: number): Promise<number> {
    const now = Date.now();
    let removed = 0;

    for (const [sessionId, state] of this.sessions.entries()) {
      if ((now - state.lastAccessedAt) > maxAgeMs) {
        this.sessions.delete(sessionId);
        removed++;
      }
    }

    return removed;
  }
}
