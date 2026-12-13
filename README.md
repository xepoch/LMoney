# L Money

Privacy-first, 100% client-side personal ledger, statement parser, and modular financial dashboard.

## Architecture & Privacy Model

- **Zero Server Storage:** All parsing, filtering, charting, and encryption run locally in your browser. Bank statements and ledgers never leave your device.
- **Uniform 7-Day Local Session (`IndexedDB`):** Browser storage acts as a predictable 7-day working cache across both mobile (iOS Safari) and desktop—with a live countdown, per-batch **Undo Import**, and one-tap **Wipe Session**.
- **Drop, Dedupe & Destroy Importer:** Drop multiple files at once (Cash App PDF/CSV, PayPal XLSX/CSV, Chime PDF/CSV, L Money `Master.csv`, or `.lmoney` vaults). Non-completed rows (`Denied`, `Pending`, `Reversed`) and legal footers are filtered automatically, duplicates are skipped deterministically, and raw files are immediately discarded from memory after commit.
- **Two Clean Export Options:**
  - **Plain `Master.csv` ("Parse & Go"):** Standard 11-column CSV usable in Excel, Numbers, Google Sheets, or re-importable into L Money anytime.
  - **Encrypted `.lmoney` Vault (`AES-256-GCM` + `PBKDF2-SHA256`):** Locks your unified ledger and custom dashboard modules behind your passphrase (re-openable only in L Money; unrecoverable if forgotten).

## Modules

- **Dashboard:** Hierarchical drill-down (`Master → Account → Recipient/Cashtag → Year → Month`), rolling period totals, interactive SVG Concurrent Yearly Comparison chart, mountable/reorderable custom modules (`+ Module`), and searchable responsive Transaction History.
- **Import & Parse:** Multi-file batch importer with built-in line-by-line **File Inspector**.
- **Reports & Compare:** Period-over-period comparisons (`Year vs Year`, `Month vs Month`, custom date spans), category/tag & recipient breakdowns, day-of-week habits, and 16-week calendar heatmap.
- **Vault & Session:** 7-day countdown, export status, batch import undo history, and full session wipe.
