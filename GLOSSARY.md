# Cloud Harness

一个云端智能体平台：用户在网页上与运行在隔离 **Sandbox** 里的 **Agent** 进行多轮对话，**Gateway** 负责调度沙箱、保存全部过程并实时推送给前端。

## 平台组成

**Gateway**：
控制面服务。代表用户与 **Agent** 对话，管理 **Session**、**Sandbox** 和 **Provider**，是 **Event Log** 的唯一写入者。
_Avoid_: 后端、服务端、ACP Host（只在讨论协议角色时用）

**Agent**：
在 **Sandbox** 内运行、通过 ACP 协议对话的智能体进程（当前是 dsh）。可替换，平台不依赖某一个具体实现。
_Avoid_: Harness、引擎、engine、bot

**Sandbox**：
属于某个 **Session** 的隔离执行环境，里面有 **Tunnel**、**Agent** 和 **Workspace**。一个 **Session** 同一时间最多对应一个 **Sandbox**。
_Avoid_: 容器、container、实例、machine

**Sandbox Backend**：
**Sandbox** 实际运行的平台，比如本地 Docker、宿主机进程，以后可能是 E2B 或 K8s。
_Avoid_: Sandbox Provider、驱动（**Provider** 专指模型凭据）

**Tunnel**：
**Sandbox** 内与具体 **Agent** 无关的桥接进程。**Gateway** 只通过它访问 **Sandbox**：一个健康检查端点，一个 ACP 连接端点。
_Avoid_: 代理、proxy、bridge

**Workspace**：
**Sandbox** 内供 **Agent** 读写文件、执行命令的工作目录。**Stop** 后保留，**Destroy** 后丢失。
_Avoid_: 项目目录、cwd

## 会话与轮次

**Session**：
用户看到的一条持续对话，绑定一个 **Provider** 和一个 **Model**。它比任何一个 **Agent Session** 存在得都久。
_Avoid_: 对话、Conversation、chat、thread

**Agent Session**：
**Agent** 内部为某个 **Session** 维护的上下文。一个 **Session** 先后可能有多个 **Agent Session**，每次 **Context Reset** 都会换一个新的。
_Avoid_: ACP session、内部会话

**Turn**：
**Session** 中的一个来回：一条 **Prompt** 加上 **Agent** 处理这条 **Prompt** 的全部过程。每个 **Session** 同一时刻最多有一个正在运行的 **Turn**。
_Avoid_: 消息、message、round、请求

**Prompt**：
用户在一个 **Turn** 开始时发给 **Agent** 的输入。
_Avoid_: 提问、query、input

**Turn Outcome**：
**Turn** 的结局，三选一：**Completed**（**Agent** 自己结束）、**Cancelled**（用户发起 **Cancel** 后结束）、**Failed**（**Sandbox** 启动失败、连接断开、**Agent** 报错或 **Gateway Restart**）。
_Avoid_: 用“完成”泛指 Cancelled；用“error”指 Failed 的 Turn

**Cancel**：
用户请求让正在运行的 **Turn** 提前结束。结局是 **Cancelled**，不会撤销已经执行的操作。
_Avoid_: 中断、停止、abort、stop（**Stop** 是沙箱动作）

## 事件与轨迹

**Event**：
**Session** 里发生的一件事，记录在 **Event Log** 中：**Lifecycle Event**、**Turn** 开始或结束、**Agent** 的一次 **Session Update**。
_Avoid_: 消息、通知、message

**Event Log**：
一个 **Session** 的全部 **Event**，按 **Seq** 排列，只追加不修改。实时推送、断线续传和历史回放都以它为准。
_Avoid_: 历史记录、轨迹表、history

**Seq**：
**Event** 在其 **Session** 内的序号，单调递增，不跳号也不重复。客户端用它记录读到哪里。
_Avoid_: 事件 ID、offset、cursor

**Session Update**：
**Agent** 在 **Turn** 中报告的一条进展：一段思考、一段回复、一次 **Tool Call**、计划或用量。**Gateway** 原样记录，不重新定义它的结构。
_Avoid_: ACP 事件、chunk（chunk 只是其中一类）

