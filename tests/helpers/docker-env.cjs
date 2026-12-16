'use strict';
// S5-8: the test setup redirects HOME/USERPROFILE to a hermetic directory, which silently moves the docker CLI's default
// config (~/.docker) and so its context and credentials. Capture the incoming docker environment BEFORE that redirect, into
// EVOKORE_TEST_DOCKER_* variables a live-service gate reads. It does NOT export DOCKER_CONFIG suite-wide: only the gate hands these to the docker children it spawns.
// Pure: reads `env`/`home`, writes only to `env`, runs no process, touches no daemon.
const fs = require('node:fs');
const path = require('node:path');

function captureDockerEnv(env, home) {
  const config = env.DOCKER_CONFIG || (home ? path.join(home, '.docker') : '');
  const captured = {
    EVOKORE_TEST_DOCKER_CONFIG: config && fs.existsSync(config) ? config : '',
    EVOKORE_TEST_DOCKER_CONTEXT: env.DOCKER_CONTEXT || '',
    EVOKORE_TEST_DOCKER_HOST: env.DOCKER_HOST || '',
  };
  for (const [key, value] of Object.entries(captured)) { if (env[key] === undefined) env[key] = value; captured[key] = env[key]; } // an explicit caller value wins
  return captured;
}

module.exports = { captureDockerEnv };
