# Install Vmax Nexus

Two ways lead to the same result: [in a terminal](#a-install-in-a-terminal), or [with an agent](#b-let-an-agent-install-it). Also here: [another computer or account](#another-computer-or-account), [update](#update), [remove](#remove), [troubleshooting](#troubleshooting).

Nothing in this guide calls a model until your first task. No step needs administrator rights, an API key or paid credits.

## A. Install in a terminal

Use PowerShell on Windows x64. Nexus has been tested on Windows 11.

### 1. Prerequisites

| Needed | Check | Install if missing |
| --- | --- | --- |
| Node.js 24.13 or newer | `node --version` | `winget install --id OpenJS.NodeJS.LTS -e` |
| Git | `git --version` | `winget install --id Git.Git -e` |
| VS Code | `code --version` | `winget install --id Microsoft.VisualStudioCode -e` |
| Claude Code extension | `code --list-extensions` shows `anthropic.claude-code` | `code --install-extension anthropic.claude-code` |
| Codex extension | `code --list-extensions` shows `openai.chatgpt` | `code --install-extension openai.chatgpt` |

One of the two extensions is enough if you use one agent. Open a new terminal after installing Node or Git.

Open each extension once in VS Code and sign in with your subscription. Keep usage credits off in both accounts. Nexus does not check this before a message, `doctor --refresh` shows it.

### 2. Get and check Nexus

Choose a folder that will stay where it is, because VS Code and ChatGPT will remember its path.

```powershell
git clone https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus.git vmax-nexus
cd vmax-nexus
npm ci
npm test
node bin/vmax.mjs doctor --refresh
```

- `npm test` builds `dist/` and runs the offline tests. Every test should pass.
- `doctor --refresh` reads sign-in and quota without calling a model. Each agent you use should show `"state":"READY"`, or `WAITING_QUOTA` when its quota is used up. An extension that is not installed shows as an error or `BLOCKED`. That does not matter if you do not use it.

### 3. Connect Claude in VS Code

Skip this if you only use Codex, or only want Claude in the background.

```powershell
node bin/vmax.mjs bridge install
```

It adds two variables, `CLAUDE_CODE_PLUGIN_DIRS` and `VMAX_BRIDGE_DIR`, to `claudeCode.environmentVariables` in your VS Code user settings and leaves everything else as it is. Reload each open VS Code window once when no agent is working in it: Command Palette, **Developer: Reload Window**. Your conversations stay.

### 4. Connect ChatGPT

1. Start the remote device and leave it running. It needs a free Desktop Commander sign-in in the browser the first time:

   ```powershell
   npx @wonderwhy-er/desktop-commander@latest remote
   ```

2. Open [mcp.desktopcommander.app](https://mcp.desktopcommander.app), follow its steps for ChatGPT, and note the name of your device. Some workspaces need an administrator to allow the connection.
3. In the Nexus folder, print the command for ChatGPT:

   ```powershell
   "node `"$PWD\bin\vmax.mjs`" guide"
   ```

4. Paste this into the instructions of a ChatGPT project, or into Custom instructions, with your device name and folder:

   > When I ask for work on code or files on my computer, use Vmax Nexus through Remote Desktop Commander, device `<DEVICE_NAME>`: call start_process with `node "<NEXUS_FOLDER>\bin\vmax.mjs" guide`, then follow its output and `<NEXUS_FOLDER>\README_FOR_CHATGPT.md`.

5. In a new chat, ask: *Use Vmax Nexus to run `guide` and `doctor`, and tell me what you see.* ChatGPT should report the version and both agents. No agent has been called so far.
6. Try a first real task in a folder of your own: *Use Vmax Nexus. Ask Codex to list the files in `C:\work\my-app` and say what the project does. Do not change anything.*

### 5. Optional: Vmax Workflow

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) is a companion skill for Codex and Claude Code. It needs Git and Python 3.10 or newer (`winget install --id Python.Python.3.12 -e`). Read its [README](https://github.com/longzu-ComputerScience/vmax-workflow#readme) and installer first, because it adds a short block to your user-level instructions for both agents.

```powershell
git clone https://github.com/longzu-ComputerScience/vmax-workflow.git
cd vmax-workflow
python vmax-workflow/scripts/install.py
```

The installer puts one shared copy in `~/.agents/skills/vmax-workflow`, links it for Claude Code, backs up the files it extends and refuses to overwrite a different copy. Open new agent sessions afterwards. Call it with `$vmax-workflow` in Codex or `/vmax-workflow` in Claude Code. Update it later with:

```powershell
python "$HOME/.agents/skills/vmax-workflow/scripts/update.py"
```

For ChatGPT itself the skill is uploaded separately, see [its instructions](https://github.com/longzu-ComputerScience/vmax-workflow#1-cài-đặt-cho-chatgpt).

## B. Let an agent install it

Paste this into Claude Code or Codex on the computer you want to set up. ChatGPT can also run it when it already reaches the computer through Desktop Commander.

```text
Set up Vmax Nexus and Vmax Workflow on this Windows computer.

Sources, use exactly these:
- Vmax Nexus: https://github.com/longzu-ComputerScience/Vmax-MultiAgent-Nexus (branch main)
- Vmax Workflow: https://github.com/longzu-ComputerScience/vmax-workflow (branch main)

Rules
- First check that you have a terminal on this computer, network access and Windows x64. If one is missing, say so and stop. If one of the two repositories cannot be reached, tell me. Do not guess another one.
- Read docs/INSTALL.md of Nexus and the README and scripts/install.py of Vmax Workflow before you run anything from them. Use only commands that are in those files. If a command fails, show the error and find the cause instead of inventing another command.
- Do not change my permission modes, sandbox or approval settings. Do not turn on usage credits, do not use or ask for an API key, do not read credential files. Do not overwrite existing skills, instructions or settings.
- Ask me only when I must act: sign in, approve something, choose a folder, reload a window. Then wait for my answer.

Steps, check each one before the next
1. Check node (24.13 or newer), git, python (3.10 or newer), code, and the extensions anthropic.claude-code and openai.chatgpt. List what is missing and install it with the commands in docs/INSTALL.md after I agree. Ask me which of the two agents I use.
2. Ask me to sign in to each extension with my subscription if I have not.
3. Clone Nexus into a folder that will stay in place. If it is already there, use that copy and do not discard changes in it. Run npm ci, then npm test. All tests must pass.
4. Run: node bin/vmax.mjs doctor --refresh. Each agent I use must be READY or WAITING_QUOTA. Otherwise explain the reason it gives.
5. Clone Vmax Workflow into its own folder and run: python vmax-workflow/scripts/install.py. If it reports an existing or different installation, do not force it. Tell me what it found. Then confirm that ~/.agents/skills/vmax-workflow/SKILL.md exists and that ~/.claude/skills/vmax-workflow points to that folder.
6. If I use Claude in VS Code, run: node bin/vmax.mjs bridge install. It must return "enabled":true.
7. Give me the ChatGPT part as short steps for me to do: start "npx @wonderwhy-er/desktop-commander@latest remote" and sign in, connect ChatGPT at https://mcp.desktopcommander.app, and paste the instruction text from docs/INSTALL.md. Fill in the real Nexus folder. Ask me for the device name.
8. Finish with a table of every step: done, skipped or needs me, with the evidence you saw. Remind me to reload each open VS Code window once when no agent is working in it. Leave the reload to me, it may end this session's view.

Do not send a task to any agent as a test unless I ask for it, because that uses my quota.
```

## Another computer or account

- **Another computer:** do the whole installation there. Sessions live on the computer where they were started. Give each computer its own device name and its own line in the ChatGPT instructions. Do not copy `~/.vmax-hub`.
- **Another Claude or Codex account:** sign in inside the extension, then run `doctor --refresh`. Nexus uses whatever account the extension uses.
- **Another ChatGPT account:** connect it at [mcp.desktopcommander.app](https://mcp.desktopcommander.app) and paste the instruction text again. Nothing changes on the computer.
- **Another Windows user:** settings and history belong to one Windows user. Repeat steps 1 to 4 there.

## Update

Wait until no task is running (`node bin/vmax.mjs status`), then in the Nexus folder:

```powershell
git pull
npm ci
npm test
node bin/vmax.mjs doctor --refresh
```

Reload open VS Code windows once when files in `bridge/` changed. History from any earlier version is backed up in `~/.vmax-hub` and converted by the first command. If a turn of the older version is still running, Nexus waits with the conversion and says so.

**To move the folder:** run `bridge remove` in the old place, move it, run `bridge install` in the new place, reload the windows and correct the path in the ChatGPT instructions.

## Remove

```powershell
node bin/vmax.mjs stop
node bin/vmax.mjs bridge remove
```

Reload open VS Code windows, delete the instruction text in ChatGPT and delete the Nexus folder. Your tasks and answers stay in `~/.vmax-hub` until you delete that folder too. Conversations in Claude and Codex are their own and stay.

To revoke the ChatGPT connection, run `npx @wonderwhy-er/desktop-commander@latest remote --logout`. To remove Vmax Workflow, follow [its own instructions](https://github.com/longzu-ComputerScience/vmax-workflow#6-gỡ-cài-đặt-cho-coding-agent).

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `Cannot find module ... dist/cli.js` | The program is not built. Run `npm ci`, then `npm run build` |
| `claude for VS Code is not installed`, or the same for codex | Install the extension, or ignore it if you do not use that agent |
| `BLOCKED` with usage credits or sign-in in the reason | Turn credits off or sign in with the subscription, then `doctor --refresh` and `resume GOAL` |
| `no Nexus bridge yet` | Run `bridge install` once, then reload that VS Code window |
| `another bridge directory is configured` | A Nexus copy in another folder is connected. Run `bridge remove` there first |
| ChatGPT cannot reach the computer | The remote device must be running. Start the `npx ... remote` command again |
| `Nothing was sent` | Write the text to a UTF-8 file and use `--file`. Windows PowerShell 5.1 damages double quotes in `--text` |
| Codex only reads, or Claude asks a lot | The folder is not trusted yet. Open it in VS Code and decide there. Nexus does not change this |
