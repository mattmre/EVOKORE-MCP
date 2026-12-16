#!/usr/bin/env node
'use strict';
const { launchChild } = require('../routing/omp-child');
function send(msg) { if (typeof process.send === 'function') process.send(msg); }
(async () => {
  send({ type: 'start', workerId: process.env.WORKER_ID });
  try {
    const options = JSON.parse(process.env.WORKER_OPTIONS || '{}');
    if (options.control?.authority !== 'native' || options.control?.harness !== 'omp' || options.control?.selection?.model !== null)
      throw new Error('Only native OMP role execution is supported');
    const assessment = await launchChild(options.control, options.prompt);
    // Keep the complete native assessment/output. The factory retains it in blobs;
    // actual execution completion still does not grant quality or human approval.
    send({ type: assessment.executionCompleted === true ? 'complete' : 'error', result: assessment,
      ...(assessment.executionCompleted === true ? {} : { error: 'Native role execution did not complete' }) });
    process.exitCode = assessment.executionCompleted === true ? 0 : 1;
  } catch (error) { send({ type: 'error', error: error.message || String(error) }); process.exitCode = 1; }
  if (process.connected) process.disconnect();
})();
