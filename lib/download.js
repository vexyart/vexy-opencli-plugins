// this_file: lib/download.js
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  ArgumentError, AuthRequiredError, CommandExecutionError, TimeoutError,
} from '@jackwener/opencli/errors';
import { assertHost, httpsUrl } from './guard.js';

const MAX_PDF_SIZE = 20 * 1024 * 1024;
const RAW_CHUNK_SIZE = 72 * 1024; // At most 96 KiB after base64 encoding.
const MAX_REDIRECTS = 8;
const DOWNLOAD_TIMEOUT = 30_000;
const STRIPE_DOWNLOAD_HOSTS = ['pay.stripe.com', 'invoice.stripe.com', 'files.stripe.com'];
// Orb's asset host redirects to this one bucket.
const ORB_ASSET_REDIRECTS = { 'assets.withorb.com': 'orb-prod-assets.s3.amazonaws.com' };
const STRIPE_S3_HOST = /^(?:[a-z0-9][a-z0-9.-]*\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/;

function redirectUrl(value, current, startingHost, allowedHosts) {
  let target;
  try {
    target = httpsUrl(new URL(value, current));
  } catch {
    throw new CommandExecutionError('The PDF service returned an invalid HTTPS redirect.');
  }
  const stripe = startingHost === 'pay.stripe.com';
  if (stripe && !target.port && STRIPE_S3_HOST.test(target.hostname)) {
    // Stripe issues a URL to a dynamically selected S3 bucket. Keep the
    // exception scoped to its exact invoice host and never forward credentials.
    return target;
  }
  if (!target.port && ORB_ASSET_REDIRECTS[startingHost] === target.hostname) return target;
  try {
    return assertHost(target, stripe ? [...allowedHosts, ...STRIPE_DOWNLOAD_HOSTS] : allowedHosts);
  } catch {
    throw new CommandExecutionError('The PDF service redirected outside the billing allow-list.');
  }
}

function outputPath(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
    throw new ArgumentError('--out must be an absolute file path.');
  }
  return resolve(value);
}

export async function ensureOutDir(value) {
  const out = outputPath(value);
  let parent;
  try {
    parent = await stat(dirname(out));
  } catch {
    throw new ArgumentError('The PDF output parent directory must already exist.');
  }
  if (!parent.isDirectory()) throw new ArgumentError('The PDF output parent must be a directory.');
  return out;
}

async function publishPdf(buffer, out) {
  if (!buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw new CommandExecutionError('The download did not contain a PDF.');
  }
  let staging;
  try {
    staging = await mkdtemp(join(dirname(out), '.vexy-pdf-'));
    const temporary = join(staging, 'document.pdf');
    await writeFile(temporary, buffer, { flag: 'wx', mode: 0o600 });
    await link(temporary, out);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new CommandExecutionError('The PDF output file already exists.');
    }
    throw new CommandExecutionError('Could not write the PDF output file.');
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
  return {
    path: out,
    bytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
  };
}

// These browser callbacks are serialized by OpenCLI. Keep them closure-free.
function beginInPage(key) {
  globalThis[key] = { controller: new AbortController(), data: null };
}

async function prepareInPage(value, key, maxBytes, timeout) {
  const url = new URL(value);
  if (url.origin !== location.origin) return { error: 'foreign' };
  const lease = globalThis[key];
  if (!lease) return { error: 'closed' };
  const signal = AbortSignal.any([AbortSignal.timeout(timeout), lease.controller.signal]);
  signal.addEventListener('abort', () => {
    if (globalThis[key] === lease) delete globalThis[key];
  }, { once: true });
  let response;
  try {
    response = await fetch(url.href, {
      method: 'GET', credentials: 'include', redirect: 'error', signal,
    });
  } catch {
    return { error: signal.aborted ? 'timeout' : 'fetch' };
  }
  if (!response.ok) return { status: response.status };
  if (!response.body) return { error: 'size' };
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel();
    return { error: 'size' };
  }
  const reader = response.body.getReader();
  const parts = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      size += chunk.length;
      if (size > maxBytes) {
        await reader.cancel();
        return { error: 'size' };
      }
      parts.push(chunk);
    }
  } catch {
    return { error: signal.aborted ? 'timeout' : 'fetch' };
  } finally {
    reader.releaseLock();
  }
  if (globalThis[key] !== lease || signal.aborted) {
    return { error: 'closed' };
  }
  const data = new Uint8Array(size);
  let position = 0;
  for (const part of parts) {
    data.set(part, position);
    position += part.length;
  }
  lease.data = data;
  return { size };
}

