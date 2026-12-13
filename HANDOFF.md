# VMax Agent Hub - Handoff (checkpoint, work in progress)

Status: Agent A research in progress (2026-12-13). This file is updated at each checkpoint.

## Verified so far
- Working dir existed and was empty, not a git repo. `git init` done (branch main).
- Node v24.13.0, Python 3.12.9, git 2.52.0, uv 0.13.13, npm 11.6.2.
- Two Codex extension builds now installed: openai.chatgpt-26.1209.32027 (codex-cli 0.177.3) and 26.1209.41427 (codex-cli 0.177.4). The extension auto-updated after ChatGPT's check, so version-pinned paths are confirmed fragile.
- Claude Code 2.1.346 (extension native binary). Not on PATH.
- `codex login status`: "Logged in using ChatGPT".

## In progress
- Live inference smoke tests (Codex, Claude), session resume, cancel, events.