**Tool Call**：
**Agent** 在 **Sandbox** 内执行的一个操作，比如运行命令、读写或编辑文件，带有自己的状态变化和输出。
_Avoid_: 工具调用记录、action、step

**Trajectory**：
一个 **Turn** 中 **Agent** 的全部 **Session Update** 依次连起来的过程，是 **Event Log** 中属于这个 **Turn** 的那一段。
_Avoid_: 执行日志、trace、过程记录

**Lifecycle Event**：
报告 **Sandbox Status** 变化的 **Event**，必要时附带原因（如 **Context Reset**、空闲）。
_Avoid_: 状态事件、心跳

## 沙箱生命周期

**Sandbox Status**：
**Session** 的 **Sandbox** 当前处于哪一步：None（还没有）→ Creating → Booting → Handshaking → Ready，或者 Stopped / Error。只有 Ready 时 **Agent** 才能处理 **Prompt**。
_Avoid_: 容器状态、running（这是 **Sandbox Backend** 的说法）

**Lazy Boot**：
**Sandbox** 只在 **Session** 收到 **Prompt** 且没有 Ready 的 **Sandbox** 时才拉起。创建 **Session** 不会启动 **Sandbox**。
_Avoid_: 预热、自动启动

**Handshake**：
**Gateway** 与新启动的 **Agent** 建立连接、协商能力，并打开或恢复 **Agent Session** 的过程。
_Avoid_: 初始化、init、连接

**Stop**：
暂停 **Sandbox**、保留 **Workspace** 和 **Agent** 存下来的上下文，以后可以 **Resume**。由 **Idle Reaping**、**Gateway** 关闭或 **Gateway Restart** 触发。
_Avoid_: 休眠、回收、kill、pause

**Destroy**：
永久删除 **Sandbox** 和它的 **Workspace**。只在删除 **Session** 时发生。
_Avoid_: dispose、清理、remove

**Idle Reaping**：
**Session** 一段时间没有 **Turn** 后，**Gateway** 自动 **Stop** 它的 **Sandbox**。
_Avoid_: 回收、超时销毁、GC

**Resume**：
**Sandbox** 重新拉起后，接上原来的 **Agent Session**，上下文不丢。
_Avoid_: 恢复会话、reload、load

**Context Reset**：
**Resume** 不可用或失败时，**Gateway** 开一个新的 **Agent Session**。**Agent** 忘记之前的对话，但 **Workspace** 里的文件还在。
_Avoid_: 重置会话、新会话

**Orphan Sandbox**：
**Gateway Restart** 后发现的、仍在运行但已没有 **Gateway** 连接的 **Sandbox**。
_Avoid_: 僵尸容器、游离实例

**Gateway Restart**：
**Gateway** 进程重启。之前所有 **Sandbox** 都被 **Stop**，正在运行的 **Turn** 一律 **Failed**。
_Avoid_: 重连、恢复（**Gateway** 不重连旧的 **Agent**）

## 模型与凭据

**Provider**：
用户保存的一套模型访问配置：端点地址、API Key、可用 **Model** 列表和默认 **Model**。其中一个是默认 **Provider**。
_Avoid_: 模型配置、厂商、vendor、账号；不要用来指 **Sandbox Backend**

**Provider Driver**：
**Provider** 所属的 API 类型，决定 **Gateway** 怎样把它的凭据交给 **Agent**（目前有 DeepSeek 和 OpenAI 兼容两种）。
_Avoid_: 类型、协议

**Model**：
**Session** 选定的、由某个 **Provider** 提供的大模型。**Gateway** 在 **Handshake** 时让 **Agent** 切换过去；**Agent** 不认识这个 **Model** 时沿用自己的默认。
_Avoid_: 引擎、LLM

## 访问凭据

**Gateway Token**：
访问 **Gateway** 的唯一凭据。持有它的人能让 **Agent** 在 **Sandbox** 里执行任意命令。
_Avoid_: API Key（那是 **Provider** 的）、密码

**Sandbox Token**：
**Gateway** 访问某一个 **Sandbox** 的 **Tunnel** 时用的凭据，每个 **Sandbox** 一个，从不交给用户。
_Avoid_: 内部 token、密钥
