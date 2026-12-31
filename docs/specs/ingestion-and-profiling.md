# Spec: ingestion and profiling

## 1. Intake

- **Limits:** 50 files and 200 MB per job by default, both configurable. Archives are not supported in v0.1 and are rejected with a clear message.
- **Type detection:** file type is sniffed from magic bytes, and the extension is only a hint. Supported types: `xlsx`, `xls` (via SheetJS), `csv`/`tsv`, `pdf`, `docx`, `eml`, `txt`, `md`.
- **Per file:** record `sha256`. Duplicate files, meaning the same hash, are ingested once and the duplicate is noted.
- **Never fatal:**
  - A file that fails to parse becomes a `QualityIssue` (kind `unreadable_file`) and the job continues.
  - Password-protected files become a `QualityIssue` too.
  - A rejected file's issue carries a machine-readable `cause` (`gzip`, `zip`, `nul_bytes`, `not_utf8`, `file_limit`, `job_limit`, …). The report words each rejection (`archive_rejected`, `unsupported_type`, `unreadable_file`, `password_protected`, `too_large`) as one sentence that names the file and the fix: a gzip file is detected by its magic bytes (1f 8b) and the owner is told to unzip it and add the file inside (v0.1 does not decompress); a text file with NUL bytes (binary, or UTF-16 with no byte-order mark) or bytes that are neither UTF-8 nor Russian Windows text is told to be saved as plain UTF-8; a file over a size limit names which limit (per file or per job) and says to drop unneeded columns, filter to the period or split the file. An empty file, a picture, and a file named as a workbook that is neither a workbook nor a table as text are each told as what they are (`empty`, `picture`, `not_a_workbook`), and a report with no numbers lists them on the page itself. Sizes stay out of the report text (they would be free numerals). The CLI, MCP and Telegram summaries list these under "Files not read", one line per file.
- **Text encodings:** UTF-8, UTF-16 with a byte-order mark, and Windows-1251. Windows-1251 is used only when the bytes that are not ASCII form Cyrillic words (at least two words, common Russian letters), so other 8-bit text is rejected and not garbled.
- **Hidden characters:** control characters (tab and line breaks excepted) and bidirectional overrides are removed from cells, sheet names and document text as they are read.
- **Safety:** see specs/security.md §5.

### Tested input shapes in v0.1

What the v0.1 engine reads as numbers, from a backtest on public company-report, tourism, retail, SEC filing and rental-listing files (the docs page `start/which-files` says the same in plain words):

- **Read:** a CSV, TSV or Excel table with one header row, one row per transaction or per period, a date column (or a year column and a month-number column) and an amount column whose header is, or ends with, a role synonym (`semantics.md` §2.3: `amount`, `revenue`, `sales`, `turnover`, ...). Unit words in the header (§6) are ignored by the role detector and name the scale and currency. Titles (above a CSV header too), notes, merged headers, several tables per sheet, months or quarters across the columns (§3) and total rows are handled on the fixtures in `fixtures/xlsx/`. Text PDFs, DOCX, EML, TXT and MD are documents: sections for search and quotes, never numbers.
- **Not read:** years as columns, month columns with no year anywhere (kept as they are, with no periods), tables with fewer than 3 data rows (the message names the file and the minimum), counts-only tables with no money column, descriptive headers that match no synonym (`trips_thousand`), long statement tables (`line_code, value`), gzip and zip archives, files over the size limits, annual-report PDFs that hold no statements, HTML filings and large JSON dumps (indexed as text; their tables and fields are not read as data), scanned PDFs without Docling. Annual and quarterly data is labelled with the month grain, and a snapshot table (a price per listing) is not told apart from a history.
- **Said, not silent:** a rejected file is named with the fix (§1); a job that read no number says "No numbers could be read from these files" and why, and `aa analyze` exits 2 (`report-schema.md` §4, `summary.no_numbers`).

These are known gaps of v0.1, not promises.

## 2. Spreadsheets: grid read

Use SheetJS to read every sheet into a raw cell grid. For each cell, keep:

- the value;
- the type;
- the formula, if any;
- the number format;
- the merged range it belongs to.

Never evaluate formulas: use the cached values. A missing cached value becomes a `QualityIssue`.