function readInPage(key, offset, length) {
  const data = globalThis[key]?.data;
  if (!data) return null;
  const chunk = data.subarray(offset, offset + length);
  let binary = '';
  for (let i = 0; i < chunk.length; i += 0x8000) {
    binary += String.fromCharCode(...chunk.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function removeInPage(key) {
  const lease = globalThis[key];
  delete globalThis[key];
  lease?.controller.abort();
  return true;
}

async function evaluateDownload(page, fn, ...args) {
  try {
    return await page.evaluate(fn, ...args);
  } catch (error) {
    if (error?.code === 'TIMEOUT') throw new TimeoutError('PDF download', DOWNLOAD_TIMEOUT / 1000);
    throw new CommandExecutionError('The browser could not read the PDF download.');
  }
}

export async function fetchPdfInPage(page, value, outPath) {
  const out = await ensureOutDir(outPath);
  const url = httpsUrl(value);
  const key = `__vexy_pdf_${randomUUID()}`;
  try {
    await evaluateDownload(page, beginInPage, key);
    const meta = await evaluateDownload(page, prepareInPage, url.href, key, MAX_PDF_SIZE, DOWNLOAD_TIMEOUT);
    if (meta?.error === 'foreign') {
      throw new ArgumentError('An in-page PDF download must be same-origin.');
    }
    if (meta?.error === 'timeout' || meta?.error === 'closed') throw new TimeoutError('PDF download', DOWNLOAD_TIMEOUT / 1000);
    if (meta?.error === 'fetch') throw new CommandExecutionError('The browser could not fetch the PDF.');
    if (meta?.status === 401 || meta?.status === 403) throw new AuthRequiredError(url.hostname);
    if (meta?.status) throw new CommandExecutionError(`The PDF request returned HTTP ${meta.status}.`);
    const size = meta?.size;
    if (!Number.isInteger(size) || size < 5 || size > MAX_PDF_SIZE) {
      throw new CommandExecutionError('The PDF download returned an invalid size.');
    }
    const parts = [];
    for (let offset = 0; offset < size; offset += RAW_CHUNK_SIZE) {
      const length = Math.min(RAW_CHUNK_SIZE, size - offset);
      const encoded = await evaluateDownload(page, readInPage, key, offset, length);
      if (typeof encoded !== 'string' || encoded.length !== Math.ceil(length / 3) * 4) {
        throw new CommandExecutionError('The PDF transfer returned an invalid chunk.');
      }
      const chunk = Buffer.from(encoded, 'base64');
      if (chunk.length !== length) {
        throw new CommandExecutionError('The PDF transfer returned an invalid chunk size.');
      }
      parts.push(chunk);
    }
    return await publishPdf(Buffer.concat(parts), out);
  } finally {
    await page.evaluate(removeInPage, key).catch(() => {});
  }
}

async function nodeResponse(first, allowedHosts) {
  let url = first;
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    let response;
    try {
      response = await fetch(url.href, {
        method: 'GET', credentials: 'omit', redirect: 'manual', signal,
      });
    } catch (error) {
      if (signal.aborted || error?.name === 'TimeoutError') {
        throw new TimeoutError('PDF download', DOWNLOAD_TIMEOUT / 1000);
      }
      throw new CommandExecutionError('The PDF download could not connect.');
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) break;
    url = redirectUrl(location, url, first.host, allowedHosts);
  }
  throw new CommandExecutionError('The PDF download exceeded the redirect limit or lacked a location.');
}

async function readNodePdf(response) {
  if (!response.body || Number(response.headers.get('content-length')) > MAX_PDF_SIZE) {
    await response.body?.cancel();
    throw new CommandExecutionError('The PDF download returned an invalid size.');
  }
  const parts = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_PDF_SIZE) {
        await reader.cancel();
        throw new CommandExecutionError('The PDF download exceeds 20 MB.');
      }
      parts.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof CommandExecutionError) throw error;
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new TimeoutError('PDF download', DOWNLOAD_TIMEOUT / 1000);
    }
    throw new CommandExecutionError('The PDF download stopped before completion.');
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts);
}

export async function fetchPdfFromNode(value, outPath, allowedHosts) {
  const out = await ensureOutDir(outPath);
  const url = assertHost(value, allowedHosts);
  const response = await nodeResponse(url, allowedHosts);
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw new AuthRequiredError(url.hostname);
    throw new CommandExecutionError(`The PDF request returned HTTP ${response.status}.`);
  }
  return publishPdf(await readNodePdf(response), out);
}
