// this_file: vexy-lemonsqueezy.js
// UNVERIFIED: generic billing scaffold from public sources (lib/portal-sites.js).
import { cli } from "@jackwener/opencli/registry";
import { genericBillingCommands } from "./lib/generic-billing.js";
import { portalConfig } from "./lib/portal-sites.js";

for (const command of genericBillingCommands(portalConfig("vexy-lemonsqueezy")))
	cli(command);