A workbook may hold at most 4 million cells across its sheets (2 million per sheet). The count is checked before a sheet is allocated; a sheet past it is skipped with `too_many_cells`.

## 3. Table-region detection

Real business sheets hold titles, notes, several tables, blank spacer rows, merged headers and totals.

1. **Occupancy mask.** Build an occupancy mask of non-empty cells. Find connected regions, treating a gap of up to 1 empty row or column as part of the same region.
2. **Score each region as a table.**
   - At least 2 columns and at least 3 data rows. A file whose only table is shorter gets `no_tables_found` with cause `too_few_rows`.
   - Column type consistency below the header.
   - A header-row candidate: a row of mostly strings above type-consistent rows.
3. **Headers.**
   - Multi-row headers come from merged ranges and stacked string rows. Flatten them as `Parent / Child`.
   - Unmerge by propagating the value across the merged span.
4. **Total and subtotal rows.** Marked `_is_total = true`, excluded from analysis and kept for cross-checks. The label is the strongest total word among the row's first two texts that are not dates ("North | Total").
   - Always a total: `grand total`, `subtotal`, `итого`, `итоговая…`, `всего`, `итог`, `общий итог`, a label ending in `итог` (and the UZ forms), and a bare `total`, `jami`, `sum`.
   - `Total` followed by a month, a colon, a number or a word such as `for`, `revenue`, `net`, `tax` is a total unless the row carries a date like the detail rows do: a dated payment to "Total 4521 Paris" is a payment. In a table without dates it must also add up, end the table or name a month ("Total Tax Services" is a customer).
   - Any other `Total …` or `… Total` ("Total Energies" is a customer) is a total only when the table has a date column and the row's dates are all empty, or its figures equal the sum of the rows above it (two or more; columns that never add up, such as prices, left out), amounts written as text included, up to rounding (half the last digit, half a cent a row, at most a thousandth of the sum); for a trailing name one row is enough when the rest of the name appears among those rows.
   - A row with no first cell is a total when it equals such a sum exactly and carries no date.
5. **Orientation: periods across columns.** A header is a period when it is a date, or names a month or quarter in EN, RU or UZ (Latin or Cyrillic, short or long), or is written `2026-01` or `01.2026`. One list serves headers and date values. `avg` is August only beside other Uzbek month names. Quarter columns are left out when there are three or more month columns. The year comes from the header, a year row above it, or a single year in the titles or sheet name when the months only rise (not the year of the day the file was printed or exported). A repeated period stops the pivot (`repeated_period`).
   - The long table keeps every text column left of the first period as a label column. Any other column is left out with a visible issue (`column_left_out`).
   - **Nested rows** (a parent followed by its children, as 1C writes them) are split into two label columns only when every parent equals the sum of the rows after it in every period, every row is covered and there are two or more groups. Parents are then total rows. If only some rows add up like that, or every row is followed by one with the same figures (parents with one child each), the table is kept as it is with `possible_subtotals`.
6. **Grouped reports.** Accounting programs (1C first of all) write the customer, the document and the product under each other in one column, and every group row repeats the sum of its rows. `nested.ts` turns them into one row per lowest line with a column for each group. The levels come from the sheet's own outline, else from the figures alone, else from heading rows (a name alone on its row, more than once), and are used only when they prove themselves: every group equals the sum of its rows in every column that adds up. One group alone (a single warehouse) needs the outline, a second column or the printed total to agree. Groups that can't be told apart (three or more rows that equal the rows under them in every column, holding a tenth of the list or more: fewer add up by chance) keep the table as it is with `possible_subtotals`, and nothing is read as money from it.
   - A text column in which every cell joins the same number of names (`Notebook; Main warehouse`, or a line each) becomes a column a name.
   - A report without dates whose title or sheet name states one month gets that month as its date column (`Month (from the title)`). A report for a longer time says that it has no dates and asks for one file for each month.
7. **Store.** Each region becomes a `sources` row with its A1 range, plus a DuckDB table `t_<id>` holding the normalized columns and `_row`, the original sheet row number.

