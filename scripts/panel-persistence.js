#!/usr/bin/env node
'use strict';

/**
 * panel-persistence.js
 *
 * Runtime helper for the Panel of Experts framework.
 *
 * Persists a panel-review run to:
 *   .evokore/panel-reviews/YYYY-MM-DD/{panel-type}-{topic-slug}-{shortid}.md
 *
 * And appends a one-line entry to:
 *   .evokore/panel-reviews/INDEX.md
 *
 * Invoked from the `persist` step in
 *   SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/workflows/panel-review-generic.json
 *
 * The contract is described in
 *   SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/PANEL_OPERATING_INSTRUCTIONS.md
 *
 * CLI usage:
 *   node scripts/panel-persistence.js \
 *       --report=<path-or-->          # JSON report file path, or '-' for stdin
 *       --panel-type=<name>           # Panel skill name (e.g. code-refinement)
 *       --topic-slug=<slug>           # Optional. Auto-derived from artifact if omitted.
 *       --artifact=<artifact>         # Original artifact name/path
 *       [--root=<repo-root>]          # Defaults to process.cwd()
 *       [--date=<YYYY-MM-DD>]         # Defaults to today UTC. Used for tests.
 *       [--shortid=<id>]              # Defaults to a fresh 4-char id. Used for tests.
 *       [--dry-run]                   # Plan but do not write
 *
 * Programmatic usage (for unit tests):
 *
 *   const persistence = require('./panel-persistence');
 *   persistence.generateShortId();
 *   persistence.slugifyTopic('My Artifact!');
 *   persistence.buildFilePath({...});
 *   persistence.renderMarkdown(report);
 *   persistence.appendIndex(...);
 *   await persistence.run({...});
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REVIEW_ROOT_REL = path.join('.evokore', 'panel-reviews');
const INDEX_FILE = 'INDEX.md';
const SHORT_ID_LEN = 4;
const SHORT_ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const MAX_SLUG_LEN = 60;

const INDEX_HEADER = [
  '# Panel Review Index',
  '',
  '> Append-only index of all persisted panel runs. Newest entries are appended to the bottom.',
  '> See `SKILLS/ORCHESTRATION FRAMEWORK/panel-of-experts/PANEL_OPERATING_INSTRUCTIONS.md` for the persistence contract.',
  '',
  '<!-- entries -->',
  '',
].join('\n');

// ---------- pure helpers (testable) ----------

function generateShortId(len = SHORT_ID_LEN) {
  // crypto-backed 4-character lowercase alphanumeric
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += SHORT_ID_ALPHABET[bytes[i] % SHORT_ID_ALPHABET.length];
  }
  return out;
}

function slugifyTopic(input, max = MAX_SLUG_LEN) {
  if (input == null) return 'untitled';
  const s = String(input)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')          // strip diacritics
    .toLowerCase()
    .replace(/[\\/]+/g, '-')                  // path separators to dashes
    .replace(/[^a-z0-9]+/g, '-')              // collapse non-alphanum
    .replace(/-+/g, '-')                      // squash dashes
    .replace(/^-|-$/g, '');                    // trim dashes
  if (!s) return 'untitled';
  return s.length > max ? s.slice(0, max).replace(/-+$/, '') : s;
}

function todayUtc(date = new Date()) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function buildFilePath(opts) {
  const { root, date, panelType, topicSlug, shortId } = opts;
  const fileName = `${panelType}-${topicSlug}-${shortId}.md`;
  return {
    relDir: path.join(REVIEW_ROOT_REL, date),
    relPath: path.join(REVIEW_ROOT_REL, date, fileName),
    absDir: path.join(root, REVIEW_ROOT_REL, date),
    absPath: path.join(root, REVIEW_ROOT_REL, date, fileName),
    fileName,
  };
}

function ensureUniqueShortId(opts) {
  const { root, date, panelType, topicSlug, maxAttempts = 16 } = opts;
  for (let i = 0; i < maxAttempts; i++) {
    const id = generateShortId();
    const fp = buildFilePath({ root, date, panelType, topicSlug, shortId: id });
    if (!fs.existsSync(fp.absPath)) return id;
  }
  // Fallback: timestamp-augmented to guarantee uniqueness if entropy stalls
  return `${generateShortId(2)}${Date.now().toString(36).slice(-2)}`;
}

function frontmatter(meta) {
  const lines = ['---'];
  lines.push(`panel_type: ${quote(meta.panel_type)}`);
  lines.push(`artifact: ${quote(meta.artifact)}`);
  if (meta.source_identity) lines.push(`source_identity: ${quote(meta.source_identity)}`);
  lines.push(`topic_slug: ${quote(meta.topic_slug)}`);
  lines.push(`run_date: ${quote(meta.run_date)}`);
  lines.push(`run_id: ${quote(meta.run_id)}`);
  if (meta.challenge_depth != null) {
    lines.push(`challenge_depth: ${meta.challenge_depth}`);
  }
  if (Array.isArray(meta.active_experts)) {
    lines.push('active_experts:');
    for (const e of meta.active_experts) {
      lines.push(`  - ${quote(e)}`);
    }
  }
  lines.push(`persist_version: ${quote(meta.persist_version || '1.0.0')}`);
  lines.push('---');
  return lines.join('\n');
}

function quote(v) {
  if (v == null) return '""';
  const s = String(v);
  // Always quote — keeps colons/special chars safe in YAML.
  return `"${s.replace(/"/g, '\\"')}"`;
}

function section(title, body) {
  if (body == null || body === '') return `## ${title}\n\n_(none)_\n`;
  return `## ${title}\n\n${body.toString().trim()}\n`;
}

function renderJsonBlock(value) {
  return '```json\n' + JSON.stringify(value, null, 2) + '\n```';
}

function renderSoloReviews(soloReviews) {
  if (!Array.isArray(soloReviews) || soloReviews.length === 0) {
    return '_(no solo reviews captured)_';
  }
  return soloReviews
    .map((r, i) => {
      if (typeof r === 'string') return `### Expert ${i + 1}\n\n${r.trim()}`;
      if (r && typeof r === 'object') {
        const name = r.reviewer || r.expert || r.persona || `Expert ${i + 1}`;
        const body = r.review !== undefined && r.review !== null ? r.review : r.body || renderJsonBlock(r);
        const evidence = r.evidence_ref ? `\n\nEvidence: ${r.evidence_ref}` : '';
        return `### ${name}\n\n${typeof body === 'string' ? body.trim() : renderJsonBlock(body)}${evidence}`;
      }
      return `### Expert ${i + 1}\n\n${String(r)}`;
    })
    .join('\n\n');
}

function renderChallenges(challenges) {
  if (!challenges) return '_(challenge phase skipped)_';
  if (typeof challenges === 'string') return challenges.trim();
  if (Array.isArray(challenges)) {
    return challenges
      .map((c, i) => {
        if (typeof c === 'string') return `### Round ${i + 1}\n\n${c.trim()}`;
        return `### Round ${i + 1}\n\n${renderJsonBlock(c)}`;
      })
      .join('\n\n');
  }
  return renderJsonBlock(challenges);
}

function renderConvergence(report) {
  if (!report) return '_(no convergence report)_';
  if (typeof report === 'string') return report.trim();
  return renderJsonBlock(report);
}

function renderFeasibility(report) {
  if (!report) return '_(feasibility gate skipped)_';
  if (typeof report === 'string') return report.trim();
  return renderJsonBlock(report);
}

function renderMetadata(meta) {
  return renderJsonBlock(meta || {});
}

function renderMarkdown(report) {
  // `report` is the structured payload from the deliver step + persistence inputs.
  const meta = {
    panel_type: report.panel_type,
    artifact: report.artifact,
    source_identity: report.source_identity,
    topic_slug: report.topic_slug,
    run_date: report.run_date,
    run_id: report.run_id,
    challenge_depth: report.challenge_depth,
    active_experts: report.active_experts,
    persist_version: report.persist_version || '1.0.0',
  };

  const out = [];
  out.push(frontmatter(meta));
  out.push('');
  out.push(`# Panel Review — ${report.panel_type}`);
  out.push('');
  out.push(`**Artifact:** \`${report.artifact || '(unspecified)'}\``);
  out.push(`**Run ID:** \`${report.run_id}\``);
  out.push(`**Run Date (UTC):** ${report.run_date}`);
  if (Array.isArray(report.active_experts) && report.active_experts.length) {
    out.push(`**Active Experts:** ${report.active_experts.join(', ')}`);
  }
  out.push('');
  out.push(section('Briefing', report.briefing && typeof report.briefing === 'object' ? renderJsonBlock(report.briefing) : report.briefing || ''));
  out.push(section('Solo Reviews', renderSoloReviews(report.solo_reviews)));
  out.push(section('Challenge Rounds', renderChallenges(report.challenges)));
  if (report.council) out.push(section('Council', typeof report.council === 'string' ? report.council : renderJsonBlock(report.council)));
  if (report.concession) out.push(section('Concession', typeof report.concession === 'string' ? report.concession : renderJsonBlock(report.concession)));
  out.push(section('Convergence Report', renderConvergence(report.convergence)));
  out.push(section('Feasibility Verdict', renderFeasibility(report.feasibility)));
  if (report.phase_evidence) out.push(section('Phase Evidence', renderJsonBlock(report.phase_evidence)));
  out.push(section('Run Metadata', renderMetadata(report.run_metadata)));
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

function buildIndexLine(entry) {
  // entry: { date, panel_type, topic_slug, run_id, file_rel, depth, expert_count }
  const depthStr = entry.depth != null ? `depth=${entry.depth}` : 'depth=?';
  const expertStr = entry.expert_count != null ? `${entry.expert_count} experts` : '? experts';
  return `- ${entry.date} — ${entry.panel_type} — ${entry.topic_slug} — [link](${entry.link_path}) — ${depthStr} — ${expertStr}`;
}

function ensureIndexFile(absIndex) {
  if (!fs.existsSync(absIndex)) {
    fs.mkdirSync(path.dirname(absIndex), { recursive: true });
    fs.writeFileSync(absIndex, INDEX_HEADER, 'utf8');
  }
}

function appendIndex(root, entry) {
  const absIndex = path.join(root, REVIEW_ROOT_REL, INDEX_FILE);
  ensureIndexFile(absIndex);
  const line = buildIndexLine(entry);
  const current = fs.readFileSync(absIndex, 'utf8');
  // Append at end of file with single newline boundary.
  const trimmed = current.replace(/\s+$/, '');
  fs.writeFileSync(absIndex, trimmed + '\n' + line + '\n', 'utf8');
  return { absIndex, line };
}

function writePanelReport(opts) {
  const { absDir, absPath, content, dryRun } = opts;
  if (dryRun) return { wrote: false, absPath };
  fs.mkdirSync(absDir, { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');
  return { wrote: true, absPath };
}

// ---------- CLI plumbing ----------

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    const m = raw.match(/^--([^=]+?)(?:=(.*))?$/);
    if (!m) continue;
    const key = m[1];
    const val = m[2] == null ? true : m[2];
    args[key] = val;
  }
  return args;
}

function readReportFromCli(args) {
  const ref = args.report;
  if (ref == null || ref === true) {
    throw new Error('--report=<path|-> is required');
  }
  if (ref === '-') {
    // stdin (sync read)
    return JSON.parse(fs.readFileSync(0, 'utf8'));
  }
  return JSON.parse(fs.readFileSync(ref, 'utf8'));
}

async function run(opts) {
  const root = opts.root || process.cwd();
  const date = opts.date || todayUtc();
  const report = opts.report || {};
  const panelType = String(opts.panelType || report.panel_type || 'unknown-panel');
  const topicSlugRaw = opts.topicSlug || report.topic_slug || opts.artifact || report.artifact || 'untitled';
  const topicSlug = slugifyTopic(topicSlugRaw);
  const shortId = opts.shortId || ensureUniqueShortId({ root, date, panelType, topicSlug });

  // Resolve challenge_depth from CLI flag, report payload, or derive from challenges array length.
  const cliDepthRaw = opts.challengeDepth;
  const cliDepth = cliDepthRaw == null || cliDepthRaw === '' ? null : parseInt(cliDepthRaw, 10);
  const reportDepth = report.challenge_depth == null ? null : parseInt(report.challenge_depth, 10);
  const resolvedDepth = Number.isFinite(cliDepth) ? cliDepth
    : Number.isFinite(reportDepth) ? reportDepth
    : null;

  const fp = buildFilePath({ root, date, panelType, topicSlug, shortId });
  const enriched = Object.assign({}, report, {
    panel_type: panelType,
    topic_slug: topicSlug,
    run_id: shortId,
    run_date: new Date().toISOString(),
    artifact: opts.artifact || report.artifact || '',
    challenge_depth: resolvedDepth,
  });

  const md = renderMarkdown(enriched);
  const writeResult = writePanelReport({
    absDir: fp.absDir,
    absPath: fp.absPath,
    content: md,
    dryRun: opts.dryRun,
  });

  // Index entry
  const expertCount = Array.isArray(enriched.active_experts) ? enriched.active_experts.length : null;
  const indexEntry = {
    date,
    panel_type: panelType,
    topic_slug: topicSlug,
    run_id: shortId,
    link_path: path.posix.join(date, fp.fileName),
    depth: enriched.challenge_depth,
    expert_count: expertCount,
  };

  let indexResult = null;
  if (!opts.dryRun) {
    indexResult = appendIndex(root, indexEntry);
  }

  return {
    relPath: fp.relPath,
    absPath: fp.absPath,
    fileName: fp.fileName,
    shortId,
    topicSlug,
    date,
    wrote: writeResult.wrote,
    indexLine: indexResult ? indexResult.line : buildIndexLine(indexEntry),
  };
}

// ---------- main ----------

if (require.main === module) {
  (async () => {
    try {
      const args = parseArgs(process.argv.slice(2));
      const report = readReportFromCli(args);
      const result = await run({
        root: args.root || process.cwd(),
        date: args.date,
        report,
        panelType: args['panel-type'] || report.panel_type,
        topicSlug: args['topic-slug'] || report.topic_slug,
        shortId: args.shortid,
        artifact: args.artifact || report.artifact,
        challengeDepth: args['challenge-depth'],
        dryRun: !!args['dry-run'],
      });
      // Print the persisted path (consumed as `outputs.persisted_path` by the workflow).
      process.stdout.write(result.relPath + '\n');
      process.exit(0);
    } catch (err) {
      process.stderr.write(`[panel-persistence] ${err && err.message ? err.message : String(err)}\n`);
      process.exit(1);
    }
  })();
}

module.exports = {
  // pure helpers
  generateShortId,
  slugifyTopic,
  todayUtc,
  buildFilePath,
  ensureUniqueShortId,
  frontmatter,
  renderMarkdown,
  buildIndexLine,
  appendIndex,
  ensureIndexFile,
  writePanelReport,
  parseArgs,
  // orchestrator
  run,
  // constants (for tests)
  REVIEW_ROOT_REL,
  INDEX_FILE,
  INDEX_HEADER,
  SHORT_ID_LEN,
  MAX_SLUG_LEN,
};
