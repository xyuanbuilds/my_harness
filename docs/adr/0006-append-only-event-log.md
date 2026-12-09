# 追加式 Event Log 是唯一的事实来源

最初的设计是每个 Turn 结束后，把全部 ACP 更新作为一个 JSON 字段（`turns.acpUpdatesJson`）一次写入。这样有两个问题：Turn 进行中 Gateway 崩溃会丢掉整条 Trajectory；SSE 断线后也没有数据可以补发。

现在改成每个 Session 一个只追加的 Event Log（`session_events`，主键是 `(sessionId, seq)`）。每个 Event 先写入数据库再广播。Seq 同时用作 SSE 的 `id:`。实时推送、断线续传（`Last-Event-ID`）和历史回放共用同一个入口：`subscribe(sessionId, afterSeq)`。

## Consequences

- `turn.started` 带上 Prompt 原文，只看 Event Log 就能回放完整对话。`turns` 表只是供列表展示的派生摘要。
- 前端只有一个纯函数 `reduceEvents`，把事件按 Seq 归约成界面状态，同一个 Seq 只处理一次。因此没有引入 Zustand。
- 每条 chunk 都单独写一次 SQLite（WAL 模式），单机 MVP 下够用。如果成为瓶颈，在 `SessionRuntime` 内部批量写入，接口不变。
