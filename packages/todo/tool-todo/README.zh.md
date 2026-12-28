---
description: "面向 DeepSeek Harness 会话日志的模型侧 todo_write 工具：整表替换、单一会话归属、todos 投影以及可配置的进度提醒，供选择、配置或排查该工具的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-todo

[English](README.md) | 中文

## 概述

`dsh-tool-todo` 让 agent（智能体）把多步工作拆成任务、标明正在处理的任务，并在完成后逐项勾选。只有创建列表的 agent 会话可以替换整份列表。会话日志跨轮次和重启保留列表，界面展示当前轮次的计划。内置编程预设会提示 agent 每完成一项就更新进度，并在列表长时间未更新时提醒它核对未完成的任务。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载工具时需要设置 `allowParallelInProgress`。使用 `oneCompletionPerWrite` 要求逐项报告完成情况，使用 `reminder` 在列表长时间未更新时提醒 agent。

### 何时选择

当某个 agent 会话应当拥有任务列表、且整表更新即可满足需求时选择它——这是规划工具的常见形态。当多个 agent 必须共享同一份列表、或需要逐项编辑时，请避开：列表只属于一个 agent，每次更新都会替换整个列表。它要求环境中确实存在 agent 会话；从不运行 agent 的纯自动化入口无法使用它。

### 最小配置

`allowParallelInProgress` 是必填项、没有默认值：省略它的组合会在加载时失败，非布尔值也会被拒绝。可能并发运行工作的 agent（subagent 或后台命令）设为 `true`，需要单活跃项纪律的设为 `false`。

下例是 `dsh-base` 和 `standard`、`cordis`、`ptc` 预设采用的配置。自定义组合省略可选设置时使用表中的插件默认值。两个间隔都必须是整数。`intervalSteps` 必须为正数，`intervalToolCalls` 可以为零或正数。`maxReminderChars` 按 JavaScript 字符串长度限制整条提醒。若字符上限太小，无法保留固定指引和截断提示，Loader 会拒绝该配置。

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

| 字段 | 默认值 | 含义 |
|---|---|---|
| `allowParallelInProgress` | 必填 | 是否允许多个 todo 同时处于 `in_progress`；同时选择模型描述中的活跃状态条款 |
| `oneCompletionPerWrite` | `false` | 更新未完成的列表时，每次调用最多将完成数增加一项 |
| `reminder.enabled` | `false` | 是否在获准模型步骤中注入过时列表更新提醒 |
| `reminder.intervalSteps` | `64` | Todo 写入或已交付提醒与下一次提醒之间的 assistant 消息数 |
| `reminder.intervalToolCalls` | `0` | 自上次写入或收到提醒后，触发下一次提醒所需的其他工具调用次数，不计 `todo_write`。设为零可关闭此触发条件 |
| `reminder.maxReminderChars` | `16384` | 一条完整模型可见提醒的字符上限 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-todo)是每个受支持字段的穷尽式真源。

### 每次调用做什么

每次调用都会替换整个列表。每个条目包含简短的任务描述和 `pending`、`in_progress` 或 `completed` 状态。任务描述为空或重复、条目包含未声明的字段，或禁用并行后仍有多个任务被标记为进行中时，工具会拒绝更新。

启用 `oneCompletionPerWrite` 时，更新当前轮次尚未完成的列表，每次最多将完成数增加一项。如果完成数跳增，工具会保留原列表，要求 agent 重新提交完整列表，一次只增加一个完成项。任务可以并行执行，完成顺序不受限制。调整顺序或改名不改变完成数。每轮首次写入、清空列表后重新建表或上一份列表全部完成后新建列表时，工具以新列表的完成数为起点。

### 单一所有者

任务列表属于创建它的那一个 agent 会话——subagent 与其他 agent 各自维护自己的列表，不存在跨 agent 共享列表的方式。来自 agent 会话之外的调用会被拒绝，因此 agent 会得知更新失败，而不是被静默丢弃。如果你需要多个 agent 共享同一份列表，本包不提供该能力。

### 建议性提醒的触发与重置规则

启用 `reminder.enabled` 后，若列表中还有 `pending` 或 `in_progress` 条目，收到 `reminder.intervalSteps` 条 assistant 消息或调用其他工具 `reminder.intervalToolCalls` 次即可触发提醒，以先达到的已启用阈值为准。同一批并行调用中的每次调用单独计数。插件会在下一个通过下游 `agent/pre-step` 监听器检查的步骤发送提醒，前提是该步骤未被取消，且 agent 仍可使用 `todo_write`。

每次 `todo/write` 和每次送达提醒都会将两项计数清零。列表清空或全部完成后停止提醒，直到 agent 再次写入含未完成任务的列表。