**Acceptance:** the fixtures in `fixtures/xlsx/` (merged headers, two tables per sheet, transposed months, totals, notes above the table, hidden sheets) all parse to the expected tables in `fixtures/xlsx/expected/*.json`.

## 4. Documents

| Type | Parser | Output |
|---|---|---|
| PDF with text layer | `unpdf` | text per page; tables via heuristics left as text in v0.1 |
| Scanned PDF or a PDF with complex tables | `docling-serve` (optional container) | markdown per page, tables as markdown |
| DOCX | `mammoth` → semantic HTML → text blocks | sections by heading (heading path, char offsets into the block text) |
| EML | `mailparser` | headers (from, to, date, subject) + body text; attachments re-enter intake |
| TXT/MD | direct | sections by heading/blank lines |

When Docling is not running, a PDF with no text layer becomes a `QualityIssue` (`needs_ocr`) with the hint "start the docling profile".

Each document is split into sections with page numbers and character offsets. These feed retrieval (specs/retrieval.md).

## 5. Profiling (per table and column)

**Columns:**

- inferred type: date, datetime, integer, decimal, currency, percent, boolean, category, id, text (digit strings of 16 or more are `id`, and CSV keeps them as text so no digit is lost);
- null %;
- distinct count;
- min and max;
- top values;
- outliers by MAD (|x − median| / (1.4826·MAD) > 5).

**Tables:**

- row count;
- duplicate rows (exact, and on the inferred key);
- date coverage, meaning first and last date and missing periods at the inferred grain;
- an incomplete last month: at month grain, when day- or week-level data stops before 75% of its last month (an export taken on the 9th), that month is left out of the analysis range and the report carries an assumption saying so. A part-month compared with whole months would read as a collapse. Monthly data (one date per month) is never partial.

**The file's own total rows.** Trailing total rows are compared with the sum of the detail rows above them (all of them, or those since the last subtotal; per period for a pivoted table). A difference above rounding raises `total_mismatch` (high) with both numbers in `details.file_total` and `details.rows_sum`, at most three per table. Columns that do not add up by nature (prices, unit costs, rates, shares) are skipped.

**Implausibility rules** (each becomes a `QualityIssue`; the report shows one item per kind, column and table, citing its first rows; for negative quantities, missing ids, missing values and prefixed ids the item states its row count through a fact whose SQL counts the rows, re-run by the verifier):

- negative quantities where the column name suggests a count;
- percentages above 100% where the name suggests a rate;
- future dates: a date after the job's `today`. On the table's period column the rows are not history: they are left out of the date coverage (first and last date, grain, missing periods), so no measured period or analysis range ends after today's period. When such rows fall inside today's own period at the job grain, that period is dropped whole (history ends the day before it starts, `date_cutoff`; the analysis range ends at the period before, like a part-period that stops early), since it can't be measured whole. A table dated by a year and a month column leaves months after today's month out of its coverage and raises the same issue on the year column. When no date is on or before today the report's `no_numbers` reason is `all_dates_future`. The issue says "those rows were left out of the analysis" (`details.left_out`). On any other date column the rows stay and the issue only flags them;
- negative sales amounts (`negative_amount`, medium): a column whose proposed role is `amount` that is negative in some rows, cited. It runs only on tables of kind `sales_lines` or `period_summary` (a bank or cash ledger is signed by design), and not on a column already reported as `negative_quantity`. Refunds are legitimately negative, so the rule is silent when the table marks them: a column whose header names a refund, return, credit, cancellation or chargeback (also in Russian and Uzbek), or a category or text column in which any value does (counted by SQL over every row). The count is a fact whose SQL counts the rows;
- sales with a quantity and an amount of zero (`zero_amount`, low): a gift, or a price nobody filled in. The total is right as it stands, so it does not make the check step ask (interfaces §5);
- falling cumulative columns (`non_monotone_cumulative`, medium): a number column whose header names a running total (cumulative, cum, YTD, year to date, to date, accumulated, `нарастающим`, `с начала года`) with a value below the previous period's within the same calendar year and the same member of every category, id, text or flag column of the table (a column that is nearly unique is not a member). A cumulative series should not fall within a year (likely a revision or a negative month). Rows are cited; nothing is de-cumulated (v0.2);
- sudden ×10 or ×1000 jumps, which suggest a unit or decimal error;
- mixed currencies in one column;
- missing identifiers: an id-named column (customer ID, order number) that is empty in some rows but filled in at least half (`missing_id`), since those rows can't be linked to anyone;
- missing values: a number column that is empty in some rows but filled in at least half (`missing_value`), since sums leave those rows out;
- prefixed document numbers: an id column where most values are plain numbers and some carry a letter prefix (`C489434` among `489434`; `prefixed_id`). The prefix usually marks a cancellation or credit note.

