---
title: Quickstart
description: Download it, open it, and read your first report.
sidebar:
  order: 2
---

## 1. Download and open it

One file, nothing else to install, no account.

| Your computer | Download | Open it |
|---|---|---|
| Windows | [aa-windows-x64.exe](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-windows-x64.exe) | If Edge holds the download back, press **…** beside it, then **Keep**, **Show more**, **Keep anyway**. Double-click the file. If Windows says it protected your PC, press **More info**, then **Run anyway**. |
| Mac (Apple chip) | [aa-macos-arm64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-macos-arm64) | In Terminal, once: `cd ~/Downloads && chmod +x aa-macos-arm64 && xattr -d com.apple.quarantine aa-macos-arm64`. Then double-click it. |
| Linux | [aa-linux-x64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-linux-x64) or [aa-linux-arm64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-linux-arm64) | In a terminal: `chmod +x aa-linux-x64 && ./aa-linux-x64`. |

It opens a page in your browser and runs on this computer only. Drop your sales files on the page, answer a question if it has one, and read the report. Keep its window open while you work. Next month, open it again and drop all your monthly files, old and new: the same sales in two files count once.

- **The warnings** come up because the file isn't signed yet. To check that you got the same file, compare it with `SHA256SUMS` beside the [release](https://github.com/gfirik/agentic-analytics/releases): `sha256sum -c SHA256SUMS --ignore-missing` on Linux, `shasum -a 256 -c SHA256SUMS --ignore-missing` on a Mac, `Get-FileHash aa-windows-x64.exe -Algorithm SHA256` on Windows.
- **Your reports** are kept in one folder: `~/.local/share/agentic-analytics` on Linux, `~/Library/Application Support/agentic-analytics` on a Mac, `%LOCALAPPDATA%\agentic-analytics\data` on Windows. To connect an AI model, put a `.env` file with its key in that folder ([the lines to write](#2-a-model)) and open the program again; it reads no settings from the folder it was started in.
- **Searching documents:** the download finds words, not meaning, so it doesn't fetch a 1 GB model. For search by meaning, use Docker or the code below.

## For developers: from source

You need **Node 22** and **[Bun](https://bun.sh)** (the package manager).

```bash
git clone https://github.com/gfirik/agentic-analytics && cd agentic-analytics
bun install
bun run aa doctor
```

`aa doctor` lists what this machine has: Node, DuckDB, any reachable model provider, SearXNG and Docling, with a fix for each missing piece.

## No model yet? Start here

```bash
bun run aa analyze your-sales.xlsx --yes --numbers-only --open
```

`--numbers-only` calls no model at all: you get what changed, by how much and which customers or products moved it, with charts and every number checked. It has no written explanations or recommendations, and it doesn't read PDFs, Word files or emails. In the viewer, press **Make the report without AI** when it says no model is connected.

## 2. A model

Pick one:

- **Local (Ollama):** `ollama pull qwen3.5:9b` — the default `PLANNER_MODEL`.
- **Free hosted endpoint (Groq, OpenRouter, Cerebras):** copy `.env.example` to `.env`, set the key and the model, for example

  ```bash
  GROQ_API_KEY=…            # free at console.groq.com
  PLANNER_MODEL=openai-compatible:groq:qwen/qwen3.8-27b
  EXTRACTOR_MODEL=openai-compatible:groq:qwen/qwen3.8-27b
  JUDGE_MODEL=openai-compatible:groq:qwen/qwen3.8-27b
  ```

  Keys live in `.env` (gitignored) and are never logged. Free tiers are rate-limited; use `--small-model`.

Run `bun run aa doctor` again: the "model call" line should say the planner replied.

## 3. Your first report

```bash
bun run aa analyze examples/coffee-roaster --yes --currency USD --today 2026-07-01 --small-model --embedder hash --open
```

- `--embedder hash` uses the offline embedder, so the first run doesn't download the 1 GB embedding model. Drop it later for better document search.
- `--yes` keeps the drafted metric definitions as flagged assumptions; without it you review each one (accept, edit, drop) before the analysis runs.
- The report lands in `./agentic-analytics/report.html` and `report.json`.

Walk through what it found: [Your first report](../first-report/).

On your own files: it reads CSV and Excel tables with a date and an amount, and the sales reports 1C saves, and uses PDFs, Word and email as evidence. See [Which files work](../which-files/) before you start.

## Viewer from a clone

```bash
bun run --filter @agentic-analytics/viewer build   # once
bun run aa serve                                   # viewer at http://127.0.0.1:8080
```

Without the build, `aa serve` runs the API and says the viewer is not built.

## Docker

```bash
docker compose up            # API, viewer and MCP on http://127.0.0.1:8080
docker compose --profile web up -d searxng     # optional: the web lane
```

The port is published on 127.0.0.1 only. Set `API_TOKEN` in `.env` for bearer auth.

## No model at all?

Use `--numbers-only` (above) for a report on your own files. The whole test suite runs with a scripted model: `bun run check`. To see the full pipeline offline, the scripted demo replays the example: `AA_DEMO_MODEL=scripted bun run aa analyze examples/coffee-roaster --yes --embedder hash`. It is a replay, not an analysis.
