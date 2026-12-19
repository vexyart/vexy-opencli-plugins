---
this_file: CHANGELOG.md
---

# Changelog

## Unreleased

## 1.0.3

- Add `vexy-klingai invoice-pdf --number <purchase code> --out <file>`: saves
  the invoice Kling has already issued for one listed order. It refuses a code
  that is not in the order list and an order whose invoice has not been issued
  (issue it in Kling first). The PDF comes from Kling's own invoice host only.
- Add `vexy-mellow`: `invoices` (invoices, reports and acceptance certificates
  from the Mellow documents page), `tasks` and `invoice-pdf`. It reads the
  page's own same-origin JSON first and tables or ARIA grids second. Tests use
  synthetic records. Not yet checked against a signed-in account.
