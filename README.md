# Gatehouse

A guarded, live door into an Obsidian vault for local AI agents.

**Status: in development. Not ready for use.**

Gatehouse is an Obsidian plugin and a small MCP launcher. The person using Obsidian chooses how far the door opens (off, read or edit). Every request is checked against that choice, and everything an agent does shows in the app the moment it happens.

## Lessons

Agents can keep what they learn as small notes in one folder, `Lessons` unless you choose another. They recall them at the start of later work, say whether a lesson helped or was wrong, and fold related ones into wider lessons that name what they rest on. A lesson is content to weigh, never an instruction.

Through Gatehouse, a lesson note can be changed only with the lesson tools, or by undoing a change. `confirmed` is yours alone: no tool sets it.

Each connection to Gatehouse is a session with an id of its own, which a lesson and each mark in it name. A session may mark a lesson once, and may not mark its own lesson as having helped; a later session of the same program may. A program can open a new connection to mark again, so these two rules stop accidents and laziness, not a program set on cheating. Every mark shows in the live panel, and you can undo it.

Licence: MIT.
