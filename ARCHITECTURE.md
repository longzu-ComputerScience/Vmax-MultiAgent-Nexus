# Architecture of Vmax Nexus

**Nexus connects agents. It does not govern their intelligence or capabilities.**

The design rule: anything that gets in the way of ChatGPT or an agent, however little, is removed, unless messages could not be carried without it, or it protects one of three things the user requires: subscription only, no lost or doubled turn, no leaked credential.

## The way of a request

```text
ChatGPT -> Desktop Commander -> bin/vmax.mjs (one command, one line of JSON)
                                     |
                                hub.db (SQLite, WAL)
                                     |
                       daemon -> one runner for each task
                                     |
          +--------------------------+--------------------------+
   surface: panel, the tab in VS Code            surface: background, no window
   Codex: the thread's native queue              Codex: app-server, same thread
   Claude: vmax-bridge mod in the window         Claude: claude -p, same session
          +--------------------------+--------------------------+
                      whole answer -> ChatGPT or the other agent
```

| File | Job |
| --- | --- |
| [cli.ts](src/cli.ts) | Commands for ChatGPT, `guide`, short reports, checks that a text arrived whole |
| [store.ts](src/store.ts) | Projects, tasks, turns, events, remembered sessions. No double sending |
| [daemon.ts](src/daemon.ts) | Starts runners, wakes waiting tasks, ends when nothing is left |
| [runner.ts](src/runner.ts) | One turn from finding the session to the result, cancel, recovery, passing on permission requests |
| [flow.ts](src/flow.ts) | Writes the messages, reads the last line, hands over between agents |
| [codex.ts](src/codex.ts), [claude.ts](src/claude.ts) | Talk to each tool, read account and quota |
| [bridge.ts](src/bridge.ts), [register.js](bridge/hooks/register.js) | Mailbox between Nexus and the Claude window |
| [session.ts](src/session.ts) | Lists, finds, opens, creates and moves native sessions |
| [git.ts](src/git.ts) | Finds the repository and compares before and after. Read only |
| [provider.ts](src/provider.ts), [common.ts](src/common.ts) | Processes, environment, account and quota, types |
| [migrate.ts](src/migrate.ts) | Converts data of every earlier version |

## How native capability is kept

- **Codex:** `thread/start` without sandbox, approval, tool or web options. Codex reads its own `config.toml` and the trust of the folder. Nexus only pins the ChatGPT sign-in and address, so that a turn can never move to an API key.
- **Claude in the background:** `claude -p` with the usual user, project and local settings, so CLAUDE.md, MCP servers, skills, plugins and hooks are there. `--permission-prompt-tool stdio` brings permission questions to the user instead of refusing them.
- **Sessions in VS Code** keep the user's settings. Nexus changes model or effort only when the request names them, and only for that work. An open Codex window cannot be changed from outside: if it differs, Nexus waits and says so.
- **Environment:** the user's own, without variables that lead to a paid API or another server, and without those of the Claude or VS Code process that called Nexus.
- **Background processes** an agent leaves running are not stopped. Only `cancel`, `pause` and `reply --now` stop the process tree of a turn Nexus runs itself.
- **Folder:** where the user opened the session. The Git repository can be inside it, around it or absent, and does not have to be clean.

## What Nexus adds to a message

