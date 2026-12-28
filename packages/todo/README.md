---
description: "The todo group map: the model-facing todo_write tool and opt-in stale-list reminders over the session log, for users and maintainers navigating the group."
kind: "package-group"
---

# packages/todo

English | [中文](README.zh.md)

## Summary

The agent uses `todo_write` to plan work, mark active tasks, and check them off as they finish. Only the owning agent session can replace the list. `tool-todo` records each update in the session log and can remind the agent to review unfinished work. Interactive hosts display the current turn’s list. The recorded list remains available across turns and restarts.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

| Package | Role | ctx key |
|---|---|---|
| [`tool-todo`](tool-todo/README.md) | Lets the agent maintain a session task list and optionally reminds the agent to reconcile an unchanged unfinished list | registers on `ctx.tools` and `ctx.sessionProjections` |

-----

<a id="related-documentation"></a>
## Related documentation

- [Todo subsystem](../../docs/subsystems/todo.md) — the `todo/write` event payload, ownership rules, and `TodoItem`.
- [Generated tool catalog](../../docs/tool-catalog.md#deepseek-aidsh-tool-todo) — the `todo_write` schema the model receives.
- [Generated configuration catalog](../../docs/config-catalog.md#deepseek-aidsh-tool-todo) — every accepted config field, including `reminder`.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
