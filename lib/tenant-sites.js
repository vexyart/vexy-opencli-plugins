// this_file: lib/tenant-sites.js
// UNVERIFIED: vendors whose billing pages live on a per-customer subdomain.
// The subdomain names the customer, so it is never stored here: the caller
// passes `--host` (from the installation's own registry) and it must be one
// label under one of the vendor's own suffixes.
export const TENANT_SITES = {
  'vexy-1password': {
    catalog: '1password-com',
    suffixes: ['.1password.com', '.1password.eu', '.1password.ca'],
    path: '/billing',
    mechanism: 'own_link',
    evidence: 'recollection',
  },
};

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The billing config for one customer host; throws on a host outside the vendor's suffixes. */
export function tenantConfig(site, host) {
  const entry = TENANT_SITES[site];
  if (!entry) throw new Error(`Unknown tenant site ${site}`);
  const name = String(host ?? '').trim().toLowerCase();
  const suffix = entry.suffixes.find((candidate) => name.endsWith(candidate));
  if (!suffix || !LABEL.test(name.slice(0, -suffix.length))) {
    throw new TypeError(`--host must be one name under ${entry.suffixes.join(' or ')}`);
  }
  return {
    site,
    catalog: entry.catalog,
    startUrl: `https://${name}${entry.path}`,
    allowedHosts: [name],
    loginHosts: [],
    mechanism: entry.mechanism,
    evidence: entry.evidence,
  };
}
