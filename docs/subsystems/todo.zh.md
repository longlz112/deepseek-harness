# Todo

[English](todo.md) | 中文

Todo 子系统由 [`@deepseek-ai/dsh-tool-todo`](../../packages/todo/tool-todo/README.zh.md) 拥有。面向模型的工具会整体替换一个 agent（智能体）会话的列表；该包还拥有事件声明、回放投影与可选的过时列表更新提醒。工具与提醒的行为、配置及模型可见文本见[包 README](../../packages/todo/tool-todo/README.zh.md)。

源码：[`packages/todo/tool-todo/src/types.ts`](../../packages/todo/tool-todo/src/types.ts)

## `TodoItem`：一条列表项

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

## 持久事件

该包通过声明合并把 `todo/write: { todos: TodoItem[] }` 加入 `SessionEventMap`。此事件仅写入日志，并携带完整替换列表；生成的[持久化目录](../persistence-catalog.zh.md#todowrite--log-only)会记录其声明位置。

## 报告进度

`dsh-base` 和内置编程预设启用了 `oneCompletionPerWrite` 和 `reminder.enabled`。当本轮列表尚未全部完成时，若一次更新使完成数增加超过一项，工具会拒绝该次写入并保留原列表。任务仍可并行执行。仅供宿主使用的 `todoReminder` 投影独立于面向客户端的 `todos` 投影，负责跟踪未完成的任务。写入成功且还有至少两项任务未完成时，工具会提示 agent 默认按顺序处理，每完成一项就报告进度。收到 4 条 assistant 消息（`reminder.intervalSteps`）或调用其他工具 6 次（`reminder.intervalToolCalls`）后，以先达到的条件为准，下一个获准且可使用 `todo_write` 的模型步骤会收到长度受限的列表片段。每次写入或收到提醒都会将两项计数清零。列表清空或任务全部完成后停止提醒。配置、提示词与恢复行为见[包参考](../../packages/todo/tool-todo/README.zh.md)。
