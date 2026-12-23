---
this_file: README.md
---

# Vexy OpenCLI plugins

List invoices, download PDFs and check credits through your signed-in browser.
One set of [OpenCLI](https://github.com/jackwener/opencli) adapters covers all
`vexy-*` sites, including SaldeoSMART and guided statement exports.

To be used for company management purposes.

## Install

Use Node.js 20.18.1 or later and OpenCLI 2.2 or later. Install the
[Browser Bridge](https://github.com/jackwener/opencli#readme) extension in
the Chrome profile you will use for billing.

```sh
bun i -g @jackwener/opencli
git clone https://github.com/vexyart/vexy-opencli-plugins
mkdir -p ~/.opencli/clis
ln -sfn "$PWD/vexy-opencli-plugins" ~/.opencli/clis/vexy
opencli list --site vexy-openai
opencli vexy-openai invoices --help
```

Without Bun, run `uvx --from bun-wheel bun i -g @jackwener/opencli`, or
`npm install -g @jackwener/opencli`.

OpenCLI loads the adapters through that link, so keep the checkout in place.
Run `git pull` in it to update, or `rm ~/.opencli/clis/vexy` to remove the
adapters. OpenCLI 2.2 dropped the `opencli plugin` command. If you installed
this plugin with it, add the link above; the old installation is ignored.

## Read billing data

Sign in on the vendor site. Run `opencli profile list` and set
`BILLING_PROFILE` to a connected profile alias in your shell. The plugin
does not create a profile named `billing`. If OpenCLI waits for Chrome,
check `type -a opencli`, the CLI version and Browser Bridge in that profile.
Check the account before downloading.

```sh
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-openai invoices -f json
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-elevenlabs credits
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-aws invoices --months 3
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-freshworks invoices --host example.freshworks.com
```

Use `opencli list vexy- --limit 100` to browse commands. Pass the returned
`nextOffset` as `--offset` for the next page. Capabilities differ by site.
Treat empty results cautiously. Some [portal routes](lib/portal-sites.js) rely
on visible links and cannot read invoices behind custom download buttons.
The tests use synthetic pages and cannot establish current vendor support.

| Commands                   | Inputs and behaviour                                                                                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoices`, `credits`      | Read billing data. Tenant sites may require `--host`. Meta requires an ad account.                                                                                                                      |
| `invoice-pdf`              | Supply one invoice reference and an absolute `--out` path in an existing directory. The downloader refuses overwrites and reports byte count and SHA-256.                                               |
| `vexy-generic`             | Use `invoices`, `credits`, `subscriptions` or `keys-page` with a target URL and `--origins` containing comma-separated trusted HTTPS origins. The key check looks for a control without creating a key. |
| `vexy-wise`, `vexy-paypal` | `statement-page --month YYYY-MM` opens the export page. Select the period manually. Start `statement-download` before triggering the export in the browser. The wait lasts 60 seconds.                  |

Check the site's `invoice-pdf --help` for supported references. Use
`--number` where available. For signed links, set `VEXY_INVOICE_URL` in the
command's environment through a secret manager and omit URL and number
arguments. Stripe accepts a positional hosted invoice URL. Keep signed URLs,
JSON results and PDFs private.

## Google Flow images

`vexy-flow` makes images in [Google Flow](https://flow.google.com) and saves
them at original, 2K, 4K or 8K size. It uses Flow's own controls. Sign in to
Flow in the Chrome profile first.

```sh
export OPENCLI_PROFILE=<profile>
opencli vexy-flow projects
opencli vexy-flow images --project <project-id>
opencli vexy-flow download <image-id>,<image-id> --size 8k --out ~/Pictures
opencli vexy-flow upload in.jpg --project <project-id>
opencli vexy-flow image "Redraw in indigo" --image in.jpg --ratio 16:9 --out out.jpg
```

- `image` uses the newest full Nano Banana at its largest size and highest
  thinking level, and saves 4K. `models` lists the other choices. `--image`
  takes files, which are uploaded to the project, or Flow image IDs.
- `image` opens a visible Chrome window, because Flow's Send button ignores
  scripted clicks. Leave that window uncovered until the prompt is sent. The
  other commands run in the background.
- It sends a prompt once. If Flow would charge credits, it stops unless you
  add `--yes`. `--dry-run` reports the settings and cost without sending.
- If an image is made but cannot be saved, the row gives the `download`
  command to use. Do not generate it again.
- Flow upscales only images it generated: up to 8K from a 2K original, up to
  4K from a 1K one. Uploads download at original size.
- Without `--project`, commands use the most recently used project. Video is
  not supported.

## Kling

`vexy-klingai` reads the Kling AI billing pages. `invoice-pdf` saves the
invoice Kling has already issued for one order, named by its purchase code
from the order list. It does not issue invoices; an order without one is
refused with a message to issue it in Kling first.

```sh
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-klingai invoice-pdf --number 1000001 --out "$PWD/kling-1000001.pdf"
```

## Mellow

`vexy-mellow` reads a client company account at Mellow (`my.mellow.io`).
`invoices` lists the documents on one tab of the documents page (default
`--tab reports`) with a `type` of `invoice`, `report`, `certificate` or
`document`. `tasks` lists the tasks page. `invoice-pdf` saves one listed
document by `--number` or listed URL through the signed-in session.

```sh
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-mellow invoices -f json
opencli --profile "${BILLING_PROFILE:?Set a connected profile alias}" vexy-mellow invoice-pdf --number DEMO-1 --out "$PWD/DEMO-1.pdf"
```

The reader first re-reads, with GET, the JSON requests the page itself made
on `my.mellow.io`, then falls back to tables and ARIA grids. `--source api`
or `--source dom` picks one path. It never clicks and skips any request whose
path names a payment, cancellation, deletion, approval or sign-out. The
adapter was written without a signed-in session: check the first results
against the site.

## SaldeoSMART

Use the foreground window. Read commands include `contractors`, `documents`,
`sales-invoices`, `statements`, `cash-documents`, `tasks` and `financial-results`.
`transactions --month YYYY-MM [--account 1234]` reads the bank transactions
Saldeo lists for one month, and `statement-index --month YYYY-MM` lists that
month's statements with their account suffix and transaction count. Both step
the period filter and restore it, and `transactions` refuses while other
filters are set. Check the period shown for statements and cash documents. Sales and financial
queries can change the shared period filter while paging. Check the filter
after an interrupted run. The `automation-config` command returns sensitive
settings including the mailbox and PIN. Keep its output out of logs.

`document-fill`, `contractor-add` and `contractor-update` preview by default.
**Passing `--apply=true` submits a change.** Review the preview first. If the
outcome is `unknown`, inspect the site before retrying. Pass private fields
through the process environment variable `VEXY_SALDEO_PRIVATE` as a JSON
object with string field `nip` and, for additions only, optional
`bank_account`. Never commit credentials or personal data.

## Midjourney image metadata

The built-in `opencli midjourney download` command retrieves originals.
Use the supplemental command to read the prompt and artist fields for one job.

```sh
opencli --profile <profile> vexy-midjourney job-metadata --job <uuid> -f json
```

The row contains `job_id`, `prompt`, `full_command`, `username`, UTC
`enqueue_time` and `batch_size`. The prompt strips an explicit `/imagine` or `imagine prompt:` prefix.
The original command is preserved. Missing creator names are empty.
Prompts and names can be private. Check embedded metadata before sharing images.

## Midjourney liked styles

Use a signed-in profile with the English Explore interface.

```sh
opencli --profile <profile> vexy-midjourney liked-styles --limit 5 -f json
opencli --profile <profile> vexy-midjourney style-images --sref 123,456 -f json
```

Omit the limit to list all liked styles. The first command reads the loaded
Explore feed, including cards outside the viewport. It relies on Midjourney's
React page structure and the English end marker. The second takes one to five
numeric codes and returns base64 WebP previews in `image_data`, aligned with
`images` URLs. The four previews are the grid, portrait, landscape and still life.
A missing preview (HTTP 404 or 410) yields an empty `image_data` list for that style.
Keep this personal output outside the checkout.

## Development

Run `bun test` from the checkout with Bun 1.4 or newer. Tests mock the OpenCLI
registry and browser. For new sites, register commands with `cli(...)` in a
root `vexy-<site>.js` file so OpenCLI discovers them. Keep helpers in
[`lib/`](lib/), restrict navigation and downloads to trusted hosts and add
synthetic tests for signed-out and malformed pages.

Keep personal information out of public commits, including author and
committer details, commit messages, paths and fixtures. Check `git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT` locally before committing.
Use synthetic examples and keep browser output and local configuration private.

Licensed under [Apache-2.0](LICENSE).
