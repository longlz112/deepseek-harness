# Todo

English | [中文](todo.zh.md)

The Todo subsystem is owned by [`@deepseek-ai/dsh-tool-todo`](../../packages/todo/tool-todo/README.md). The model-facing tool replaces one agent session's whole list; the package also owns the event declaration, replay projection, and optional stale-list update reminders. Tool and reminder behavior, configuration, and model-visible text are on the [package README](../../packages/todo/tool-todo/README.md).

Source: [`packages/todo/tool-todo/src/types.ts`](../../packages/todo/tool-todo/src/types.ts)

## `TodoItem` — one list entry

```ts type-equiv
/**
 * One entry in an agent's todo list — the unit of the `todo/write`
 * whole-list snapshot declared by this package.
 *
 * Deliberately minimal: a human-readable `content` line and a three-state
 * `status`. No id, priority, or `activeForm` — the list is replaced wholesale
 * on every write (last-write-wins), so entries need no stable identity. The
 * three statuses describe the complete portable lifecycle needed by model and
 * UI consumers.
 */
interface TodoItem {
  /** What this task is — a short imperative line shown in the UI. */
  content: string
  /** Lifecycle state. `in_progress` marks a task being worked now; parallel work may mark several. */
  status: 'pending' | 'in_progress' | 'completed'
}
```

## Durable event

The package declaration-merges `todo/write: { todos: TodoItem[] }` into `SessionEventMap`. The event is log-only and carries the complete replacement list; the generated [persistence catalog](../persistence-catalog.md#todowrite--log-only) records its declaration site.

## Reporting progress

`dsh-base` and the shipped coding presets enable `oneCompletionPerWrite` and `reminder.enabled`. While the current turn’s list is open, a write that increases the completed count by more than one fails and leaves the list unchanged. Tasks may still run in parallel. The host-only `todoReminder` projection tracks unfinished work independently of the client-facing `todos` projection. A successful write with two or more open tasks prompts the agent to work in order by default and report each completion. After four assistant messages (`reminder.intervalSteps`) or six other tool calls (`reminder.intervalToolCalls`), whichever comes first, the next accepted step with `todo_write` available receives a bounded list excerpt. Each write or delivered reminder resets both counters. An empty or completed list stops reminders. See the [package reference](../../packages/todo/tool-todo/README.md) for configuration, prompts, and resume behavior.
