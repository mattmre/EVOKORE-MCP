'use strict';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => isRecord(value) && Object.hasOwn(value, key) ? value[key] : undefined;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const BINDING_KEYS = ['requestId', 'sessionId', 'toolCallId'];

/**
 * Assess the result of one permission-wrapped native OMP task invocation.
 * Context/correlation are adapter-owned invocation metadata, never model arguments.
 * The settled native tool Promise is the terminal boundary; async.running is pending.
 * No model routing, permission changes, filesystem reads or quality validation occur here.
 */
function assessChildResult(nativeResult, actualContext, expectedCorrelation) {
  const base = {
    status: 'invalid', executionCompleted: false, validation: { status: 'caller-required' },
    correlation: {}, roleCheck: 'unobserved',
  };
  const finish = (status, reason, fields = {}) => ({ ...base, ...fields, status, reason, executionCompleted: status === 'completed' });
  if (!isRecord(actualContext) || !isRecord(expectedCorrelation)) return finish('invalid', 'missing-invocation-binding');
  for (const key of BINDING_KEYS) {
    const actual = own(actualContext, key), expected = own(expectedCorrelation, key);
    if (!nonempty(actual) || !nonempty(expected) || actual !== expected) return finish('invalid', 'invocation-binding-mismatch');
    base.correlation[key] = actual;
  }
  const expectedChildId = own(expectedCorrelation, 'childId');
  if (expectedChildId !== undefined && !nonempty(expectedChildId)) return finish('invalid', 'invalid-expected-child-id');
  const nativePreSpawnRole = own(actualContext, 'nativePreSpawnRole');
  if (nativePreSpawnRole !== undefined && nativePreSpawnRole !== null && !nonempty(nativePreSpawnRole)) return finish('invalid', 'invalid-native-pre-spawn-role');
  if (nativePreSpawnRole !== undefined) base.nativePreSpawnRole = nativePreSpawnRole;

  if (!isRecord(nativeResult)) return finish('invalid', 'invalid-native-tool-result');
  const toolError = own(nativeResult, 'isError');
  if (toolError !== undefined && typeof toolError !== 'boolean') return finish('invalid', 'invalid-native-tool-error-flag');
  if (toolError === true) return finish('failed', 'native-tool-error', { content: own(nativeResult, 'content') });
  const details = own(nativeResult, 'details'), results = own(details, 'results');
  const detailsError = own(details, 'isError');
  if (detailsError !== undefined && typeof detailsError !== 'boolean') return finish('invalid', 'invalid-native-details-error-flag');
  if (detailsError === true) return finish('failed', 'native-tool-error', { content: own(nativeResult, 'content') });
  if (!Array.isArray(results)) return finish('invalid', 'missing-native-child-results');

  const asyncState = own(details, 'async');
  if (asyncState !== undefined) {
    if (!isRecord(asyncState) || own(asyncState, 'state') !== 'running' || !nonempty(own(asyncState, 'jobId')) || results.length !== 0) {
      return finish('invalid', 'invalid-native-async-result');
    }
    return finish('pending', 'native-child-running', { jobId: own(asyncState, 'jobId') });
  }
  if (results.length !== 1 || !isRecord(results[0])) return finish('invalid', 'expected-single-native-child-result');
  const child = results[0], childId = own(child, 'id');
  if (!nonempty(childId) || (expectedChildId !== undefined && childId !== expectedChildId)) return finish('invalid', 'native-child-binding-mismatch');
  base.correlation.childId = childId;

  const fields = {};
  for (const key of ['modelRole', 'resolvedModel', 'resolvedModelIdentity', 'resolvedThinkingLevel', 'outputPath', 'error', 'stderr']) {
    const value = own(child, key);
    if (value !== undefined && (typeof value !== 'string' || (!['error', 'stderr'].includes(key) && !nonempty(value)))) {
      return finish('invalid', 'invalid-native-' + key);
    }
    if (value !== undefined) fields[key] = value;
  }
  for (const key of ['resolvedModelIsFallback', 'truncated']) {
    const value = own(child, key);
    if (value !== undefined && typeof value !== 'boolean') return finish('invalid', 'invalid-native-' + key);
    if (value !== undefined) fields[key] = value;
  }
  const role = own(child, 'modelRole');
  if (nativePreSpawnRole !== undefined) {
    const matches = nativePreSpawnRole === null ? role === undefined : role === nativePreSpawnRole;
    base.roleCheck = matches ? 'matched' : 'mismatch';
    if (!matches) return finish('invalid', 'native-pre-spawn-role-mismatch', fields);
  }
  const exitCode = own(child, 'exitCode'), aborted = own(child, 'aborted'), output = own(child, 'output');
  if (!Number.isInteger(exitCode)) return finish('invalid', 'invalid-native-child-exit', fields);
  if (typeof aborted !== 'boolean') return finish('invalid', 'invalid-native-child-aborted', fields);
  if (typeof output !== 'string') return finish('invalid', 'invalid-native-child-output', fields);
  Object.assign(fields, { exitCode, aborted, output });
  if (aborted) return finish('aborted', 'native-child-aborted', fields);
  if (exitCode !== 0) return finish('failed', 'native-child-failed', fields);
  if (nonempty(fields.error)) return finish('invalid', 'conflicting-native-child-error', fields);
  if (!nonempty(fields.resolvedModelIdentity)) return finish('invalid', 'missing-native-serving-identity', fields);
  return finish('completed', 'native-child-completed', fields);
}

module.exports = { assessChildResult };
