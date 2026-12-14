// this_file: vexy-1password.js
// UNVERIFIED: per-customer billing host passed as --host (lib/tenant-sites.js).
import { cli } from "@jackwener/opencli/registry";
import { tenantBillingCommands } from "./lib/generic-billing.js";
import { TENANT_SITES, tenantConfig } from "./lib/tenant-sites.js";

const site = "vexy-1password";
const domain = TENANT_SITES[site].suffixes[0].slice(1);
for (const command of tenantBillingCommands(site, domain, (host) =>
	tenantConfig(site, host),
))
	cli(command);
