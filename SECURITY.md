# Security

This page says what Gatehouse is meant to stop, what it does not stop, and how to report a problem.

## What Gatehouse is meant to stop

These hold for an agent that reaches the vault only through Gatehouse:

- Reading or changing notes above the level you chose. Every request is checked against the level at the moment it is handled.
- Reaching hidden files and folders, the configuration folder, or anything outside the vault through a link. The one exception is a linked folder you list in the settings, which agents may read and never change.
- Changing notes with a protected name or in a protected place. Agents can still read them. `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` are protected from the start.
- Using a path whose first segment begins with `file:`. Such a path is refused.
- Changing a note without an entry in the list of changes that you can undo from. The limits of that list are below.
- Acting without a trace. What a connected agent does or is refused shows in the live panel and is written to the activity log.
- Writing or altering lessons by any other way than the lesson tools, while lessons are on. An agent can also undo a change there, but only one that its own session made with those tools.
- Passing its own notes off as lessons you confirmed. A note is a lesson only when it was written with the lesson tools or when you adopted it, and no tool sets `confirmed` to true.

Gatehouse listens on a socket file in `~/.obsidian-gatehouse`, a folder that only your own user account may open. It opens no network port. A program that connects must show a token that is made new each time the bridge starts.

## What it does not stop

- **Another program running as the same user, or as the administrator.** It can read the vault, the token and the list of adopted lessons directly, and it can change them. An agent that also has a shell or access to your files is such a program.
- **An agent misled by a note.** An agent that is allowed to read a note can be misled by what the note says. A lesson is content written by an earlier session, not an instruction. Agents are told so, but nothing enforces how an agent treats what it reads.
- **A program that opens a new connection to mark a lesson again.** The rules about marks stop accidents and laziness, not a program set on cheating. Each mark shows in the panel, and you can undo it like any other change.
- **A program that keeps other agents out.** The limit on new connections is for all clients together. A program that holds the token and connects again and again can take every place in each window, and other agents then cannot connect for as long as it runs. You see a notice with its name each time it joins, and at most one line a second in the panel that names a client that was turned away. The log holds every connection refused for this limit. An agent that uses only the tools of the launcher does not connect in this way: its launcher keeps one connection and opens a new one only for a tool call made after that one has closed.
- **Names that look alike.** Gatehouse writes characters a reader would not see as codes, except where they belong to an emoji. Two different names can still look the same on the screen, for example with letters of different scripts, or with two emoji that have a joiner between them in one name and none in the other.
- **A false lesson being stored.** Gatehouse makes a lesson visible, lets you undo it, gives it half the weight until you confirm it, and retires it once it has at least 3 marks as wrong and more marks as wrong than as helped. It does not judge whether a lesson is true.
- **Changes beyond what the list of changes holds.** The list keeps the latest 100 changes (`journalMaxEntries`) and at most 8,388,608 bytes of earlier text (`journalMaxBytes`). An agent that makes many changes can push older ones out, and they can then no longer be undone. The list is empty again after the plugin or the app restarts. A change also cannot be undone if the note has changed since.
- **Floods within the limits.** The limits below bound what a client can do. Within them a client can still fill the feed in the panel and push older lines out of it and out of the log.
- **Changes made to the vault by other means.** Sync, a file manager or another program can change a note while Gatehouse is off or running, and a changed note that was adopted stays adopted. The list of adopted lessons follows renames and deletes only while the plugin runs. An adopted entry whose note is gone stays until you forget it in the settings.
- **The keyboard moving when a note is deleted.** When a note is deleted while a tab you are not in shows it, Obsidian takes that tab back to the note it showed before and puts the keyboard there, so what you type next lands in that note. A tab of Gatehouse's is such a tab, and with follow mode on it shows notes you did not open. When Gatehouse deletes a note itself, which it does in one case, the undo of a change that created it, it first empties those of its own tabs that show the note and that you are not in. It does nothing about its tabs when you, sync or another program delete the note. It does not protect a tab of your own while you are working in Obsidian. While Obsidian's window is in the background it gives the keyboard back to the tab you were in, and only after a deletion of its own, and only if the app moved it within half a second.
- **Anything on mobile.** Gatehouse is for the desktop only. It does not run on Windows either.

### The limits

| Name in the code | Value | What it bounds |
| --- | --- | --- |
| `maxConnections` | 4 | Connections open at once. |
| `acceptedHellosPerWindow` | 10 | New connections accepted in one window, from all clients together. |
| `helloWindowMs` | 10,000 | The length of that window in milliseconds. |
| `helloTimeoutMs` | 3,000 | Milliseconds a new connection has to show the token. |
| `rateCapacity` | 30 | Requests a connection may make in one burst. |
| `rateRefillPerSecond` | 10 | Requests a connection may make each second after that. |
| `maxQueuedRequests` | 16 | Requests that may wait on one connection. |
| `maxFrameBytes` | 4,194,304 | Bytes in one request or one reply. |
| `liveFeedEntries` | 200 | Lines the feed in the panel keeps. |
| `logMaxBytes` | 1,048,576 | Bytes in the activity log before a new one starts. One older log is kept. |

When Gatehouse turns down requests for their form or their number, the panel shows at most one line each second for each kind of refusal on a connection, and the log holds every one. Two kinds of refusal leave less behind. A connection without the right token is written to the log and not shown in the panel. A connection refused because 4 are already open is neither logged nor shown.

More than 10 agents that connect within 10 seconds, for example after the plugin is reloaded, meet the same limit as a flood.

## Third-party code

Exactly one library ships in the plugin: three.js, at version 0.188.0, which `package.json` pins. Only the brain view uses it. `pnpm check`, which CI also runs, fails if any other package, another version of three.js, or an import of it from outside the folder of the brain view ends up in a bundle. The checks stop plain spellings, not a determined author.

## What has and has not been checked

The code was reviewed by its authors and is covered by the test suite. It has been run in the app only on one recent desktop version and one test vault.

Not yet checked in the app:

- Obsidian versions near 1.7.2, the lowest the manifest allows
- pop-out windows
- very large vaults
- the settings screen
- name tags and follow mode on a window that is in view
- the keyboard after a deletion while Obsidian's window is the focused one

## Reporting a problem

Please report a problem in private, with the security advisory form of this repository on GitHub: open the Security tab and choose "Report a vulnerability". Please do not open a public issue for it.
