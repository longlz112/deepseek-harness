---
description: "The model-facing todo_write tool over the DeepSeek Harness session log: whole-list replacement, per-session ownership, the todos projection, and opt-in stale-list update reminders, for users and maintainers choosing, configuring, or debugging the tool."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-todo

English | [中文](README.zh.md)

## Summary

`dsh-tool-todo` lets the agent plan multi-step work, show which tasks are active, and check them off as they finish. Only the owning agent session can replace the list. The session log preserves it across turns and restarts, while the UI shows the current turn’s plan. The shipped coding presets remind the agent to report each completion and to review unfinished work when the list stops changing.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Set `allowParallelInProgress` when mounting the tool. Use `oneCompletionPerWrite` to require separate progress updates and `reminder` to prompt the agent when the list stalls.

### When to choose it

Choose it when one agent session should own the task list and whole-list updates are fine — the common shape for planning tools. Avoid it when several agents must share one list or when you need per-item edits: the list belongs to one agent and every update replaces the whole list. It needs an agent session to exist at all; automation-only surfaces that never run an agent cannot use it.

### Minimal configuration

`allowParallelInProgress` is required with no default: a composition that omits it fails at load, and a non-boolean value is rejected. Set `true` for agents that may run work concurrently (subagents or background commands) and `false` for the single-active discipline.

The example below shows the policy in `dsh-base` and the `standard`, `cordis`, and `ptc` presets. A custom composition that omits the optional settings gets the plugin defaults in the table. Both intervals must be integers. `intervalSteps` must be positive and `intervalToolCalls` must be nonnegative. `maxReminderChars` limits the complete reminder by JavaScript string length. The Loader rejects a cap too small to preserve the fixed guidance and truncation notice.

```yaml
- name: '@deepseek-ai/dsh-tool-todo'
  config:
    allowParallelInProgress: true
    oneCompletionPerWrite: true
    reminder:
      enabled: true
      intervalSteps: 4
      intervalToolCalls: 6
      maxReminderChars: 2048
```

| Field | Default | Meaning |
|---|---|---|
| `allowParallelInProgress` | required | Whether several todos may be `in_progress` at once; also selects the active-status clause of the model description |
| `oneCompletionPerWrite` | `false` | Limit the increase in the completed count of an open list to one per call |
| `reminder.enabled` | `false` | Whether to inject stale-list update reminders on accepted model steps |
| `reminder.intervalSteps` | `64` | Assistant messages between a Todo write or delivered reminder and the next reminder |
| `reminder.intervalToolCalls` | `0` | Calls to tools other than `todo_write` between a write or delivered reminder and the next reminder. Zero disables this trigger |
| `reminder.maxReminderChars` | `16384` | Character cap for one complete model-visible reminder |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-todo) is the exhaustive source for the accepted field.

### What each call does

Each call replaces the entire list. Each item has a short description and a status of `pending`, `in_progress`, or `completed`. The tool rejects empty or duplicate descriptions, undeclared fields, and multiple active items when parallel work is disabled.

With `oneCompletionPerWrite` enabled, an update to an open list in the current turn may increase the completed count by at most one. If the count jumps, the tool leaves the previous list intact and asks the agent to resend the full list with one additional completion. Tasks can run in parallel and finish in any order. Reordering or renaming items does not affect the count. The first write of a turn, or a new list after clearing or finishing the last one, establishes a fresh baseline.

### Single owner

The task list belongs to the one agent session that created it — subagents and other agents each keep their own list, and there is no way to share a list between agents. A call from outside an agent session is rejected, so the agent learns the update failed instead of silently writing nowhere. If you need a list shared across agents, this package does not provide it.

### Advisory reminder trigger and reset rules

When `reminder.enabled` is `true`, a list with at least one `pending` or `in_progress` item is eligible for reminders. A reminder becomes due after `reminder.intervalSteps` assistant messages or `reminder.intervalToolCalls` calls to other tools, whichever enabled threshold is reached first. Each call in a parallel batch counts separately. The plugin delivers the reminder on the next step that downstream `agent/pre-step` listeners accept, provided the step is still active and the agent can use `todo_write`.

