---
this_file: CHANGELOG.md
---

# Changelog

## Unreleased

- Install by linking the checkout into `~/.opencli/clis`. OpenCLI 2.2 removed
  the `opencli plugin` command.

- Add `vexy-flow` for Google Flow images: `projects`, `images`, `models`,
  `credits`, `upload`, `download` (original, 2K, 4K, 8K) and `image` (prompt with optional
  reference images). It replaces the approach of `opencli-plugin-flow`, whose
  `labs.google` API Flow no longer uses.

- Add read-only `vexy-midjourney job-metadata` to supplement OpenCLI original
  downloads with prompt, creator, batch size and UTC creation time.

- Add read-only `vexy-midjourney liked-styles` and `style-images` to list
  liked styles and retrieve their four WebP previews through Explore.

## 1.0.4

- Add read-only `vexy-saldeo transactions` (one month's bank transactions, optionally one account, with a summary row of list totals) and `vexy-saldeo statement-index` (one month's statements with account suffix and transaction count). Both step Saldeo's period filter and restore it. They use a new month-stepping list reader (`saldeo/read-ds-month.js`); the existing list commands are unchanged. Tests use synthetic rows.

## 1.0.3

- Add `vexy-klingai invoice-pdf --number <purchase code> --out <file>`: saves
  the invoice Kling has already issued for one listed order. It refuses a code
  that is not in the order list and an order whose invoice has not been issued
  (issue it in Kling first). The PDF comes from Kling's own invoice host only.
- Add `vexy-mellow`: `invoices` (invoices, reports and acceptance certificates
  from the Mellow documents page), `tasks` and `invoice-pdf`. It reads the
  page's own same-origin JSON first and tables or ARIA grids second. Tests use
  synthetic records. Not yet checked against a signed-in account.
