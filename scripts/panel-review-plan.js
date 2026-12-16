#!/usr/bin/env node
'use strict';

// Native harness handoff only: no model invocation, shell evaluation or authority grant.
const fs = require('node:fs');

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value;
}

function reportBody(value, label) {
  // Concise explicit no-findings is valid. A missing body is not a completed review.
  if (typeof value === 'string' && value.trim()) return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) return value;
  throw new Error(`${label} requires a nonempty report body`);
}

function buildPlan(value) {
  const input = object(value, 'inputs');
  for (const key of ['panel_type', 'artifact', 'source_identity']) {
    if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(`${key} is required`);
  }
  const depth = input.challenge_depth ?? 1;
  if (![1, 3, 5].includes(depth)) throw new Error('challenge_depth must be 1, 3 or 5');
  for (const key of ['skip_challenge', 'skip_feasibility', 'persist']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  }
  const skipChallenge = input.skip_challenge ?? false;
  const skipFeasibility = input.skip_feasibility ?? true;
  if (!skipFeasibility && (typeof input.feasibility_reason !== 'string' || !input.feasibility_reason.trim())) {
    throw new Error('Separate feasibility requires a named feasibility_reason');
  }
  const active = ['convene', 'brief', 'solo-reviews'];
  const skipped = [];
  for (let round = 1; round <= 5; round++) {
    (skipChallenge || round > depth ? skipped : active).push(`challenge-round-${round}`);
  }
  (skipChallenge || depth < 3 ? skipped : active).push('council');
  (skipChallenge || depth < 5 ? skipped : active).push('concession');
  active.push('converge');
  (skipFeasibility ? skipped : active).push('feasibility');
  active.push('deliver');
  (input.persist === false ? skipped : active).push('persist');
  return {
    version: 1,
    inputs: { ...input, challenge_depth: depth, skip_challenge: skipChallenge, skip_feasibility: skipFeasibility, persist: input.persist ?? true },
    active_steps: active,
    skipped_steps: skipped,
    skipped_outputs: Object.fromEntries(skipped.map(id => [id, null])),
    execution: 'native harness; plan is not execution or reviewer authentication',
  };
}

function assembleReport(value) {
  const receipt = object(value, 'receipt');
  const plan = buildPlan(receipt.inputs);
  const results = object(receipt.results, 'results');
  // Explicitly skipped phases cannot be promoted into completed review evidence.
  for (const id of plan.skipped_steps) {
    if (results[id] !== undefined && results[id] !== null) throw new Error(`Result supplied for skipped phase ${id}`);
  }
  const performed = [];
  for (const id of plan.active_steps.filter(id => !['deliver', 'persist'].includes(id))) {
    const result = object(results[id], `results.${id}`);
    if (result.status !== 'completed' || result.source_identity !== plan.inputs.source_identity) {
      throw new Error(`${id} requires completed, source-bound evidence`);
    }
    if (typeof result.evidence_ref !== 'string' || !result.evidence_ref.trim()) throw new Error(`${id} requires evidence_ref`);
    reportBody(result.report, id);
    performed.push(id);
  }
  const reviews = results['solo-reviews'].reviews;
  if (!Array.isArray(reviews) || reviews.length === 0) throw new Error('Solo reviews require actual reviewer records');
  for (const review of reviews) {
    object(review, 'review');
    if (typeof review.reviewer !== 'string' || !review.reviewer.trim() || typeof review.evidence_ref !== 'string' || !review.evidence_ref.trim()) {
      throw new Error('Each review requires reviewer and evidence_ref');
    }
    reportBody(review.review, 'review');
  }
  const report = {
    panel_type: plan.inputs.panel_type,
    artifact: plan.inputs.artifact,
    source_identity: plan.inputs.source_identity,
    phase_evidence: Object.fromEntries(performed.map(id => [id, {
      status: results[id].status,
      source_identity: results[id].source_identity,
      evidence_ref: results[id].evidence_ref,
    }])),
    topic_slug: plan.inputs.topic_slug ?? '',
    challenge_depth: plan.inputs.challenge_depth,
    active_experts: reviews.map(review => review.reviewer),
    briefing: results.brief.report ?? null,
    solo_reviews: reviews,
    challenges: performed.filter(id => id.startsWith('challenge-round-')).map(id => results[id].report ?? null),
    council: results.council?.report ?? null,
    concession: results.concession?.report ?? null,
    convergence: results.converge.report ?? null,
    feasibility: plan.inputs.skip_feasibility ? null : results.feasibility.report ?? null,
    run_metadata: {
      requested_depth: plan.inputs.challenge_depth,
      actual_challenge_rounds: performed.filter(id => id.startsWith('challenge-round-')).length,
      performed_steps: performed,
      skipped_steps: plan.skipped_steps,
      skip_challenge: plan.inputs.skip_challenge,
      skip_feasibility: plan.inputs.skip_feasibility,
      council_run: performed.includes('council'),
      concession_run: performed.includes('concession'),
      persistence: 'not performed by assembler',
      evidence_validation: 'receipt shape and source binding only; reviewer authenticity and correctness require independent verification',
    },
  };
  return report;
}

module.exports = { buildPlan, assembleReport };
if (require.main === module) {
  try {
    const [mode, file, ...extra] = process.argv.slice(2);
    if (!['--plan', '--assemble'].includes(mode) || !file || extra.length) throw new Error('Usage: panel-review-plan.js --plan|--assemble <json-file|->');
    const value = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
    process.stdout.write(JSON.stringify(mode === '--plan' ? buildPlan(value) : assembleReport(value), null, 2) + '\n');
  } catch (error) {
    // Do not print caller-controlled JSON, paths or receipt content on failure.
    process.stderr.write(`Panel handoff failed: ${error instanceof SyntaxError ? 'invalid JSON' : error.message}\n`);
    process.exitCode = 1;
  }
}
