# FastBooks

Invoicing and bookkeeping for a one-person contracting business. Runs only on this PC; no account, no cloud, no packages to install.

> **Not tax advice.** FastBooks organizes your records and estimates; it doesn't replace an accountant. Tax rules, IRS mileage rates and Schedule C line numbers change. Check them yourself before you file.
>
> **Personal project.** I built this for my own business and share it as-is under the [MIT License](LICENSE). Issues and pull requests are welcome but may not get a response.

## Start

Double-click `FastBooks.cmd`. Needs Node.js 24 or newer. Keep the small console window open while you work; close it to quit.

For a desktop shortcut, right-click `make-shortcut.ps1` → **Run with PowerShell**. It starts FastBooks with the console window minimized. Run it again if you move the FastBooks folder.

To run FastBooks on a Linux machine and use it from anywhere through Tailscale, see [deploy/LINUX.md](deploy/LINUX.md).

## How the books work

- **Cash basis.** Income counts on the date a payment is received. Sales tax is split out of each payment and is not counted as income.
- **Invoices** go Draft → Sent → Paid. Overdue and partly paid are worked out for you. Numbers are never reused while an invoice with that number exists. A sent invoice keeps the names and addresses it had when sent. Invoices with payments cannot be edited until the payments are removed.
- **Discounts and deposits already taken off:** add a line with a negative rate.
- **Time:** log hours under buckets (e.g. Development, Meetings). Add, rename or remove buckets in Settings → Time buckets, or pick "New bucket…" while logging hours. Renaming a bucket also renames hours not billed yet; billed hours keep the old name. **Bill hours** turns a client's unbilled hours for a date range into a draft invoice with one line per bucket and rate. Billed hours are locked; deleting the draft or voiding the invoice frees them up again.
- **Old invoices:** in New invoice, type the original number and dates and choose "Entering an old invoice". Paid ones count as income on the date paid, which puts them in the right tax year.
- **Other income:** money received without an invoice, such as contract milestone bonuses. It counts as income on the date received, in all the same reports.
- **Contracts:** store each signed agreement (PDF, Word or picture) with its client, dates and notes. Add amendments and statements of work as their own entries.
- **Attachments:** expenses take a receipt; invoice payments and other income take a file such as a check photo or a confirmation email saved as a PDF.
- **Expenses** use Schedule C categories, editable in Settings. Meals default to 50% deductible.
- **Mileage:** log business trips (date, purpose, route, miles, round trip). Each trip's miles times the IRS standard rate in effect on its date (72.5¢ for Jan–Jun 2026, 76¢ from July 1, 2026) is deducted. Add new rates, including mid-year changes, under IRS mileage rates on the Mileage page. The total is deducted from taxable profit as Schedule C line 9. It is not counted as cash spent. With the standard rate, don't also deduct gas, repairs or insurance for that car; parking and tolls still count.
- **Not tracked:** depreciation schedules, bank balances, owner draws, payroll.
- The tax set-aside is a flat percentage for planning, not a tax calculation.

## Your data

Everything is in the `data` folder: `fastbooks.db`, `receipts`, `documents` (contracts and payment and income attachments), and `backups` (one database copy per day, newest 30 kept, plus a `before-update` copy whenever an update changes the database).

Backups are on the same drive and leave out receipts and documents, so regularly copy the whole `data` folder to another drive or cloud storage, with FastBooks closed.

To restore: close FastBooks, move `fastbooks.db` and any `fastbooks.db-wal` / `fastbooks.db-shm` out of `data`, copy a backup in, and rename it `fastbooks.db`.

Anyone who can open your Windows account can open these files; there is no password.

## Development

`npm test` runs the tests. `FASTBOOKS_DATA`, `FASTBOOKS_PORT` and `FASTBOOKS_NO_OPEN` override the data folder, port and automatic window. `src/books.js` holds the accounting rules; `public/money.js` is the money math shared with the browser.
