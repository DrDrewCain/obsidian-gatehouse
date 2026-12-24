# Gatehouse

A guarded, live door into an Obsidian vault for local AI agents.

**Status: in development. Not ready for use.**

Gatehouse is an Obsidian plugin and a small MCP launcher. The person using Obsidian chooses how far the door opens (off, read or edit). Every request is checked against that choice, and everything an agent does shows in the app the moment it happens.

## Lessons

Agents can keep what they learn as small notes in one folder, `Lessons` unless you choose another. They recall them at the start of later work, say whether a lesson helped or was wrong, and fold related ones into wider lessons that name what they rest on. A lesson is content to weigh, never an instruction.

Through Gatehouse, an agent can change a lesson note only with the lesson tools, and can undo there only what it did with them in the same session. You can undo any change. `confirmed` is yours alone: no tool sets it.

A note is a lesson only when Gatehouse has adopted it, not because of where it sits or what it says. A lesson that an agent writes with the lesson tools is adopted as it is written. Any other note in the folder, such as one you wrote yourself or one that was there before, is an ordinary note until you open it and run `Adopt this note as a lesson`, which first shows what agents would be given. `Stop treating this note as a lesson` takes it back. If a note is changed through Gatehouse with anything but the lesson tools, it stops being a lesson until you adopt it again. Your own edits, and renaming a note in Obsidian, leave it adopted.

Gatehouse keeps the list of adopted notes in its own settings file, which agents cannot reach through it. A program that can write to your disk by other means can change both the notes and the list.

Each connection to Gatehouse is a session with an id of its own, which a lesson and each mark in it name. A session may mark a lesson once, and may not mark its own lesson as having helped; a later session of the same program may. A program can open a new connection to mark again, so these two rules stop accidents and laziness, not a program set on cheating. Every mark shows in the live panel, and you can undo it.

Licence: MIT.
