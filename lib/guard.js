// this_file: lib/guard.js
import { ArgumentError } from '@jackwener/opencli/errors';

export function httpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ArgumentError('Expected an absolute HTTPS URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new ArgumentError('Expected an HTTPS URL without embedded credentials.');
  }
  return url;
}

/** A leading dot permits the named domain and its subdomains. */
export function assertHost(value, allowedHosts) {
  const url = httpsUrl(value);
  const host = url.host.toLowerCase();
  const allowed = allowedHosts.some((entry) => {
    const name = entry.toLowerCase();
    return name.startsWith('.')
      ? host === name.slice(1) || host.endsWith(name)
      : host === name;
  });
  if (!allowed) {
    throw new ArgumentError('URL host is outside the billing allow-list.');
  }
  return url;
}

export function redactUrl(value) {
  try {
    const url = httpsUrl(value);
    const signedPath = ['invoice.stripe.com', 'pay.stripe.com', 'assets.withorb.com'].includes(url.hostname);
    return signedPath ? `${url.origin}/[redacted]` : url.origin + url.pathname;
  } catch {
    return '[invalid URL]';
  }
}
