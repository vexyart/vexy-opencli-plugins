// this_file: lib/orb.js
import { EmptyResultError } from '@jackwener/opencli/errors';
import { assertHost } from './guard.js';

export function collectOrbLinks(root = document) {
  const links = {};
  for (const anchor of root.querySelectorAll('a[href]')) {
    let url;
    try {
      url = new URL(anchor.href);
    } catch {
      continue;
    }
    if (url.origin !== 'https://assets.withorb.com' || url.username || url.password) continue;
    const label = anchor.textContent.trim().toLowerCase();
    if (label === 'download invoice' || url.pathname.startsWith('/invoice/')) {
      links.invoice ??= url.href;
    } else if (label === 'download receipt' || url.pathname.startsWith('/receipt/')) {
      links.receipt ??= url.href;
    }
  }
  return links;
}

const ORB_WAIT_SECONDS = 10;

export async function orbPdfLinks(page) {
  // The hosted Orb page renders its download anchors after navigation completes.
  const deadline = Date.now() + ORB_WAIT_SECONDS * 1000;
  let result = await page.evaluate(collectOrbLinks);
  while (!result?.invoice && !result?.receipt && Date.now() < deadline && typeof page.wait === 'function') {
    await page.wait({ time: 0.4 });
    result = await page.evaluate(collectOrbLinks);
  }
  if (!result?.invoice && !result?.receipt) {
    throw new EmptyResultError('Orb invoice PDF links');
  }
  return Object.fromEntries(
    Object.entries(result).map(([kind, url]) => [kind, assertHost(url, ['assets.withorb.com']).href]),
  );
}