These last three and the incomplete month were added after running the engine on real public data (evals/real).

## 6. Normalization

- **Dates:**
  - Formats: ISO, `dd.mm.yyyy`, `dd/mm/yyyy`, `mm/dd/yyyy`, Excel serial numbers, and month names in EN/RU/UZ (the same list as for period headers, §3), with or without a trailing `г.`. A two-digit year reads as POSIX `%y` does (69–99 → 1969–1999, 00–68 → 2000–2068). A time past 23:59:59 ("24:00") makes the cell not a date.
  - `year.month` numbers in a date-named column (`Period`: `2002.10` is October 2002), as Stats NZ and Infoshare publish them. The month is read from the number's two decimals, so `2002.1` (how `2002.10` parses) is October.
- **Identifiers:** a column of whole numbers mixed with the same numbers behind a short letter prefix (`489434`, `C489434`) is an `id` column. Read as numbers, every prefixed cell would be emptied as unparseable.
  - Ambiguous dd/mm vs mm/dd is resolved per column by a majority test (any value above 12 in either position). If it is still ambiguous, raise an `Assumption`.
- **Numbers:** thousands and decimal separators in several locales (`1 234,56`, `1,234.56`, `1.234,56`), and parentheses for negatives. The decimal separator is decided per column, then from the other number columns of the table. Only a value that reads as a number is evidence ("Smith, John" is not). When nothing settles whether `12,000` is twelve thousand or twelve, it is read as thousands and `ambiguous_number` is raised; dots before three digits (`12.000`) are read as thousands, with the same issue, in an amount or a count (not a unit price), when all end in `.000`, or beside whole numbers in the hundreds. A CSV that shows a decimal dot elsewhere (`58.54`) and no decimal comma has settled it.
- **Currency:** detected from symbols and codes (`$`, `€`, `£`, `сум`, `UZS`, `so'm`, `₽`, and others). v0.1 does not convert currencies. A column headed “Currency” (`Валюта`, `Valyuta`) whose values are all currency codes or names gives the amounts beside it their currency. “Total” counts as such an amount there. A value no list knows (`у.е.`) beside another one is a currency of its own. With two currencies in one table, only the amounts in the most common one stay in the column; the others are left out of every sum, and the report says how many rows and how much, per currency. Conversion with a user-provided dated FX table is P1.
- **Scale and currency words in headers:** a money column's header can state its scale and currency (`value_thousand_uzs`, `Revenue (USD mn)`, `amount_mln`). Headers are split into tokens on `_`, space, `-`, `(`, `)`, `,` (also `.`, `/`, `[`, `]`), and a word counts only as its own token, so `kg`, `monthly` and `bank` never match; a header of unit words only (`MN`, `K`, `USD`) states nothing, and a scale word right after `per` (`price_per_k`) is a per-unit price, not a scale. Scale words: `thousand`, `thousands`, `thous`, `thsd`, `'000`, `k`, `тыс`, `ming` (thousand); `million`, `mln`, `mn`, `mio`, `млн` (million); `billion`, `bln`, `bn`, `млрд`, `mlrd` (billion). Currency words: `usd`, `eur`, `gbp`, `rub`, `uzs`, `kzt`, `cny`. Two different scales (or currencies) in one header say nothing. The values are never multiplied: the scale only names the unit in the display. The reader of the header is `headerUnits` (`packages/profile/src/header-units.ts`).
- **Periods:** a `_period` column at the job grain.

## 7. Entity matching

- **Candidate columns:** names and IDs of customers, products and suppliers, found by name heuristics and the profile.
- **Normalize:** lower-case, strip legal suffixes (`LLC`, `ООО`, `MChJ`, `Ltd`), punctuation and extra spaces, and transliterate Cyrillic to Latin.
- **Match:**
  - Exact match on the normalized value.
  - Otherwise `jaro_winkler_similarity ≥ 0.92` in DuckDB, plus a token-set overlap check.
  - Links with confidence below 0.97 are listed in the report as assumptions.
- **Output:** `entities(id, canonical_name)` and `entity_links(entity_id, source_id, raw_value, confidence)`.

## 7a. Files with the same columns

Twelve monthly exports are one table cut in twelve. A plan next to the actuals, two branches, or month-end running totals have the same columns and are not. A wrong sum looks as sure of itself as a right one, so `same-columns.ts` adds files (or sheets) only when nothing speaks against it.

**A group** is two or more dated tables with an amount or a quantity whose columns are the same (in any order), or at least 60% the same when they cover different months. Balances, bills and budgets are never in one. A file whose name says plan, returns or purchases is grouped only with others of its kind, and is not measured as sales while a sales table exists.

**Added** when all of these hold; otherwise **asked**, with every reason that fails, so that one answer never accepts something that was not shown:

| Reason | Holds when |
|---|---|
| `different_columns` | every file has the same columns |
| `different_kind` | the table kinds agree (`sales_lines`, `period_summary` and `other` count as one) |
| `different_types`, `currency` | each column has one type family and one currency, empty columns aside |
| `date_order` | no two files' dates are read in different orders |
| `same_period` | no month is in two files, unless the days they share are settled below |
| `versions` | no two files tell different sales for the same days |
| `scale` | the median amounts are less than 50 times apart |
| `running_totals` | the header does not say so, and the files are not one figure per customer that hardly ever falls from file to file within a year |

- **Added:** a view `t_u1` over the files' tables (`table_unions`, migration 9), profiled as one table in their place. Its rows keep `_member`, so every number still cites the file it came from. The report names the files in an assumption.
- **Asked:** the tables go to `held`. When the report would have been built on one of them, nothing is measured: `summary.no_numbers` is `files_not_added` and an open question names the files and the reason. One file is never measured as if it were all of them.
- **The same days in two files** (`overlaps.ts`). The rows decide:
  - the same sales (a copy, or two exports that overlap) are counted once, and the report says so;
  - the same month in two files, one of them without its first or last days, is asked about as two versions: it may be an earlier export, or sales someone took out;
  - mostly the same sales, with some that differ, are two versions of one file: a person is asked which is right (`versions`), and only that one is read for those days. That answer settles only this: what else speaks against adding the files is asked next, and `add` alone is refused while it is open;
  - little in common (two branches) is `same_period`, as before.
- **The person's answer** (`JobOptions.sameColumns`, HTTP and MCP `same_columns`, CLI `--same-columns`): `add` reads them as one table and the report says the person chose it, `separate` measures one and the report says which. `add` is refused when a column has no common type or its files name different currencies: v0.1 converts nothing.

## 7b. Small differences between the files

Settled in `align.ts` before anything is loaded, only where the values prove it, and always said in the report:

- **A renamed column.** One header that differs between files ("Amount" in one month, "Total" in the next) is read as the same column when it stands in the same place and holds the same kind of values. Never when either header names something else: a plan, a return, a discount, a tax, a cost, a profit, a debt, what was paid or is due.
- **Headers in other words or another language** ("Дата, Контрагент, Сумма" beside "Date, Customer, Total"): read as the same list when every column that differs names, by its whole header, one part of a sale (its date, customer, product, quantity, price or amount) that a column of the other files names too. The check step asks, since a column was read under another name.
- **A file that does not fit** (its columns are others, so it joined no group) is never left out without a word: the check step and the report name it with its dates as not counted (`overview.not_counted`), and a month it covers is not called one without sales.
- **One customer in several spellings** ("LOTUS LLC", "Lotus") counts as one when only case, spaces, quotes or the legal form differ, but not across two different legal forms. The cell's own text is kept (`cell_written`, migration 10), so evidence shows what the file says.

## 8. Outputs of this stage

The `sources`, `t_*`, `profile_*`, `quality_issues`, `entities` and `entity_links` tables, plus a `profile.json` summary that metric drafting uses.
