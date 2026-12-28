---
description: "todo 组地图：基于会话日志的模型侧 todo_write 工具及其可选过时列表提醒，供浏览本组的用户与维护者阅读。"
kind: "package-group"
---

# packages/todo

[English](README.md) | 中文

## 概述

agent（智能体）通过 `todo_write` 规划工作、标记进行中的任务，并在完成后逐项勾选。只有创建列表的 agent 会话可以替换列表。`tool-todo` 将每次更新写入会话日志，并可提醒 agent 核对未完成的任务。交互式宿主展示当前轮次的列表。原始记录跨轮次和重启保留。

## 目录

- [包列表](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包列表

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`tool-todo`](tool-todo/README.zh.md) | 让 agent 维护会话任务列表，并可在启用时提醒 agent 校准未完成列表 | 注册到 `ctx.tools` 与 `ctx.sessionProjections` |

-----

<a id="related-documentation"></a>
## 相关文档

- [Todo 子系统](../../docs/subsystems/todo.zh.md)——`todo/write` 事件载荷、归属规则与 `TodoItem`。
- [生成的工具目录](../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-todo)——模型接收的 `todo_write` schema。
- [生成的配置目录](../../docs/config-catalog.zh.md#deepseek-aidsh-tool-todo)——每个受支持配置字段（含 `reminder`）。

-----

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
