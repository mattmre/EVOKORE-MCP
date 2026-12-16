/**
 * Per-worker hermetic home. Loaded as a Vitest setupFile (not globalSetup)
 * so it runs inside each fork before test modules call os.homedir().
 *
 * The incoming HOME may be a canary seeded by the gate. Writes go to a fresh
 * temp directory. An EVOKORE_HOME already set by the caller is kept.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';

// Capture the incoming runtime root before redirecting HOME. The preload also
// guards descendant Node processes that preserve its environment. It cannot
// guard non-Node programs or children that intentionally discard NODE_OPTIONS.
const runtimeGuard = require('./helpers/runtime-home-guard.cjs');
afterEach(() => {
  if (runtimeGuard.violations.length) {
    throw new Error('Test accessed protected runtime home: ' + JSON.stringify(runtimeGuard.violations));
  }
});

const incomingHome = process.env.HOME || os.homedir();
// S5-8: record the docker CLI's real config/context/host before HOME moves, so a live gate and its children still find them.
require('./helpers/docker-env.cjs').captureDockerEnv(process.env, incomingHome);
const hermeticRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'evokore-vitest-home-'));
fs.mkdirSync(path.join(hermeticRoot, '.evokore', 'audit'), { recursive: true });
fs.mkdirSync(path.join(hermeticRoot, '.evokore', 'logs'), { recursive: true });
fs.mkdirSync(path.join(hermeticRoot, '.evokore', 'sessions'), { recursive: true });

process.env.EVOKORE_VITEST_HERMETIC_ROOT = hermeticRoot;
process.env.HOME = hermeticRoot;
process.env.USERPROFILE = hermeticRoot;
// Leave EVOKORE_HOME unset when the caller did not set it. Product code
// then follows os.homedir(), and tests that point HOME at their own temp
// directory still observe their own files. A caller-supplied EVOKORE_HOME
// is preserved.

const forcedHome = hermeticRoot;
Object.defineProperty(os, 'homedir', {
  configurable: true,
  writable: true,
  value: () => process.env.HOME || forcedHome,
});