会话日志是调度权威。启用提醒时，插件会在 `ctx.sessionProjections` 上注册一个仅限宿主的 `todoReminder` 单元，用来折叠 `todo/write`、自身 `todo-reminder` 快照消息、`assistant/message` 和 `tool/call` 记录，而不暴露 wire 视图。因此，重新打开的 Session、经过压缩的对话以及从检查点恢复的 Session 都能保留当前由写入方记录的列表与提醒节奏，不会形成第二份权威 Todo 副本，也不新增会话事件。面向客户端的 `todos` 投影会在下一次 `turn/start` 时清空，提醒刻意不读取该投影，因为写入方记录的未完成列表在后续轮次仍可能需要校准。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释工具背后的设计决策，并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本工具建立在四项承诺之上：

- **整表替换、日志承载状态。** 模型重新发送整个列表；`todo/write` 快照存放在事件溯源的会话日志上，持久性、回放与恢复重建都来自日志而非服务。
- **单一所有者。** 列表属于调用 agent 会话；不存在共享或 swarm 作用域，非 agent 调用方会被拒绝。
- **部署设置。** `allowParallelInProgress` 控制能否有多项任务同时进行。`oneCompletionPerWrite` 限制每次更新增加的完成数。`reminder` 控制 agent 何时收到尚未完成的任务列表。
- **校验确保日志快照如实反映输入。** schema 层拒绝未知键、`execute` 层拒绝空或重复 content，使持久快照与模型自认为写入的内容一致。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config` schema、工具注册、`todos` 投影单元、`MessageSourceMap` 扩充 |
| [`src/reminder.ts`](src/reminder.ts) | 仅限宿主的 `todoReminder` 投影注册、pre-step 提醒触发与有界片段渲染 |
| [`src/types.ts`](src/types.ts) | `todos` 投影键声明及其载荷类型的唯一归属地 |
| [`src/client.ts`](src/client.ts) | 客户端命名空间对类型出口的再导出 |

### 导出形状

本插件是函数／命名空间插件：导出 `name`、`inject`、`Config`、`apply`，没有默认导出。多余的 `export default` 会让 Loader 的 `unwrapExports` 折叠模块并丢弃 `inject`（参见 [postmortem 0001](../../../docs/postmortem/0001-acp-default-export-drops-inject.zh.md)）。

### 会话投影

当组合挂载 `ctx.sessionProjections`（[`@deepseek-ai/dsh-session-projection`](../../session/session-projection/README.zh.md)）时，本包在注入的子插件中注册 `todos` 单元：投影即有效计划——最新的整份 `todo/write` 列表，首次写入前为 `null`，下一轮次开始时清空，而 `turn/end` 保留刚完成的清单。该键在此处合并进 `SessionProjectionMap`；载体通过历史尾页与 `session/projection` 推送帧提供该值。当 `reminder.enabled` 为 `true` 时，[src/reminder.ts](src/reminder.ts) 还会注册仅限宿主的 `todoReminder` 单元（无 wire 视图），用于追踪未完成的 Todo 条目，并统计自上次写入或收到提醒以来的 assistant 消息数和其他工具调用次数。

### 调用机制

每次调用都会先校验提交的列表是否符合 schema，拒绝不一致的输入，成功后把完整快照作为 `todo/write` 会话事件追加并返回新的计数；当前列表始终是日志中最近一次 `todo/write`（回放时后写覆盖先写）。启用提醒且需要截断时，`renderReminder` 会保留一个以已完成工作和首个未完成条目交界处为中心的连续片段，依次优先保留首个未完成条目、紧邻其前的已完成条目及后续工作，再用剩余字符容纳更早的已完成条目；提醒来源声明 `kind: 'todo-reminder'` 与 `form: 'snapshot'`，并在一个命名 section 中镜像模型可见文本。确切步骤见 [src/index.ts](src/index.ts) 与 [src/reminder.ts](src/reminder.ts)。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从会话子系统逐步进入组页面与生成的目录。

- [Todo 子系统](../../../docs/subsystems/todo.zh.md)——`todo/write` 事件载荷、归属规则与 `TodoItem`。
- [todo 组映射](../README.zh.md)——同级组页面及其包表格。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-todo)——模型接收的 `todo_write` schema。
- [生成的配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-todo)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到什么

模型会看到生成的 [`todo_write` schema](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-todo)：一个对象，含一个必填的 `todos` 数组，元素为 `{ content, status }`，其中 `status` 为 `pending`、`in_progress` 或 `completed`。`todos` 描述说明每次调用都会替换整个列表；工具描述中的活跃状态条款跟随 `allowParallelInProgress`。

#### Token 影响

工具可见的每个请求都有固定 schema 开销；在给定配置下描述与 schema 保持稳定。

#### KV Cache 影响

定义与可见性不变时前缀保持稳定。插件生命周期或作用域限制可能使从此 schema 起的复用失效。

### 工具调用历史与结果

#### 模型看到什么

每次 assistant 工具调用都会在参数中保留整个替换列表。成功时，返回文本以 `Updated todo list: <pending> pending, <inProgress> in progress, <completed> completed.` 开头。如果启用了 `oneCompletionPerWrite` 且至少两项任务尚未完成，工具会在其后追加“Work through the list in order by default. Batch reads within a task. Use `todo_write` with the full list as each task finishes, before starting the next. Mark at most one additional task `completed` per call. For parallel tasks, mark each `in_progress` and report results as they arrive. Keep later tasks `pending`.”这段指引。稳定失败文本为 `Error: invalid arguments: todos[<i>].content must be a non-empty string`、`Error: invalid arguments: todos[<i>].content duplicates "<content>"`，以及——仅在部署设置 `allowParallelInProgress: false` 时——`Error: invalid arguments: at most one task may be in_progress (got <n>)`，均为 `ToolArgsError` `INVALID_ARGS`；另有 `ToolContextUnavailableError` `TOOL_CONTEXT_UNAVAILABLE` 的 `Error: todo_write requires an owning agent session`。完整的 `todo/write` 会话事件是 UI 与回放状态，而非第二条模型消息。

##### 超出单次更新的完成数限制（`ToolArgsError`，`INVALID_ARGS`）

```markdown
Error: invalid arguments: List unchanged. Mark at most one additional task `completed` per call. Resend the full list with one finished task checked off, then report any other completions individually.
```

#### Token 影响

token 用量随模型每次提交的完整列表增长，这些调用参数会保留到压缩（compaction）。结果包含各状态的任务数，并在满足条件时追加固定的进度指引。

#### KV Cache 影响

仅追加；新可见内容位于可复用请求前缀之后，不会使既有 KV-cache 条目失效。

### 过时列表提醒快照

#### 模型看到什么

仅当 `reminder.enabled` 为 `true` 且间隔到期时，下一个获准请求会收到一条保留的用户角色消息。`<items>` 包含最新 Todo 列表中的完整条目行，每个条目保留原始编号并占一行 `[status]`，内容使用 JSON 引号。如果完整消息超过 `reminder.maxReminderChars`，片段会以最后一个已完成条目和首个未完成条目为中心，并包含精确标记 `[todo items outside this excerpt omitted; rebuild or clear the list instead of guessing their contents]`。

##### 提醒模板

```markdown
<system-reminder>
An open task list has remained unchanged. Check it against the current request. Work through the list in order by default. Batch reads within a task. Use `todo_write` with the full list as each task finishes, before starting the next. Mark at most one additional task `completed` per call. For parallel tasks, mark each `in_progress` and report results as they arrive. Keep later tasks `pending`. If unchanged, keep working without rewriting. Revise obsolete tasks or clear the list with `todos: []`. Do not mention this reminder.

