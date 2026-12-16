/** Loaded explicitly by the fresh headless OMP CLI; no SDK npm dependency. */
import fs from 'node:fs';
import path from 'node:path';

const record = (value: any) => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: any) => typeof value === 'string' && value.trim().length > 0;

export function readChildRequest(file: string) {
  if (!nonempty(file) || !path.isAbsolute(file)) throw new Error('An absolute private child request file is required');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 128000) throw new Error('Child request must be a bounded regular file');
  const request = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!record(request) || request.version !== 1 || typeof request.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.requestId || '')
    || request.toolCallId !== 'evokore-' + request.requestId) throw new Error('Invalid child request binding');
  if (request.receiptPath !== path.join(path.dirname(file), 'result.json')) throw new Error('Receipt must belong to the private invocation directory');
  const control = request.control;
  if (!record(control) || control.harness !== 'omp' || control.kind !== 'chat'
    || typeof control.modelRole !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(control.modelRole) || !record(control.selection)
    || !['native-role', 'native-default', 'operator', 'evokore'].includes(control.selection.source)) throw new Error('Invalid OMP child control');
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || Buffer.byteLength(request.prompt) > 12000) throw new Error('Invalid bounded child prompt');
  const selector = control.selection.selector;
  if (selector !== null && (typeof selector !== 'string' || !selector.length || selector.length > 200 || /^-/.test(selector) || /[\s\x00-\x1f\x7f]/.test(selector))) throw new Error('Invalid child model selector');
  if (['native-role', 'operator', 'evokore'].includes(control.selection.source) && !nonempty(selector)) throw new Error('Selected child role requires a native model selector');
  if (control.selection.source === 'native-role' && !selector.startsWith('@')) throw new Error('Native role must use a role alias');
  if (control.selection.source === 'native-default' && selector !== null) throw new Error('Native default must not override model selection');
  return request;
}

