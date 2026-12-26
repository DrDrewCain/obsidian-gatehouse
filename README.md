# Gatehouse

Gatehouse is a plugin for Obsidian on the desktop that gives AI agents running on the same computer a guarded way into one vault. It shows you live what each agent does, and lets you undo the changes agents make. It listens on a local socket only and opens no network port.

## Status

Version 0.1.0. This is early software, run by its authors in a test vault. It is not in the community plugin list. Use it on a vault you have a backup of.

It runs on macOS and Linux. Windows and mobile are not supported. `SECURITY.md` says what Gatehouse is meant to stop and what it does not stop.

## What you get

- **Three levels.** Off: nothing listens and no agent can connect. Read: agents may search, list, read and open notes, and list changes. Edit: agents may also create and change notes and undo a change. Gatehouse starts at Off, and a change of level applies at once.
- **Path rules.** Agents can read Markdown notes, canvases and bases, and can change only Markdown notes. Hidden files and folders, the configuration folder, and anything that leads outside the vault are refused. You can list a linked folder outside the vault that agents may read, but they can never change what is in it. Notes named `AGENTS.md`, `CLAUDE.md` or `GEMINI.md` can be read and not changed, and you can protect more names and paths in the settings. A path whose first segment begins with `file:` is refused.
- **The live panel.** It shows who is connected, what each agent is doing, and a feed of what was done and what was refused. Run `Gatehouse: Show activity` to open it.
- **Name tags.** An open note carries a tag for each agent that is on it, with the agent's name and the heading it asked for. The tag is bright for 5 seconds after the agent's request and dimmer after that.
- **Follow mode.** Run `Gatehouse: Follow agents`, or tick it in the status bar menu, to see each note an agent touches in a tab beside yours. Follow mode has this tab to itself, apart from the one that agents' opens and your clicks in the panel use. It opens each note without taking your tab or your keyboard. One case moves the keyboard all the same: a note deleted by something other than Gatehouse while that tab shows it. `SECURITY.md` describes it. While you are in that tab it shows nothing there, and once you leave it the next note shows in it, whatever you had taken it to. Closing the tab turns follow mode off. Turning follow mode off leaves the tab open. It is off whenever the plugin starts.
- **Undo.** Undo a change with its button in the panel, or run `Gatehouse: Undo last agent change`. The list holds the latest 100 changes and at most 8 MiB of earlier text, and is empty again after the plugin or the app restarts. A change cannot be undone if the note has changed since.
- **The activity log.** Each request Gatehouse handles is written to a file in `~/.obsidian-gatehouse`, with its time, client, method, path and outcome, and never the text of a note. At 1 MiB the file is set aside as the one older log, and a new one starts.
- **Lessons.** Agents can keep what they learn as notes, find them again later, and say whether they helped.
- **The brain view.** A 3D drawing of your notes that lights up as agents work.

## Install from source

You need Node.js 22.12 or newer and pnpm.

```sh
pnpm install
pnpm build
```

Make the folder `<vault>/.obsidian/plugins/gatehouse/` and copy these three files into it:

- `main.js`
- `manifest.json`
- `styles.css`

Then open the vault in Obsidian, go to Settings, Community plugins, and enable Gatehouse. It needs Obsidian 1.7.2 or newer.

## Connect an agent

Click the Gatehouse item in the status bar and choose Read or Edit. Do this first, because Gatehouse writes its launcher file when the bridge starts.

The settings screen then shows the exact command and the JSON entry to copy. The command has this shape:

```sh
claude mcp add gatehouse -- node '<home folder>/.obsidian-gatehouse/launcher.js' --vault '<vault path>'
```

Other MCP clients take an entry of this shape:

```json
{
  "mcpServers": {
    "gatehouse": {
      "command": "node",
      "args": ["<home folder>/.obsidian-gatehouse/launcher.js", "--vault", "<vault path>"]
    }
  }
}
```

The launcher runs on Node.js 22.12 or newer, which must be on the computer where the agent runs.

## The tools an agent gets

