'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const key = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);

// Require an explicit installation exposed by this workspace, never EVOKORE's
// development dependency or an ancestor selected by Node's fallback search.
function resolveWorkspaceVitest(cwd) {
  const ownedPackage = path.join(cwd, 'node_modules', 'vitest');
  const realPackage = fs.realpathSync(ownedPackage);
  const pkg = JSON.parse(fs.readFileSync(path.join(realPackage, 'package.json'), 'utf8'));
  if (pkg.name !== 'vitest') throw new Error('Workspace Vitest package identity is invalid');
  const workspaceRequire = createRequire(path.join(cwd, 'package.json'));
  const api = workspaceRequire.resolve('vitest/node');
  const relative = path.relative(realPackage, fs.realpathSync(api));
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) throw new Error('Vitest resolved outside the workspace installation');
  return api;
}
function assessExactReport(report, cwd, requested) {
  const testFiles = [];
  try {
    const expected = new Set(requested.map(file => key(path.resolve(cwd, file))));
    if (expected.size !== requested.length || !Array.isArray(report.testResults) || report.testResults.length !== expected.size) return { testFiles, reportValid: false };
    const seen = new Set();
    for (const file of report.testResults) {
      if (!file || typeof file.name !== 'string' || !file.name || !Array.isArray(file.assertionResults)) return { testFiles, reportValid: false };
      const actual = key(path.resolve(cwd, file.name));
      if (!expected.has(actual) || seen.has(actual)) return { testFiles, reportValid: false };
      seen.add(actual);
      testFiles.push({ path: path.resolve(cwd, file.name), status: file.status, assertions: file.assertionResults.length,
        passed: file.assertionResults.filter(assertion => assertion.status === 'passed').length });
    }
    const reportValid = report.success === true && report.wasInterrupted !== true && seen.size === expected.size
      && testFiles.every(file => file.status === 'passed' && file.assertions > 0 && file.passed === file.assertions);
    return { testFiles, reportValid };
  } catch { return { testFiles, reportValid: false }; }
}
// Config comes from the workspace root only. Vitest's default is a find-up from the root, so a workspace under another project
// (a temp dir inside a checkout, a monorepo child) adopted that ancestor's include/setup and the exact spec set came back empty.
// Behavior change: a workspace WITHOUT its own config now runs with Vitest defaults (config: false) and no longer inherits an
// ancestor's config; a workspace WITH its own config still uses it. Covered by factory-workflow.test.ts (ancestor-only and
// own-config-beside-ancestor rows).
const CONFIG_FILES = ['vitest.config', 'vite.config'].flatMap(name => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map(extension => name + '.' + extension));
const workspaceConfig = cwd => CONFIG_FILES.map(name => path.join(cwd, name)).find(file => fs.existsSync(file)) || false;
async function runExactVitest(options) {
  const cwd = path.resolve(options.cwd || process.cwd()), requested = options.testFiles;
  if (!Array.isArray(requested) || !requested.length || requested.length > 32 || requested.some(file => typeof file !== 'string' || !file || path.isAbsolute(file)
    || path.win32.isAbsolute(file) || file.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || /[\x00-\x1f:]/.test(part)))) throw new Error('Invalid exact test scope');
  const wanted = new Set(requested.map(file => key(path.resolve(cwd, file))));
  if (wanted.size !== requested.length) throw new Error('Duplicate exact test scope');
  const api = resolveWorkspaceVitest(cwd);
  const { createVitest } = await import(pathToFileURL(api).href);
  if (typeof createVitest !== 'function') throw new Error('Workspace Vitest lacks the exact-spec Node API');
  const workspaceRequire = createRequire(path.join(cwd, 'package.json'));
  const installed = dependency => { try { workspaceRequire.resolve(dependency); return true; } catch { return false; } };
  const packageInstaller = {
    isPackageExists: dependency => installed(dependency),
    ensureInstalled: async dependency => {
      if (!installed(dependency)) throw new Error('Required workspace Vitest dependency is not installed; installation is disabled');
      return true;
    },
  };
  process.env.TEST = 'true'; process.env.VITEST = 'true'; process.env.NODE_ENV ??= 'test';
  let ctx;
  try {
    ctx = await createVitest('test', { root: cwd, config: workspaceConfig(cwd), run: true, watch: false, reporters: ['json'] }, {}, { packageInstaller });
    if (typeof ctx.standalone !== 'function' || typeof ctx.globTestSpecifications !== 'function' || typeof ctx.runTestSpecifications !== 'function') throw new Error('Workspace Vitest lacks the exact-spec Node API');
    // This initializes native config/reporters and enumerates specifications;
    // no test modules are executed until the exact requested set is proven.
    await ctx.standalone();
    const specs = await ctx.globTestSpecifications();
    const selected = specs.filter(spec => typeof spec.moduleId === 'string' && wanted.has(key(spec.moduleId)));
    if (selected.length !== wanted.size || new Set(selected.map(spec => key(spec.moduleId))).size !== wanted.size) throw new Error('Exact configured tests are missing, excluded, or ambiguous across projects');
    await ctx.runTestSpecifications(selected, false);
  } finally { if (ctx) await ctx.close(); }
}
module.exports = { resolveWorkspaceVitest, assessExactReport, runExactVitest, workspaceConfig };
if (require.main === module) {
  runExactVitest(JSON.parse(process.env.WORKER_OPTIONS || '{}')).catch(error => {
    console.error(error.message || String(error)); process.exitCode = 1;
  });
}
