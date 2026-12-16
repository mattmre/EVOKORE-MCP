'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../..');
const EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']);
function loadPolicy(file = path.join(root, 'configs/model-routing.json')) {
  const policy = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (policy.version !== 1 || !policy.profiles || !Object.hasOwn(policy.profiles, policy.defaultProfile)) throw new Error('Invalid routing policy');
  return policy;
}
function definitionFor(skill, policy) {
  const definition = policy.definitions.find(d => d.path === skill || d.name === skill);
  if (skill && !definition) throw new Error(`Unclassified definition: ${skill}`);
  return definition;
}
function tierFor(profile, task, policy) {
  const tasks = Object.hasOwn(policy.profiles, profile) ? policy.profiles[profile] : undefined;
  const tier = tasks && Object.hasOwn(tasks, task || '') ? tasks[task] : undefined;
  if (!['cheap', 'standard', 'premium'].includes(tier)) throw new Error(`Unknown profile/task: ${profile}/${task}`);
  return tier;
}
// Concrete fallback map, also used to generate source model metadata. Native
// host precedence is handled by resolveControl, not by this build-time helper.
function resolveRoute({ skill, task, harness, profile, policy = loadPolicy() }) {
  const definition = definitionFor(skill, policy);
  const selectedTask = task || definition?.task;
  const selectedProfile = profile || process.env.EVOKORE_ROUTING_PROFILE || policy.defaultProfile;
  const tier = tierFor(selectedProfile, selectedTask, policy);
  const model = policy.harnesses[harness]?.[tier];
  if (!model) throw new Error(`No configured ${harness}/${tier} model; configure an available model before dispatch`);
  return { skill: definition?.name || null, task: selectedTask, profile: selectedProfile, tier, harness, model };
}
function token(value, name) {
  if (typeof value !== 'string' || !value.length || value.length > 200 || /^-/.test(value) || /[\s\x00-\x1f\x7f]/.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}
function resolveControl(input = {}) {
  const policy = input.policy || loadPolicy();
  const roles = policy.rolePolicy?.roles;
  if (!roles) throw new Error('Shared model-role policy is not configured');
  if (!Object.hasOwn(policy.harnesses, input.harness)) throw new Error('Unknown harness');
  const definition = definitionFor(input.skill, policy);
  const phase = input.phase && definition?.phases && Object.hasOwn(definition.phases, input.phase) ? definition.phases[input.phase] : undefined;
  if (input.phase && !phase) throw new Error('Unknown skill phase');
  const requestedRole = input.modelRole || phase?.modelRole;
  const task = input.task || phase?.task || (input.modelRole ? roles[input.modelRole]?.task : definition?.task);
  const modelRole = requestedRole || (!input.task && definition?.modelRole) || policy.rolePolicy.taskRoles[task];
  const role = Object.hasOwn(roles, modelRole || '') ? roles[modelRole] : undefined;
  if (!role) throw new Error(`Unknown model role: ${modelRole || '(missing)'}`);
  const selectedTask = task || role.task;
  const profile = input.profile || process.env.EVOKORE_ROUTING_PROFILE || policy.defaultProfile;
  const tier = tierFor(profile, selectedTask, policy);
  const authority = input.authority || 'native';
  if (!['native', 'evokore'].includes(authority)) throw new Error('Unknown routing authority');
  if (input.effort !== undefined && !EFFORTS.has(input.effort)) throw new Error('Unknown reasoning effort');
  if (input.nativeProfile !== undefined) {
    token(input.nativeProfile, 'native profile');
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(input.nativeProfile)) throw new Error('Invalid native profile name');
    if (!['omp', 'codex'].includes(input.harness)) throw new Error('Native profile adapter unavailable for this harness');
  }
  let selection;
  const warnings = [];
  if (input.model !== undefined) {
    selection = { source: 'operator', selector: token(input.model, 'model selector'), model: input.model, effort: input.effort || null, verified: false };
  } else if (authority === 'native') {
    const nativeRole = role.native?.[input.harness];
    selection = { source: nativeRole ? 'native-role' : 'native-default', selector: nativeRole ? `@${nativeRole}` : null, model: null, effort: input.effort || null, verified: false };
    if (!nativeRole) warnings.push('No verified per-role host adapter; the native host default/profile applies. The role guide is advisory.');
    else warnings.push('OMP child dispatch keeps native agent/role selection and retry settings. Inspect the actual child receipt; completion still requires caller validation.');
  } else {
    if (role.fallbackAllowed === false) throw new Error('No verified EVOKORE model binding for this capability; configure native selection or an explicit capable model');
    const route = resolveRoute({ task: selectedTask, harness: input.harness, profile, policy });
    selection = { source: 'evokore', selector: route.model, model: route.model, effort: input.effort || (tier === 'cheap' ? 'low' : tier === 'standard' ? 'medium' : 'high'), verified: false };
  }
  if (input.harness === 'omp' && selection.effort !== null) warnings.push('Native OMP child execution refuses separate exact effort; supply a complete native --model selector. EVOKORE tier defaults with a separate effort are not executable through this adapter.');
  return { skill: definition?.name || null, task: selectedTask, modelRole, phase: input.phase || null, profile, recommendedTier: tier, harness: input.harness, authority, nativeProfile: input.nativeProfile || null, kind: role.kind || 'chat', guide: role.guide, invariants: definition?.invariants || [], selection, warnings };
}
function planDecision(input = {}) {
  const policy = input.policy || loadPolicy();
  const allowed = policy.rolePolicy?.decision?.signals || [];
  const signals = input.signals || [];
  if (!Array.isArray(signals) || signals.length > allowed.length || signals.some(s => !allowed.includes(s)) || new Set(signals).size !== signals.length) throw new Error('Invalid decision signals');
  const work = resolveControl({ ...input, policy });
  if (!signals.length) return { status: 'ready', method: 'rules', work };
  // Decision work cannot alter permissions, acceptance criteria or panel depth.
  // Never execute a provider, retry or grant an approval from this helper.
  const decision = resolveControl({ harness: input.harness, profile: input.profile, authority: input.authority, nativeProfile: input.nativeProfile, model: input.model, effort: input.effort, modelRole: policy.rolePolicy.decision.modelRole, policy });
  return { status: 'decision-required', method: 'configured-decision-role', signals, work, decision, responseSchema: { type: 'object', additionalProperties: false, required: ['action', 'modelRole', 'reason'], properties: { action: { type: 'string', enum: ['dispatch', 'clarify', 'stop'] }, modelRole: { enum: [...Object.keys(policy.rolePolicy.roles), null] }, reason: { type: 'string', minLength: 1, maxLength: 240 } }, oneOf: [{ properties: { action: { const: 'dispatch' }, modelRole: { type: 'string' } } }, { properties: { action: { enum: ['clarify', 'stop'] }, modelRole: { type: 'null' } } }] }, constraints: ['Return a proposal only; the caller validates it before dispatch.', 'Do not change task scope, acceptance criteria, panel depth, permissions or approvals.', 'No automatic retry or premium fallback.'] };
}
function getRoleStatus({ harness, policy = loadPolicy() } = {}) {
  if (harness && !Object.hasOwn(policy.harnesses, harness)) throw new Error('Unknown harness');
  if (!policy.rolePolicy) throw new Error('Shared model-role policy is not configured');
  const covered = policy.definitions.filter(d => Object.hasOwn(policy.rolePolicy.roles, d.modelRole)).length;
  const hosts = harness ? [harness] : Object.keys(policy.harnesses);
  return { status: 'native-bindings-unverified', precedence: ['explicit per-run model/effort', 'native harness role or profile', 'EVOKORE map only with authority=evokore'], definitions: policy.definitions.length, covered, modelRoles: Object.keys(policy.rolePolicy.roles), decision: policy.rolePolicy.decision, harnesses: Object.fromEntries(hosts.map(h => [h, { adapter: h === 'omp' ? 'native-child-task' : h === 'grok' ? 'unavailable-launcher' : 'native-default-or-explicit-model', verified: false, ...(h === 'omp' ? { executionScope: 'fresh-headless-cli', separateEffort: false, asyncChildAcceptance: false } : {}) }])), setup: ['Inspect and configure native model roles/profiles and retry fallbacks before execution.', 'OMP users keep their native role choices; EVOKORE does not replace home settings.', 'OMP task children use native context scoping; include required project instructions in the bounded task rather than assuming parent AGENTS.md is forwarded.', 'Connecting MCP does not switch the caller model. Verify the effective model with a real native receipt.'], authorityBoundary: 'Model roles are separate from RBAC authorization roles; this tool grants no permissions.' };
}
module.exports = { loadPolicy, resolveRoute, resolveControl, planDecision, getRoleStatus, root };
