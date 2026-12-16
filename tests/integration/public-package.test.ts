import { expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { canonical, hash } from '../../src/traits/validation';
import { loadCatalog } from '../../src/traits/catalog';
import { ComplianceChecker } from '../../src/ComplianceChecker';
import { BHK_REFERENCE } from '../../src/factory/bhkBoundary';

const root = path.resolve(__dirname, '../..');
const read = (file: string) => fs.readFileSync(path.join(root, file));
const json = (file: string) => JSON.parse(read(file).toString('utf8'));
const pkg = json('package.json');

function walk(folder: string): string[] {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const file = folder + '/' + entry.name;
    return entry.isDirectory() ? walk(file) : [file];
  });
}

it('packages the runtime closure and builds a valid curated skill graph', () => {
  const runtime = ['scripts', 'configs', 'TRAITS', 'SKILLS'].flatMap(walk)
    .filter(f => !['scripts/write-build-provenance.js', 'scripts/derive-skill-composition.js'].includes(f));
  expect([...pkg.files].sort()).toEqual([...runtime, 'dist/', 'skill-graph.json',
    'permissions.yml', 'mcp.config.json', 'voices.json', 'damage-control-rules.yaml',
    'RULES.md', 'LICENSE', 'LICENSE-AGENT33.txt', 'NOTICE', 'THIRD_PARTY_LICENSES.md',
    'README.md', 'CHANGELOG.md', 'docs/'].sort());
  for (const file of pkg.files) expect(fs.existsSync(path.join(root, file)), file).toBe(true);
  expect(pkg.main).toBe('dist/index.js');
  expect(pkg.bin['evokore-mcp']).toBe('dist/cli.js');
  for (const file of [pkg.main, pkg.bin['evokore-mcp']]) expect(read(file).length).toBeGreaterThan(0);
  const graph = json('skill-graph.json');
  expect(graph).toMatchObject({ sourceCount: 60, cycles: [], warnings: [], _rejected_cycles: [] });
  expect(Array.isArray(graph.edges)).toBe(true);
  expect(Number.isFinite(Date.parse(graph.generatedAt))).toBe(true);
});

it('checks every distributed trait byte and loads the runtime catalog', () => {
  const manifest = json('TRAITS/manifest.json');
  const files = walk('TRAITS').filter(f => f !== 'TRAITS/manifest.json').sort().map(file => {
    const bytes = read(file);
    return { path: file, bytes: bytes.length, sha256: hash(bytes) };
  });
  expect(manifest.files).toEqual(files);
  expect(manifest.files_sha256).toBe(hash(canonical(files)));
  expect(loadCatalog(path.join(root, 'TRAITS')).traits.size).toBe(100);
});

it('runs the compiled CLI without starting a server', () => {
  const run = (arg: string) => execFileSync(process.execPath, [pkg.bin['evokore-mcp'], arg],
    { cwd: root, encoding: 'utf8', timeout: 10000 }).trim();
  expect(pkg.version).toBe('3.2.0');
  expect(run('--version')).toBe(pkg.version);
  expect(run('--help')).toContain('Usage: evokore-mcp');
  const checker = new ComplianceChecker({ rulesPath: path.join(root, 'RULES.md') });
  expect(checker.policyBundle.zeroAccessPaths.length).toBeGreaterThan(0);
  expect(checker.policyBundle.requireApprovalTools.length).toBeGreaterThan(0);
  expect(checker.policyBundle.denyToolNames.length + checker.policyBundle.denyCommandPatterns.length).toBeGreaterThan(0);
  expect(BHK_REFERENCE.repository).toBe('external-quality-kit');
}, 25000);
