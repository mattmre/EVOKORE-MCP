'use strict';
const RESERVED_OPTIONS = Object.freeze(['factoryAdmission', 'factoryClaim', 'factoryExact']);
const FACTORY_SESSION = /^factory-[0-9a-f]{64}$/;
const FACTORY_WORKER = /^factory-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAMESPACE_ERROR = 'Factory worker namespace is reserved; use owner-bound factory_workitem operations';
const OPTIONS_ERROR = 'Factory worker options are reserved for owner-bound factory_workitem operations';
function sanitizeId(id) { return String(id == null ? '' : id).replace(/[^a-zA-Z0-9_-]/g, '_') || 'unknown'; }
function isFactoryIdentifier(id) { return sanitizeId(id).toLowerCase().startsWith('factory-'); }
function assertPublicWorkerIdentifiers(sessionId, workerId) {
  if (isFactoryIdentifier(sessionId) || (workerId !== undefined && isFactoryIdentifier(workerId))) throw new Error(NAMESPACE_ERROR);
}
function hasFactoryOptions(options) {
  return options !== null && typeof options === 'object' && RESERVED_OPTIONS.some(name => Object.hasOwn(options, name));
}
function assertPublicWorkerOptions(options) { if (hasFactoryOptions(options)) throw new Error(OPTIONS_ERROR); }
function isFactoryWorkerRecord(record) {
  if (!record || typeof record !== 'object') return false;
  return isFactoryIdentifier(record.workerId) || [record.workerScript, record.workerType, record.worker_type]
    .some(type => typeof type === 'string' && type.toLowerCase() === 'factory_role') || hasFactoryOptions(record.options);
}
function assertPublicWorkerRecord(record) { if (isFactoryWorkerRecord(record)) throw new Error(NAMESPACE_ERROR); }
function assertFactoryWorkerIdentifiers(sessionId, workerId) {
  if (typeof sessionId !== 'string' || !FACTORY_SESSION.test(sessionId)
    || (workerId !== undefined && (typeof workerId !== 'string' || !FACTORY_WORKER.test(workerId)))) throw new Error('Invalid canonical internal factory worker identity');
}
module.exports = { sanitizeId, isFactoryIdentifier, assertPublicWorkerIdentifiers, assertPublicWorkerOptions,
  isFactoryWorkerRecord, assertPublicWorkerRecord, assertFactoryWorkerIdentifiers };