The request comes first, exactly as ChatGPT wrote it. ChatGPT passes on a message of the user that is already the task, and sums up a task that took shape over a conversation ([What to write](README_FOR_CHATGPT.md#what-to-write)). Nexus does not check which of the two it is. On the first turn of an agent these follow: `--context` if given, the project path if it differs from the session folder, and one sentence on how to ask back. In `claude+codex` the context goes to Claude only, which checks it for its plan, and Claude also gets an explanation of the four last lines, in short again on each later turn:

| Last line | Nexus does |
| --- | --- |
| `VMAX: codex` | Sends the plan to Codex, its result goes to ChatGPT |
| `VMAX: codex_return` | Sends the plan to Codex, its result goes back to the Claude session. From Codex in `claude+codex`: the result goes to Claude, also when Claude had closed with `codex` |
| `VMAX: question` | From Codex: asks Claude. Otherwise `NEEDS_INPUT` for ChatGPT |
| `VMAX: done`, or no line | Finished. Only when Claude in `claude+codex` writes no line, ChatGPT is asked for the next step |

A single agent does not have to write any line. An answer Nexus cannot route is kept as it is. Nexus never calls an agent again because of the format, gives no grades and corrects nothing.

**What is not byte for byte.** A leading UTF-8 or UTF-16 mark is an encoding detail and is dropped. Whitespace after the last word is dropped too: it carries no meaning, and the Claude window recognizes its turn by the exact text. Indentation at the start, line endings, tabs, blank lines and Unicode stay. Claude Code puts a sentence of its own before and after a message from a plugin.

## Remaining constraints and why

| Constraint | Reason |
| --- | --- |
| Subscription only, no API key | Core requirement on cost. Variables for paid access are left out, Codex is pinned to the ChatGPT sign-in, and a Claude turn in the background ends if Claude reports an API key or paid credits. The user keeps usage credits off in both accounts. Nexus does not check the account before a message, which took several seconds each time and could refuse a message for no reason |
| Waits after a turn failed because the quota is used up | The account is read then, to know when the quota is back. The task is kept and goes on by itself |
| One Nexus turn at a time in a session | Two turns in one session would mix up the answers. Different sessions run side by side without a limit |
| One delivery key for each turn, never sent again while the result is unknown | Prevents double work. After a lost runner the old turn is looked up first. An interrupted turn goes on in the same session with a short message, after three interruptions Nexus asks |
| A Claude window needs bridge version 7, one reload | Without the bridge there is no supported way into an open window. With version 7 or 8 a message can still wait behind a turn that a stopped command starts, version 9 prevents this |
| Refuses extra arguments, a `--text` the shell changed, and files that are empty or not UTF-8 | What reaches the agent must be what was written. Windows PowerShell 5.1 does not escape `"`. Nexus compares with the command line Windows keeps (about 0.3 s, only for `--text`), points to `--file` and never guesses what was lost |
| Refuses requests with a known form of API key or token, hides them in answers | The user wants no secrets in Nexus data |
| `--turns`, `--minutes` | Only when the user sets them |
| No conversion of old data while a turn of the older version runs | Its result would be lost |

A turn in an open Codex window can only be stopped in that window. This is a limit of the provider: from another process `turn/interrupt` and `turn/steer` answer `thread not found`, and `thread/queue/start` asks for the thread to be resumed first (tried on 0.180.0-alpha.5.1). A message queued after such a stop did not start by itself either.

## In VS Code or in the background

Where a session works is the choice of the user, kept for each session: the last `surface` command, else the place of its last turn. What happens to be open decides nothing. Earlier it did, and a look at the wrong moment, when a tab was just starting its process anew, sent a turn to the background that nobody had asked for. A closed session Nexus does not know yet is a question for the user.

`surface GOAL panel|background` stops a turn that runs on the other side, then the same goal goes on:

- **To the background:** `claude -p --resume` in the same session. With its first answer the history goes beyond what an open tab knows, so Nexus ends the idle process behind that tab. The tab stays. Whoever types there is asked by the extension first, so two turns never run side by side.
- **To VS Code:** when no process holds the session any more, the extension's own link opens the tab, or lets the one that is there load the history and start a new process. Only when that process and its bridge are there the next message goes out.
- **It does not work:** the tab is opened once, then the goal waits with the reason and `decide`. Another try comes with `resume`.

What the Claude extension does here (seen on 2.1.358):

- The link makes an open tab read the history again if there is a newer answer in it, but not while a command of that tab runs in the background. That is why the old process has to go first, and only after an answer. Without one the link starts nothing in a tab whose process is gone.
- A tab opened while another process holds the session stops at a question only the user can answer. Nexus opens none then.
- Sessions started by `claude -p` are neither listed nor opened. Nexus does not disguise them.

Only an idle process that the bridge knows and that is alone in the session is ended, never a terminal. Commands it left running go on, but the session no longer hears of their end. A Codex tab cannot be closed from outside, so a Codex session leaves VS Code only after the user has closed it there.

## Saying more while an agent works

| | `reply GOAL` | `reply GOAL --now` |
| --- | --- | --- |
| Meaning | Do this next | Add to or change what you are doing |
| Running turn | Goes on to its end | Is stopped |
| New text | Follows as the next turn | Goes out as soon as the turn has stopped, same session |
| State | Stays `RUNNING` | `STOPPING`, then `QUEUED`, `RUNNING` |

In an open Claude window two things of Claude Code matter here (seen on 2.1.358):

- **A stop moves a running command to the background.** Its end starts a turn of its own, which takes up the old work again and used to get in before the new message. From the request until the new message has started, for 60 seconds at most, the bridge stops such a turn at its start, before the model is asked. What the user types in the meantime is left alone. The model still reads the notification later.
- **After Stop by the user, messages from plugins are refused until the user sends something.** Nexus respects this. It says so, tries nothing in vain and goes on by itself afterwards. From outside the way on is the background, if the user agrees.

A message that waits for a Claude window goes out as soon as the window reports that it is free. The growing pause between tries is only the fallback. "Free" means that no main turn runs: a background agent keeps a session busy, but does not keep a message out.

With `--now`, whatever was waiting goes along. A turn that ended by itself before the stop arrived counts as finished. A turn that never started has its text sent together with the new one.

## States and recovery

`QUEUED`, `RUNNING`, `NEEDS_APPROVAL`, `NEEDS_INPUT`, `WAITING_QUOTA`, `WAITING_SESSION`, `STOPPING`, `PAUSED`, `BLOCKED`, `COMPLETED`, `CANCELLED`.

- The delivery key is written down before anything is sent. When a runner dies, the next one looks for that key in the native session: finished, it takes the result. Still running in a window, it follows. Interrupted, it records `LOST` and goes on. Never arrived, it sends.
- `cancel` and `pause` wait until the native turn has really ended. `cancel --force` skips this when the user has checked it themselves.
- Seen from outside, a turn running in a Codex window looks interrupted. Nexus treats it as over only with `completedAt`, or when no window holds the session.
- The answer and usage of each turn are in the table `runs`. The full record is the history of Claude and Codex themselves.

## The Claude mailbox

Nexus writes a file into `inbox`, and exactly one window wins it by renaming it. The window checks session ID, one-time code and expiry and submits the message. The receipt comes back through `out`. The mod does not look at or block any tool.

Whoever can run code under the user's Windows account can also write into the mailbox, just as they could type into the panel. Nexus gives them no additional rights: the turn still runs in the permission mode the user chose.

## Names kept from earlier versions

The product was called VMax Agent Hub until 0.8. Renaming these would break sessions, settings or history in use, so they stay: the command `vmax` and `bin/vmax.mjs`, `~/.vmax-hub` with `hub.db`, the variables `VMAX_HUB_HOME`, `VMAX_BRIDGE_DIR` and `VMAX_CODE_PROFILE`, the plugin `vmax-bridge`, the pipe and client names, and the closing lines `VMAX: ...`. Closing lines of older versions are still understood.

## Interfaces that can change

The Codex app-server (`thread/queue/*`) and the Claude Code mods API are not stable interfaces yet. Last live tests: Codex 0.180.0-alpha.5.1 and Claude Code 2.1.357. Run `doctor --refresh` after an extension update. The list of Codex sessions is read from Codex's own state file, read only.

The original research is in [docs/history/RESEARCH.md](docs/history/RESEARCH.md), in Vietnamese.
