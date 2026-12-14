// this_file: saldeo/browser.js
import {
  ArgumentError, AuthRequiredError, CommandExecutionError, TimeoutError,
} from '@jackwener/opencli/errors';
import { LOGIN, SALDEO } from './selectors.js';

const WAIT_SECONDS = 15;
const POLL_DELAY_MS = 150;
const LOGIN_HINT = 'log in to SaldeoSMART in this Chrome profile';

function authRequired() {
  return new AuthRequiredError(SALDEO.domain, 'SaldeoSMART login is required.', LOGIN_HINT);
}

export async function saldeoEvaluate(page, func, ...args) {
  try {
    return await page.evaluate(func, ...args);
  } catch (error) {
    if (error?.code === 'AUTH_REQUIRED') throw authRequired();
    if (error?.code === 'TIMEOUT') throw new TimeoutError('Saldeo page', WAIT_SECONDS);
    throw new CommandExecutionError('Could not read the SaldeoSMART page.');
  }
}

// Browser callback. Authentication probes inspect attributes, never field values.
function readState(passwordSelector) {
  return {
    origin: location.origin,
    path: location.pathname,
    login: Boolean(document.querySelector(passwordSelector)),
  };
}

export async function requireSaldeo(page, path) {
  const state = await saldeoEvaluate(page, readState, LOGIN.password);
  if (state?.origin !== SALDEO.origin) {
    throw new ArgumentError('The browser is outside the SaldeoSMART origin.');
  }
  if (state.login || LOGIN.path.test(state.path)) throw authRequired();
  if (path && state.path !== path) {
    throw new CommandExecutionError('SaldeoSMART did not open the expected page.');
  }
}

export function saldeoUrl(value, expectedPath) {
  let url;
  try {
    url = new URL(value, SALDEO.origin);
  } catch {
    throw new ArgumentError('Expected a SaldeoSMART URL.');
  }
  if (url.origin !== SALDEO.origin || url.username || url.password) {
    throw new ArgumentError('Expected a URL on the SaldeoSMART origin.');
  }
  if (expectedPath && url.pathname !== expectedPath) {
    throw new ArgumentError('Expected the designated SaldeoSMART page.');
  }
  return url;
}

export async function navigateSaldeo(page, value, expectedPath) {
  const url = saldeoUrl(value, expectedPath);
  try {
    await page.goto(url.href);
  } catch (error) {
    if (error?.code === 'TIMEOUT') throw new TimeoutError('Saldeo page', WAIT_SECONDS);
    throw new CommandExecutionError('Could not open the SaldeoSMART page.');
  }
  await requireSaldeo(page, url.pathname);
}

export async function pollSaldeo(page, read, args, ready, label, seconds = WAIT_SECONDS) {
  const deadline = Date.now() + seconds * 1000;
  do {
    await requireSaldeo(page);
    const result = await saldeoEvaluate(page, read, ...args);
    if (ready(result)) return result;
    await new Promise((resolve) => setTimeout(resolve, POLL_DELAY_MS));
  } while (Date.now() < deadline);
  throw new TimeoutError(label, seconds);
}