/** One native permission-wrapped task. Never prompt the helper or rewrite a spawn hook. */
export async function executeNativeChild(request: any, api: any, ctx: any) {
  const envelope: any = { version: 1, requestId: request.requestId, toolCallId: request.toolCallId, sessionId: 'not-created' };
  let helper: any, manager: any, ownerId: string | undefined, unregister: any;
  try {
    if (ctx.hasUI !== false || ctx.mode !== 'json') throw new Error('This adapter requires its dedicated fresh headless JSON CLI; embedded/ACP use is unsupported');
    const sdk = api.pi;
    if (!sdk?.createAgentSession || !sdk?.settings?.overlay || !sdk?.SessionManager?.inMemory) throw new Error('Installed OMP lacks the public child SDK');
    const control = request.control;
    if (control.selection.effort !== null && control.selection.effort !== undefined) throw new Error('Separate OMP effort overrides are unsupported by this native task adapter; use a complete native model selector such as @memory:low');
    const agentName = 'evokore-' + control.modelRole;
    const overrides: Record<string, any> = {};
    if (['operator', 'evokore'].includes(control.selection.source)) {
      if (!nonempty(control.selection.selector)) throw new Error('Explicit child selection requires a model selector');
      overrides['task.agentModelOverrides'] = { [agentName]: control.selection.selector };
    }
    const nativeSettings = sdk.settings.overlay(overrides);
    const fallback: any = {
      name: agentName, description: 'EVOKORE shared role; native definitions and settings take precedence',
      systemPrompt: 'Complete the supplied task and its acceptance checks. Preserve all skill requirements, including panel depth. Report evidence and unresolved failures. This role grants no additional permissions.',
      source: 'user', blocking: true,
    };
    if (control.selection.source === 'native-role') fallback.model = [control.selection.selector];
    let nativeRoleSeen = false, nativePreSpawnRole: string | null = null, observing = false, observations = 0;
    const helperId = 'evokore-helper-' + request.requestId;
    const observer = (extension: any) => extension.on('before_subagent_spawn', (event: any, context: any) => {
      if (!observing || context?.agent?.id !== helperId || event.agent !== agentName || event.invocationKind !== 'task') return;
      observations++;
      nativeRoleSeen = true; nativePreSpawnRole = event.modelRole ?? null;
      // Observation only: changing patterns here would lose native retry-role identity.
    });
    helper = await sdk.createAgentSession({
      cwd: ctx.cwd, model: ctx.model, modelRegistry: ctx.modelRegistry, settings: nativeSettings,
      sessionManager: sdk.SessionManager.inMemory(ctx.cwd), agentId: helperId,
      bindProcessState: false, hasUI: false, inheritedSessionAgents: [fallback], extensions: [observer],
      // This unprompted mediator needs no generated skill-description catalog.
      // Native discovery remains intact; children build their own native prompts.
      systemPrompt: 'Mechanical native task dispatch; never perform a model turn.',
    });
    const session = helper.session;
    envelope.sessionId = session.sessionManager.getSessionId();
    ownerId = session.getAgentId(); manager = session.asyncJobManager;
    if (manager) {
      if (!ownerId || typeof manager.registerDeliverySink !== 'function' || typeof manager.waitForOwnerJobs !== 'function') throw new Error('Native async lifecycle APIs are unavailable');
      // Prevent native async completion from waking a premium helper model.
      unregister = manager.registerDeliverySink(ownerId, () => {});
    }
    const task = session.getToolForEvalBridge('task');
    if (!task || typeof task.execute !== 'function') throw new Error('Native permission-wrapped task tool is unavailable');
    const item = { name: 'evokore-child-' + request.requestId, agent: agentName, task: request.prompt, solutionSpace: 'Complete only the supplied task and preserve its acceptance criteria.' };
    // Native internal task calls accept the flat form under either batch setting.
    // Omit execution context: the native wrapper inherits native approvals and fails closed without UI.
    observing = true;
    try { envelope.nativeToolResult = await task.execute(request.toolCallId, item); }
    finally { observing = false; }
    if (observations > 1) throw new Error('Ambiguous native child role observations');
    envelope.actualContext = { requestId: request.requestId, toolCallId: request.toolCallId, sessionId: envelope.sessionId,
      ...(nativeRoleSeen ? { nativePreSpawnRole } : {}) };
  } catch (error: any) { envelope.error = { message: error?.message || String(error) }; }
  finally {
    try {
      if (manager && ownerId) {
        const jobs = manager.getAllJobs({ ownerId });
        const ids = jobs.map((job: any) => job.id);
        manager.acknowledgeDeliveries(ids);
        const cancelledJobIds = ids.filter((id: string) => manager.cancel(id, { ownerId }) === true);
        await manager.waitForOwnerJobs(ownerId);
        manager.consumeJobResults(ids);
        envelope.cleanup = { status: 'settled', ownerId, jobIds: ids, cancelledJobIds };
      }
    } catch (error: any) { envelope.error = { message: 'Native child cleanup failed: ' + (error?.message || String(error)) }; }
    finally {
      try { if (unregister) unregister(); }
      catch (error: any) { envelope.error = { message: 'Native delivery cleanup failed: ' + (error?.message || String(error)) }; }
      try { if (helper) await helper.session.dispose(); }
      catch (error: any) { envelope.error = { message: 'Native helper disposal failed: ' + (error?.message || String(error)) }; }
    }
  }
  return envelope;
}

// Native print mode emits session_start even with no prompt. Empty stdin means
// missing/failed extension loading cannot fall through into a parent model turn.
let started = false;
export default function registerChildAdapter(api: any) {
  api.on('session_start', async (_event: any, ctx: any) => {
    if (started || ctx.agent?.kind !== 'main') return;
    started = true;
    const request = readChildRequest(process.env.EVOKORE_OMP_CHILD_REQUEST || '');
    delete process.env.EVOKORE_OMP_CHILD_REQUEST;
    const result = await executeNativeChild(request, api, ctx);
    fs.writeFileSync(request.receiptPath, JSON.stringify(result), { flag: 'wx', mode: 0o600 });
  });
}