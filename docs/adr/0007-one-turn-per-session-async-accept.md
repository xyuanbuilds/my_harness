# 每个 Session 一次只运行一个 Turn，Prompt 被接受就立即返回

同一个 Session 有 Turn 正在运行时，再发 Prompt 会得到 `409 Conflict`，不排队，也不打断当前的 Turn。ACP 的 Agent Session 本身就是串行的，排队只会掩盖用户的误操作。

Prompt 在 Turn 被接受后立刻返回（`202`，带 `turnId`），不等 Turn 结束。Sandbox 启动最长可能要 60 秒，Handshake 和模型调用的耗时也无法预估。所有进度都通过 Event 推送，启动失败表现为这个 Turn 以 Failed 结束（`sandbox_boot_failed`）。

## Consequences

- Turn Outcome 分为 Completed、Cancelled、Failed 三种（见 GLOSSARY）。Cancelled 的 Turn 在事件流里是 `turn.completed`（`stopReason: "cancelled"`），Failed 的 Turn 是 `turn.error`。这两个是线上传输的事件名，不是领域上的分类。
- 如果在 Sandbox 启动期间收到 Cancel，等 Handshake 完成后不再发送 Prompt，直接以 Cancelled 结束。
