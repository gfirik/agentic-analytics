---
title: Quickstart
description: From a fresh clone to a verified report in about ten minutes.
sidebar:
  order: 2
---

## 1. Install

**Standalone binary (no Node or Bun):** download `aa-<os>-<arch>` (`aa-windows-x64.exe` on Windows) and `SHA256SUMS` from a release and check it:

- Linux: `sha256sum -c SHA256SUMS --ignore-missing`, then `chmod +x aa-linux-x64 && ./aa-linux-x64 doctor`.
- macOS: `shasum -a 256 -c SHA256SUMS --ignore-missing`, then `chmod +x aa-macos-arm64`. The binary isn't signed: after a browser download, clear the quarantine flag with `xattr -d com.apple.quarantine aa-macos-arm64`.
- Windows: `Get-FileHash aa-windows-x64.exe -Algorithm SHA256` and compare with its line in `SHA256SUMS`.

Then open it (double-click, or run it with no command). It starts on this computer only and opens the page in your browser; no terminal commands are needed after that. Keep its window open while you work. Your jobs are kept in one folder: `~/.local/share/agentic-analytics` on Linux, `~/Library/Application Support/agentic-analytics` on macOS, `%LOCALAPPDATA%\agentic-analytics\data` on Windows. A `.env` file with a model key can lie in that folder too.

It bundles the engine, the page and DuckDB. One difference from the Node CLI: documents are indexed with the offline hash embedder (lexical, no 1 GB model download). For semantic document search, use Docker or the Node CLI below.

**From source:**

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

On your own files: v0.1 reads tidy CSV or Excel tables (one header row, a date and an amount column) and uses PDFs, Word and email as evidence. See [Which files work](../which-files/) before you start.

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