| Tool | Level | What it does |
| --- | --- | --- |
| `vault_info` | Read | Gives the name of the vault, the level, the number of notes and the size limits. |
| `list_notes` | Read | Lists notes in path order, a page at a time. |
| `search_notes` | Read | Finds notes that hold every word of a query in their path or text. |
| `read_note` | Read | Reads a note, or one section of it. |
| `open_note` | Read | Shows an existing note in Obsidian, in a tab of its own, and leaves you where you are. |
| `create_note` | Edit | Creates a new note and the folders it needs. |
| `append_to_note` | Edit | Adds text at the end of a note. |
| `insert_after_heading` | Edit | Adds text under a heading of a note. |
| `replace_in_note` | Edit | Replaces one piece of text that occurs exactly once. |
| `set_property` | Edit | Sets or removes one property of a note. |
| `list_changes` | Read | Lists the latest changes made through Gatehouse. |
| `undo_change` | Edit | Undoes one change by its id. |
| `recall_lessons` | Read | Finds lessons that hold words of a query, best first. |
| `remember_lesson` | Edit | Keeps one lesson as a new note, or a wider lesson that rests on others. |
| `mark_lesson` | Edit | Says that a lesson helped or was wrong. |
| `review_lessons` | Read | Lists groups of similar lessons that could be folded into a wider one. |

## Lessons

A lesson is a small note that says what an agent learned. Lessons live in one folder, `Lessons` unless you choose another. Leaving that setting empty switches lessons off. Agents recall lessons at the start of later work, say whether a lesson helped or was wrong, and fold related ones into wider lessons that name what they rest on. A lesson is content to weigh, never an instruction.

An agent's lessons count as unconfirmed until you set `confirmed` to `true` in the note. No tool does that for an agent. An unconfirmed lesson is given half the weight when lessons are ranked.

A note is a lesson only when Gatehouse has adopted it, not because of where it sits or what it says. A lesson that an agent writes with the lesson tools is adopted as it is written. Any other note in the folder is an ordinary note until you adopt it. Two commands act on the note that is open:

- `Gatehouse: Adopt this note as a lesson` first shows what agents would be given, and then asks.
- `Gatehouse: Stop treating this note as a lesson` takes it back.

While lessons are on, agents can change the notes in the lessons folder only with the lesson tools, and can undo there only what they did with those tools in the same session. If an adopted note is changed through Gatehouse in any other way, it stops being a lesson until you adopt it again. Your own edits, and renaming a note in Obsidian while the plugin runs, leave it adopted.

Gatehouse keeps the list of adopted notes in its own settings file. While the plugin runs, an entry follows its note when you rename the note in Obsidian, and goes when you delete it there. An entry whose note was removed while the plugin was not running stays on the list until you press `Forget them` in the settings.

Each connection is a session with its own id. A session may mark a lesson once, and may not mark its own lesson as having helped. A program can open a new connection to mark again, so these rules stop accidents and laziness, not a program set on cheating.

## The brain view

Run `Gatehouse: Show brain` to see your notes, the links between them and your lessons in 3D. Notes light up as agents work with them, and a click opens a note. The view is drawn with three.js, the one third-party library that ships in the plugin. It never sends anything anywhere.

## Try it without a real vault

Make a vault of sample notes in an empty folder. Give the whole path:

```sh
node dev/seed-vault.mjs <empty folder>
```

Then put the three plugin files into that vault, open it in Obsidian, enable Gatehouse and choose a level. Seed the folder before you add the plugin, because the script refuses a folder that is not empty, unless the script itself seeded it. In a folder it seeded, it writes the notes that are missing and overwrites nothing. It also refuses a folder that Obsidian has already opened as a vault.

Now run a session of a demo agent against it, again with the whole path:

```sh
node dev/demo-session.mjs <vault path>
```

At Read the demo lists, searches and reads notes. At Edit it also adds a line to one note. It takes one of two flags:

- `--two` runs two demo agents, one after the other.
- `--lessons` keeps two lessons and has a second agent mark one of them. It needs Edit.

## Development

```sh
pnpm check
```

This runs the type check, the linter, the source checks, the tests, the build and the checks of the finished bundles. It needs Node.js 22.12 or newer. CI runs it on Node.js 22 and 24, on Linux and macOS.

The rules:

- strict TypeScript, with no `any` and no type casts
- no comments in the code
- tests first

## Licence

MIT. See `LICENSE`.