Each `todo/write` and each delivered reminder resets both counters. An empty or fully completed list stops reminders until the agent writes a list with unfinished work.

The session log is the scheduling authority. When reminders are enabled, the plugin registers a host-only `todoReminder` unit on `ctx.sessionProjections` that folds `todo/write`, its own `todo-reminder` snapshot messages, `assistant/message` records, and `tool/call` records without adding a wire view. A reopened Session, a compacted conversation, and a checkpoint-restored Session therefore preserve both the current writer-authored list and reminder cadence without a second authoritative Todo copy or a new session event. The client-facing `todos` projection clears at the next `turn/start`, and reminders deliberately do not read it because an unfinished writer-authored list can still need reconciliation in a later turn.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the tool and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The tool is built on four commitments:

- **Whole-list replace, log-backed state.** The model resends the entire list; the `todo/write` snapshot lives on the event-sourced session log, so durability, replay, and resume reconstruction come from the log rather than a service.
- **Single owner.** The list belongs to the calling agent session; there is no shared or swarm scope, and non-agent callers are rejected.
- **Deployment settings.** `allowParallelInProgress` controls how many tasks can be active. `oneCompletionPerWrite` limits changes to the completed count. `reminder` controls when the agent receives a copy of an open list.
- **Validation keeps the logged snapshot honest.** Schema-level rejection of unknown keys and `execute`-level rejection of empty or duplicate content keep the durable snapshot equal to what the model believes it wrote.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config` schema, tool registration, `todos` projection unit, `MessageSourceMap` augmentation |
| [`src/reminder.ts`](src/reminder.ts) | Host-only `todoReminder` projection registration, pre-step reminder trigger, and bounded excerpt rendering |
| [`src/types.ts`](src/types.ts) | The one home of the `todos` projection-key declaration and its payload types |
| [`src/client.ts`](src/client.ts) | Client-namespace re-export of the types outlet |

### Export shape

The plugin is a function/namespace plugin: it exports `name` / `inject` / `Config` / `apply` and no default export. A stray `export default` would make the Loader's `unwrapExports` collapse the module and drop `inject` (see [postmortem 0001](../../../docs/postmortem/0001-acp-default-export-drops-inject.md)).

### Session projection

When the composition mounts `ctx.sessionProjections` ([`@deepseek-ai/dsh-session-projection`](../../session/session-projection/README.md)), this package registers the `todos` unit on an injected child: the projection is the standing plan — the latest whole `todo/write` list, `null` before the first write, cleared when the next turn starts while `turn/end` keeps the finished checklist visible. The key merges into `SessionProjectionMap` here; carriers serve the value on the history tail page and the `session/projection` push frame. When `reminder.enabled` is `true`, [src/reminder.ts](src/reminder.ts) additionally registers the host-only `todoReminder` unit (without a wire view) to track unfinished Todo items and count assistant messages and other tool calls since the last write or reminder.

### Call mechanics

Each call validates the submitted list against the schema, rejects incoherent input, and on success appends the full snapshot as a `todo/write` session event and returns the new counts; the current list is always the most recent `todo/write` in the log (last-write-wins on replay). When reminders are enabled and truncation is necessary, `renderReminder` keeps a contiguous excerpt centered on the transition from completed work to the first unfinished item, prioritizing that first unfinished item, its immediately preceding completed item, and subsequent work before using spare characters for older completed items; the reminder source declares `kind: 'todo-reminder'` and `form: 'snapshot'`, mirroring the model-visible text in one named section. See [src/index.ts](src/index.ts) and [src/reminder.ts](src/reminder.ts) for the exact steps.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the session subsystem to the group page and the generated catalogs.

- [Todo subsystem](../../../docs/subsystems/todo.md) — the `todo/write` event payload, ownership rules, and `TodoItem`.
- [todo group map](../README.md) — the sibling group page and its package table.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-todo) — the `todo_write` schema the model receives.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-todo) — every accepted config field and its source declaration.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema

#### What the model sees

The model sees the generated [`todo_write` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-todo): an object with one required `todos` array of `{ content, status }` items, where `status` is `pending`, `in_progress`, or `completed`. The `todos` description states that each call replaces the whole list; the tool description's active-status clause follows `allowParallelInProgress`.

#### Token effect

Fixed schema cost on every request where the tool is visible; the description and schema are stable for a given configuration.

#### KV Cache effect

Prefix-stable while the definition and visibility are unchanged. Plugin lifecycle or scoped restrictions may invalidate reuse from this schema.

### Tool-call history and result

#### What the model sees

Each assistant tool call retains the entire replacement list in its arguments. The text result starts with `Updated todo list: <pending> pending, <inProgress> in progress, <completed> completed.` With `oneCompletionPerWrite` enabled and at least two unfinished tasks, it appends “Work through the list in order by default. Batch reads within a task. Use `todo_write` with the full list as each task finishes, before starting the next. Mark at most one additional task `completed` per call. For parallel tasks, mark each `in_progress` and report results as they arrive. Keep later tasks `pending`.” Stable failures are `Error: invalid arguments: todos[<i>].content must be a non-empty string`, `Error: invalid arguments: todos[<i>].content duplicates "<content>"`, and — only where the deployment set `allowParallelInProgress: false` — `Error: invalid arguments: at most one task may be in_progress (got <n>)`, all `ToolArgsError` `INVALID_ARGS`, plus `Error: todo_write requires an owning agent session` as `ToolContextUnavailableError` `TOOL_CONTEXT_UNAVAILABLE`. The full `todo/write` session event is UI and replay state, not a second model message.

##### Completion limit error (`ToolArgsError`, `INVALID_ARGS`)

```markdown
Error: invalid arguments: List unchanged. Mark at most one additional task `completed` per call. Resend the full list with one finished task checked off, then report any other completions individually.
```

#### Token effect

Token growth scales with every full list the model submits, and those call arguments remain until compaction. The result adds the counts and, when applicable, a fixed progress instruction.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Stale-list reminder snapshot

#### What the model sees

Only when `reminder.enabled` is `true` and the interval expires, the next accepted request receives one retained user-role message. `<items>` contains complete lines from the latest Todo list, one originally numbered `[status]` line per item with JSON-quoted content. If the full message exceeds `reminder.maxReminderChars`, the excerpt centers on the last completed and first unfinished items and includes the exact marker `[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]`.

##### Reminder template

```markdown
<system-reminder>
An open task list has remained unchanged. Check it against the current request. Work through the list in order by default. Batch reads within a task. Use `todo_write` with the full list as each task finishes, before starting the next. Mark at most one additional task `completed` per call. For parallel tasks, mark each `in_progress` and report results as they arrive. Keep later tasks `pending`. If unchanged, keep working without rewriting. Revise obsolete tasks or clear the list with `todos: []`. Do not mention this reminder.

