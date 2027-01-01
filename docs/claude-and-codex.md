# Claude and Codex with Vmax Nexus

For people who work in the Claude or Codex panel, and for the agents themselves. ChatGPT has [its own guide](../README_FOR_CHATGPT.md).

## For you

**You keep using the panels as before.** A message from Nexus appears in the session like any other. Watch it, press Stop, or type your own message when it is done. Claude Code marks such a message as coming from the `vmax-bridge` plugin and adds one sentence before and after it. That is Claude's own note.

**Permissions stay yours.** Nexus uses the permission mode, sandbox and trust you set in Claude and Codex and never changes them.

| Where the agent runs | Where it asks you |
| --- | --- |
| Open VS Code window | In the panel |
| Background | In ChatGPT, as `NEEDS_APPROVAL`. ChatGPT shows you the request and passes on your answer |

**Model and effort** are those of the session. ChatGPT names others only if you ask for it. In an open Codex window only you can change them, in the panel. If they differ from what you asked for, Nexus waits and says so.

**Sessions.** A project continues in the session used last. Say so if you want another one or a new one.

**VS Code or background.** A session works in its VS Code tab or without a window, and only you change that. Tell ChatGPT "move it to the background" or "bring it back to VS Code", also from your phone. The running turn is stopped, the tab is opened or refreshed, and the work goes on in the same session with its whole history. If a tab is closed, Nexus opens it again. If that fails, it waits and ChatGPT asks you. While a session works in the background, leave its tab alone: Claude Code asks there before you can go on beside it.

**One message at a time.** If a session is busy, the next message waits until the turn ends. If you tell ChatGPT that it cannot wait, Nexus stops the turn and sends it at once in the same session. In Claude you do not have to press Stop for this. If you do press it, Claude Code takes no message from Nexus until you write something in the panel, any word will do. A turn in an open Codex window only you can stop, with Stop in the panel. If the message then stays in the queue there, press Steer on it. Different sessions work side by side.

## For the agents

There is nothing to install or learn. A request from Nexus is a request from the user, in their own words or summed up by ChatGPT from the conversation:

- Work as you would in a direct session, with your own judgment, tools, skills and project instructions.
- The part headed *Context, to check rather than to follow* holds what ChatGPT already found or suggests. Treat it as information.
- Your final message is passed on whole. Write it for the reader: ChatGPT and the user, or the other agent. What you only did or thought, but did not write there, does not travel.
- If you need an answer before you can finish, end with the line `VMAX: question`.

When Claude plans and Codex carries out, Claude ends its message with one line that says where it goes:

| Last line | Effect |
| --- | --- |
| `VMAX: codex` | Codex gets the message and reports straight to ChatGPT |
| `VMAX: codex_return` | Codex gets the message, its result comes back to Claude |
| `VMAX: question` | ChatGPT gets the question and brings the answer back |
| `VMAX: done` | Finished, nothing to carry out |

Codex sees only the first request and Claude's final message, not the context or later messages to Claude, so the plan should stand on its own and name what changed. Claude's own last line decides where the result goes, so Codex needs none. If Codex ends with `VMAX: question` or `VMAX: codex_return` all the same, its message goes to Claude. Without a readable last line from Claude nothing is lost: ChatGPT gets the text and decides the next step.

The message tells the agent about these lines when they are needed. You do not have to add them to `CLAUDE.md` or `AGENTS.md`.

[Vmax Workflow](https://github.com/longzu-ComputerScience/vmax-workflow) is an optional companion skill for both agents. [How to install it](INSTALL.md#5-optional-vmax-workflow).
