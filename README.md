<p align="center">
  <img src="docs/images/logo.svg" width="100%" alt="Vmax Nexus">
</p>

<p align="center"><b>English</b> &nbsp;·&nbsp; <a href="README.vi.md">Tiếng Việt</a></p>

# Vmax Multi-Agent Nexus

**Automate communication, not agent intelligence. Save tokens without sacrificing capability.**

Vmax Nexus lets ChatGPT hand work to the Claude Code and Codex sessions on your own computer, and brings their answers back. You describe the task once. Nexus delivers it word for word to the right session, follows it, passes results between the agents and keeps every session going from one round to the next.

It is a communication layer and nothing more. The agents keep their own tools, models, skills and permissions. Nexus does not restrict them, raise their rights, judge their work or call a model itself.

[Install](docs/INSTALL.md) · [Guide for ChatGPT](README_FOR_CHATGPT.md) · [Guide for Claude and Codex](docs/claude-and-codex.md) · [Architecture](ARCHITECTURE.md)

## Three ways to work

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/workflows-small.svg">
    <img src="docs/images/workflows.svg" width="100%" alt="Three workflows. One: ChatGPT sends the request to Codex, which does everything. Two: the same with Claude. Three: Claude researches and plans, Codex carries the plan out. The last line of Claude decides the route: finished, the result of Codex goes to ChatGPT, or it comes back to Claude for another round. ChatGPT reviews the result in all three.">
  </picture>
</p>

You choose the way, or let ChatGPT choose. One agent is enough for most work. In the third way Claude decides in each round whether Codex reports to ChatGPT or back to Claude, and a question from Codex goes to Claude. Nobody copies text between windows.

## What you get

- **Your real sessions.** Work appears live in the Claude or Codex panel in VS Code. You can watch, stop it or type there yourself. Without an open window the same session runs in the background.
- **Native capability.** Agents load your settings, instructions, MCP servers and skills as usual. When an agent needs permission, it asks you: in the panel, or through ChatGPT for background work.
- **Whole messages.** Requests, plans and answers are passed on complete. If a shell damages a text on the way in, Nexus refuses it instead of sending half of it.
- **Work that survives.** Closing ChatGPT does not stop a task. A lost connection never sends it twice. When your quota is used up the task waits for the reset.
- **Subscription only.** Nexus checks the sign-in and quota before each turn. It sends nothing while an API key or paid credits would be used.
- **Your folders, your Git.** Agents work where you work. Nexus itself never commits, stages, stashes, switches branches or pushes.

## How it fits together

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/architecture-small.svg">
    <img src="docs/images/architecture.svg" width="100%" alt="Claude Code and Codex work on your computer in your own sessions, with your model, tools, skills and permissions. Nexus is a thin line below them. It reaches a session in the open VS Code window, or runs the same session in the background when no window holds it. ChatGPT reaches Nexus through Desktop Commander.">
  </picture>
</p>

The details, and the reason for each remaining constraint, are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Requirements

- Windows, x64. Tested on Windows 11 only. macOS and Linux are not supported.
- Node.js 24.13 or newer, and Git. Tested on Node 24.13.
- VS Code with the Claude Code extension, the Codex extension, or both, signed in with a subscription. Claude usage credits and Codex credits must be off.
- ChatGPT with the [Remote Desktop Commander](https://mcp.desktopcommander.app) connection. Whether you can add it depends on your plan and workspace.

## Install

**A. In a terminal.** The short version, with the full guide in [docs/INSTALL.md](docs/INSTALL.md#a-install-in-a-terminal):

```powershell
git clone https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus.git vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
node bin/vmax.mjs bridge install
```

`npm test` builds the program and runs offline tests, without a model. The last command is only for Claude in VS Code windows: reload each open window once afterwards. Then [connect ChatGPT](docs/INSTALL.md#4-connect-chatgpt).

**B. Let an agent do it.** Paste [this prompt](docs/INSTALL.md#b-let-an-agent-install-it) into Claude Code or Codex. It checks the computer, installs Nexus and Vmax Workflow, and asks you only to sign in or approve.

### Companion: Vmax Workflow

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) is a separate skill for evidence-based work in Codex and Claude Code. It goes well with Nexus and is optional. Nexus never requires it, checks for it or adds it to a message. [How to install it](docs/INSTALL.md#5-optional-vmax-workflow).

## First task

Ask ChatGPT something like:

> Use Vmax Nexus. In `C:\work\my-app`, have Codex find out why the login test fails and fix it.

> Use Vmax Nexus. In `C:\work\my-app`, let Claude research and plan the new export, then Codex build it. Claude should see the result before we finish.

A folder is all Nexus needs. There is no project setup. If sessions are already open for that folder, ChatGPT asks once which one to use, and Nexus remembers it.

## When something waits or fails

| You see | What it means |
| --- | --- |
| `WAITING_SESSION` | Read `reason`. Usually the session is busy, or the VS Code window needs one reload. The message goes out by itself |
| `WAITING_QUOTA` | The subscription window is used up. The task goes on after the reset |
| `NEEDS_INPUT`, `NEEDS_APPROVAL` | The agent asks you something. Answer through ChatGPT or in the panel |
| `STOPPING` with Codex | A turn in an open Codex window can only be stopped there. Press Stop in the panel |
| `BLOCKED` | The turn failed or the sign-in is not safe to use. Read `reason`, then `resume` |
| `Nothing was sent` | The text was damaged by the shell or the file is not UTF-8. Send it with `--file` |

After an extension update run `node bin/vmax.mjs doctor --refresh`. More cases are in the [install guide](docs/INSTALL.md#troubleshooting).

## Limits you should know

- Nexus relies on interfaces that can still change: the Codex app-server queue and the Claude Code mods API. Versions used in the last live tests: Claude Code 2.1.357 and Codex 0.180.0-alpha.5.1.
- The slogan is the design goal, not a benchmark result. Version 0.8 adds about 80 characters to the first message of a single agent and nothing later. We have not measured total tokens or quality against working without Nexus. Background Claude loads your full setup, which costs tokens on its first turn.
- Not yet proven in live use: approving a Claude file edit through ChatGPT, waiting out a used-up quota, and a computer restart in the middle of a task. These have offline tests only.

## Privacy

Nexus keeps requests, answers, status and token counts in `~/.vmax-hub` on your computer. It never stores sign-in tokens, and refuses requests that contain a recognizable API key. ChatGPT, Desktop Commander, Claude and Codex are online services, and what you send through them follows their own terms. Remote Desktop Commander lets ChatGPT run commands under your Windows account while it is running, so stop it when you do not need it.

## Names you will still see

The project was called VMax Agent Hub up to version 0.8.0. The command `bin/vmax.mjs`, the folder `~/.vmax-hub`, the variables `VMAX_*`, the `vmax-bridge` plugin and the closing lines `VMAX: ...` keep their names, so existing sessions, settings and history go on working.

## Development

`npm test` runs everything offline. `poc/`, `bench/`, `evidence/` and [docs/history](docs/history) are the research record of earlier versions, mostly in Vietnamese. They are not needed to run Nexus. [docs/images/build.py](docs/images/build.py) draws the images.

## License

No license has been chosen yet. Until there is a `LICENSE` file, all rights are reserved.