Current todo list:
<items>
</system-reminder>
```

#### Token effect

The reminder snapshot adds no tokens until it is due. Each delivery retains the guidance and a bounded list excerpt in history until compaction. The two intervals control the frequency and `reminder.maxReminderChars` limits the size of each snapshot.

#### KV Cache effect

Append-only; the reminder follows the reusable request prefix. A later reminder adds another suffix, while compaction may replace an older visible span.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define when the tool or its optional reminder is a poor fit. They are current package constraints, not a task backlog.

- **Single-owner scope only** — the list belongs to the one calling agent session; subagent, shared, and swarm scopes are a deliberate cut, and a non-agent caller is rejected.
- **The item shape is deliberately minimal** — `content` plus three-state `status`; whole-list replacement needs no stable id, priority, or active-form fields.
- **Whole-list replacement is the only operation** — no partial updates, no read-back tool, and no per-item edits; the model must resend the entire list each call.
- **Reminders are advisory.** They cannot force the agent to create a list, verify that work has finished, change task status, or block a final answer. A truncated reminder may omit tasks outside the excerpt.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the package code.

#### Future: cross-agent and shared lists

The single-owner scope is a deliberate cut, and cross-agent or shared lists remain a separate future design: they would need per-item log deltas and explicit scope selection, and would change the model-visible contract. No design exists yet.

</details>