Current todo list:
<items>
</system-reminder>
```

#### Token 影响

提醒快照在到期前不消耗 token。每次提醒都会将指引和长度受限的列表片段加入历史，保留至压缩。两个间隔共同控制提醒频率，`reminder.maxReminderChars` 限制每条快照的长度。

#### KV Cache 影响

仅追加；提醒位于可复用请求前缀之后。后续提醒会再增加后缀，而压缩可能替换较早的可见区间。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明工具或可选提醒何时不合适。它们是当前包约束，不是任务积压。

- **仅单一所有者作用域**——列表属于唯一调用 agent 会话；subagent、共享与 swarm 作用域是有意设置的限制，非 agent 调用方会被拒绝。
- **条目形状刻意保持最小**——`content` 加三态 `status`；整表替换不需要稳定 id、优先级或 active-form 字段。
- **整表替换是唯一操作**——没有部分更新、没有回读工具、没有逐项编辑；模型每次调用都必须重新发送完整列表。
- **提醒仅提供建议。** 提醒不会强制 agent 创建列表、验证工作是否完成、更改任务状态或阻止最终回答。提醒被截断时，片段以外的任务可能不会显示。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：未决问题与尚未决定的方向。它明确不具权威性——已交付行为与限制以上文和包代码为准。

#### 未来：跨 agent 与共享列表

单一所有者作用域是有意设置的限制，跨 agent 或共享列表仍是独立的未来设计：它们需要逐项日志增量与显式作用域选择，并会改变模型可见约定。目前尚不存在设计。

</details>
