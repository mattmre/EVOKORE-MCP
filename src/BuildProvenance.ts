import fs from 'node:fs';
import path from 'node:path';

export interface BuildProvenance {
  commit: string;
  branch: string;
  dirty: boolean;
}

const unavailable: BuildProvenance = { commit: 'unknown', branch: 'unknown', dirty: true };

function readBuildProvenance(): BuildProvenance {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-provenance.json'), 'utf8'));
    if (typeof value.commit !== 'string' || !/^[0-9a-f]{40}$/.test(value.commit)
      || typeof value.branch !== 'string' || value.branch.length === 0
      || typeof value.dirty !== 'boolean') return { ...unavailable };
    return { commit: value.commit, branch: value.branch, dirty: value.dirty };
  } catch {
    return { ...unavailable };
  }
}

// A live process must never claim a newly deployed artifact as its own build.
const captured = Object.freeze(readBuildProvenance());

export function getBuildProvenance(): BuildProvenance {
  return { ...captured };
}

export function describeBuildProvenance(value = getBuildProvenance()): string {
  return `build commit=${value.commit} branch=${value.branch} dirty=${value.dirty}`;
}
