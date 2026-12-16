#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

let commit = 'unknown';
let branch = 'unknown';
let dirty = true;
try {
  commit = git(['rev-parse', '--verify', 'HEAD']);
  branch = git(['branch', '--show-current']) || '(detached)';
  dirty = git(['status', '--porcelain', '--untracked-files=normal']) !== '';
} catch {
  // A source archive without Git metadata cannot attest to its build source.
}

const output = path.join(root, 'dist', 'build-provenance.json');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({ commit, branch, dirty }) + '\n');
console.log(`[build-provenance] commit=${commit} branch=${branch} dirty=${dirty}`);
