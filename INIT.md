# 基于 DeepSeek-Harness 与 ACP 协议的云端 Harness 平台（MVP）基础架构文档

> **权威来源**：领域术语以根目录 [`GLOSSARY.md`](./GLOSSARY.md) 为准，架构决策以 [`docs/adr/`](./docs/adr/) 为准。本文是最初的设计稿和实现记录，两者冲突时以 GLOSSARY 和 ADR 为准。

## 1. 项目背景与 MVP 目标

本项目旨在基于开源智能体运行时 `deepseek-harness`（`@deepseek-ai/dsh`）与行业标准 **ACP（Agent Client Protocol，智能体客户端协议）**，构建一套控制面与执行面彻底解耦、引擎可热插拔的云端智能体底座（Cloud Agent Harness）。

### 1.1 MVP 核心边界

- **要做（In-Scope）**：
  1. **标准化协议解耦（ACP）**：网关与沙箱 Harness 之间统一采用基于 JSON-RPC 2.0 的 **ACP v1 稳定版协议**通信，屏蔽具体 Harness 内部实现差异，支持未来零成本切换底层引擎。
  2. **沙箱化运行**：将 `deepseek-harness`（运行于原生 `acp` 模式）与轻量级通用传输隧道封装进标准 Docker 镜像；MVP 阶段通过本地 Docker Engine 动态启停沙箱实例，后续可直接将该镜像发布至任意云沙箱平台。
  3. **控制面网关（NestJS）**：担任持久化的 **ACP Host / Client**，负责会话生命周期管理、沙箱实例调度、Provider 凭据加密管理，并将 ACP `session/update` 轨迹流持久化后通过 SSE 透出给前端。
  4. **交互工作台（React）**：支持流式多轮对话、实时查看标准 ACP 执行轨迹（思考过程、工具调用如 `bash`/`read`/`edit`、终端输出及文件 Diff）、基础模型 Provider 配置。
  5. **统一工程化（Vite+）**：基于 `vite-plus`（`vp` CLI）统一管理 Monorepo 的依赖、构建、打包、类型检查、Lint/Format 与任务编排。
- **暂不做（Out-of-Scope，留待 V2）**：
  - 多租户计费配额与复杂 RBAC 权限体系（MVP 采用单用户或基础鉴权）。
  - 沙箱内存级快照（Firecracker Snapshot）与跨节点热迁移。
  - 敏感工具的人工审批弹窗交互（MVP 在网关 ACP Client 层默认放行沙箱内操作，协议层已天然预留 `session/request_permission` 扩展点）。

---

## 2. 系统总体架构设计

系统采用 **前端展示层 + 控制面网关（Stateful ACP Host） + 隔离执行面（ACP Sandbox）** 的三层解耦架构：

```text
+-----------------------------------------------------------------------------+
|                             Client Layer (Web)                              |
|   [ apps/web : React 19 + Vite+ ]                                           |
|   ├── Chat View (流式对话 / 模型选择 / 中断生成)                            |
|   ├── Trajectory Inspector (基于 ACP SessionUpdate 渲染思考/工具/Diff/终端) |
|   └── Provider Config Modal (API Key / BaseURL / 默认模型配置)              |
+--------------------------------------+--------------------------------------+
                                       | REST API (配置管理 / 会话控制 / 发消息)
                                       | SSE Stream (推送持久化的 ACP 事件流)
                                       v
+-----------------------------------------------------------------------------+
|                        Control Plane (Gateway Layer)                        |
|   [ apps/gateway : NestJS + SQLite(MVP) ]                                   |
|   ├── ProviderModule      : 模型凭据 AES-GCM 加密存储与连通性探测           |
|   ├── SessionModule       : 会话状态机、历史消息与 ACP 轨迹落库             |
|   ├── AcpClientService    : 基于 @agentclientprotocol/sdk (ACP v1)          |
|   │                         管理 initialize / session/* / permission 回调   |
|   ├── StreamHubService    : 转换并广播 SSE 事件流（支持前端刷新断线重连）   |
|   └── SandboxModule       : 统一调度接口 ISandboxProvider                   |
|         ├── DockerSandboxProvider (MVP 本地验证: dockerode)                 |
|         └── CloudSandboxProvider  (后续无缝扩展: E2B / Daytona / K8s)       |
+--------------------------------------+--------------------------------------+
                                       | 容器生命周期控制 (Docker Engine / Cloud API)
                                       | 内部通信: JSON-RPC 2.0 over WebSocket (Bearer 鉴权)
                                       v
+-----------------------------------------------------------------------------+
|                     Execution Plane (Sandbox Instances)                     |
|   +---------------------------------------------------------------------+   |
|   | Docker Container (Built from docker/sandbox/Dockerfile)             |   |
|   |                                                                     |   |
|   |  [ @repo/acp-tunnel ] (Port: 3080, 引擎无关的通用 WS <-> stdio 管道) |   |
|   |         │  stdin / stdout (NDJSON: 按行分隔的 JSON-RPC 2.0)          |   |
|   |         ▼                                                           |   |
|   |  [ dsh --profile acp ] (@deepseek-ai/dsh 原生 ACP 模式, Node 24)     |   |
|   |   ├── Cordis Agent Loop & Context Compaction                        |   |
|   |   ├── Built-in Tools (bash, read, write, edit, grep) & MCP Client   |   |
|   |   └── Isolated Workspace (/workspace)                               |   |
|   +---------------------------------------------------------------------+   |
+-----------------------------------------------------------------------------+
```

---

## 3. 核心架构决策（ADR）

### 3.1 引入 ACP 协议实现 Harness 引擎“热插拔”

在智能体标准体系中，**MCP 负责“向下”连接工具，ACP 负责“向上”连接宿主与交互端**。

- **收益 1（免侵入开发）**：`deepseek-harness` 官方已原生内置 ACP 运行模式（`dsh --profile acp`，底层由 `@deepseek-ai/dsh-acp` 驱动）。直接对接标准 ACP，省去了编写私有 Cordis 插件拦截内部事件流的维护成本。
- **收益 2（架构可替换性）**：主流开源与商业 Harness（如 `deepseek-harness`、`Goose`、`Claude Code`、`Codex CLI`、`Gemini CLI`）均已支持 ACP。未来若需更换底层智能体引擎，**NestJS 网关与 React 前端无需修改业务代码**，仅需修改沙箱镜像中的 CLI 安装项与启动环境变量（如将 `ACP_AGENT_CMD="dsh --profile acp"` 改为 `"goose acp"`）。
- **版本锁定策略**：全仓统一锁定 `@agentclientprotocol/sdk` 的 **ACP v1 稳定版**入口（暂不使用 `/experimental/v2`），以获得最广泛的生态兼容性。
  - 注意区分 **SDK 版本**与**协议版本**：SDK 包当前为 `2.12.0`（pnpm catalog 精确锁定），其默认入口 `@agentclientprotocol/sdk` 即 ACP **v1 stable**（`PROTOCOL_VERSION = 1`）。业务代码禁止从 `/unstable`、`/experimental/*` 导入协议类型；唯一例外是传输层 `@agentclientprotocol/sdk/experimental/ws-client`（见 §5.2），它不影响协议面。
  - `@deepseek-ai/dsh` 目前**仅发布预发布版本**（`latest` 为 `0.2.2-rc.5`），`npm i -g @deepseek-ai/dsh` 不带版本会直接失败，必须在 Dockerfile 中以 `ARG DSH_VERSION=0.2.2-rc.5` 精确指定。

### 3.2 为什么采用“Gateway 终止 ACP + 前端消费 SSE”的分层模式？

不让浏览器通过 WebSocket 直接与沙箱跑裸 ACP，而是由 **NestJS Gateway 担任有状态的 ACP Client**：

1. **抗断网与页面刷新**：ACP 是有状态的双向 JSON-RPC 2.0 协议（Agent 执行期间会主动向 Client 发送 `session/update` 通知，甚至发起 `session/request_permission` 反向请求）。若绑定在浏览器连接上，用户刷新网页或网络抖动会导致双向 RPC 挂起或中断。由网关维持与沙箱的长连接，前端随时刷新都可从网关数据库拉取已完成轨迹并重新挂载 SSE 增量流。
2. **安全隔离**：沙箱内部连接 Token、容器内网地址及 Provider 凭据完全收敛在网关侧，不对公网客户端暴露。
3. **零映射损耗**：前端消费的 SSE 事件负载直接复用 `@agentclientprotocol/sdk` 的 `SessionUpdate` TypeScript 类型，无需重复造轮子定义复杂的工具与 Diff 数据结构。

### 3.3 沙箱传输桥接：通用 `WS <-> stdio` 隧道（`packages/acp-tunnel`）

- **背景**：包括 `@deepseek-ai/dsh-acp` 在内的绝大多数 ACP Agent 默认基于本地进程 `stdio`（标准输入输出 NDJSON）通信，而云端沙箱要求通过网络端口暴露服务。
- **方案**：在沙箱内放置一个极简、零引擎耦合的守护进程 `@repo/acp-tunnel`（监听容器 `3080` 端口）：
  - `GET /health`：供网关轮询容器就绪状态。
  - `WS /acp`：校验内部 `Authorization: Bearer <SANDBOX_TOKEN>` 后，拉起配置的 ACP Agent 子进程（默认 `dsh --profile acp`），将收到的 WebSocket JSON-RPC 消息逐行写入子进程 `stdin`，并将子进程 `stdout` 的 JSON-RPC 响应/通知实时推回 WebSocket，`stderr` 则作为沙箱诊断日志采集。

### 3.4 沙箱平台解耦设计（本地 Docker -> 云沙箱平滑演进）

1. **纯网络交互契约**：网关与沙箱之间仅依赖 `HTTP /health` 与 `WS /acp` 两个端点及启动环境变量，**严禁依赖宿主机目录挂载（Volume Bind）或 `docker exec` 传递业务指令**。
2. **抽象 `ISandboxProvider` 驱动接口**：

   ```typescript
   export interface SandboxLaunchOptions {
     sessionId: string;
     env: Record<string, string>; // 注入 Provider 凭据、SANDBOX_TOKEN、ACP_AGENT_CMD 等
     memoryMb?: number;
     cpuCores?: number;
   }

   export interface SandboxInstanceInfo {
     sandboxId: string;
     acpWsUrl: string; // 本地如 ws://127.0.0.1:49152/acp，云端如 wss://<id>.sandbox.vendor.com/acp
     healthHttpUrl: string; // 健康检查地址
     status: "creating" | "running" | "stopped" | "error";
   }

   export interface ISandboxProvider {
     createAndStart(opts: SandboxLaunchOptions): Promise<SandboxInstanceInfo>;
     stop(sandboxId: string): Promise<void>;
     destroy(sandboxId: string): Promise<void>;
     checkHealth(sandboxId: string): Promise<boolean>;
   }
   ```

   - **MVP 本地验证**：使用 `DockerSandboxProvider`（基于 `dockerode` 管理本地容器与随机端口映射）。
   - **云端生产演进**：使用同一份 `Dockerfile` 构建镜像上传至云沙箱平台（如 E2B、Daytona、Fly Machines、K8s），实现 `CloudSandboxProvider` 即可无缝切换。

### 3.5 Provider 配置与 ACP 的职责边界划分

标准 ACP 协议专注于会话控制、模型切换与执行轨迹，不负责传输底层厂商的敏感 `API Key` 与私有 `Base URL`。两者的职责切分如下：

- **控制面（Provider 凭据注入）**：用户在前端配置 Provider（`API Key`、`Base URL`、默认 `Model`）-> NestJS 网关加密落库 -> 拉起沙箱容器时，通过进程环境变量（如 `DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`）注入容器环境（符合 `dsh` 安全规范：禁止将 `DEEPSEEK_BASE_URL` 写入 `/workspace/.env`，防止恶意仓库篡改网关地址窃取密钥）。
- **ACP 协议面（会话与模型调度）**：容器拉起并建立 ACP 连接后，网关通过 ACP 标准方法 `session/new`（传入 `cwd: '/workspace'` 及可选 `mcpServers`）初始化会话。**ACP v1 stable 中不存在 `session/set_model`**（v1 stable 会话方法为 `new / load / resume / prompt / cancel / close / list / delete / set_mode / set_config_option`），模型切换应读取 `session/new` 响应中的 `configOptions`，找到模型类选项后调用 `session/set_config_option`；若 Agent 未暴露模型选项，则退化为“通过容器环境变量固定模型，换模型即重建沙箱”。

---

## 4. 基于 `vite-plus` 的 Monorepo 工程架构

项目统一采用 `vite-plus`（`vp` CLI）构建。利用其内置的 Vite、Rolldown、`tsdown`（`vp pack`）、Oxlint、Oxfmt 与任务编排缓存能力，保持全仓极简配置。

### 4.1 仓库目录结构

> 网关内部模块划分以 §8.1 为准（`acp/session/stream` 收敛为 `runtime/`）。

```text
cloud-dsh-platform/
├── apps/
│   ├── web/                        # React 19 前端工作台 (Vite + Rolldown 构建)
│   │   ├── src/
│   │   │   ├── components/
│   │   │   │   ├── chat/           # 对话消息流、输入框、停止生成按钮
│   │   │   │   ├── trajectory/     # ACP 轨迹查看器 (Thought / ToolCall / Terminal / Diff)
│   │   │   │   └── settings/       # Provider 配置管理弹窗
│   │   │   ├── hooks/              # useSessionStream (SSE 订阅与增量合并状态机)
│   │   │   └── stores/             # Zustand 状态管理
│   │   ├── vite.config.ts
│   │   └── package.json
│   │
│   └── gateway/                    # NestJS 控制面网关 (Stateful ACP Host)
│       ├── src/
│       │   ├── modules/
│       │   │   ├── provider/       # Provider CRUD、AES-256-GCM 加解密、连通性验证
│       │   │   ├── sandbox/        # ISandboxProvider 接口、DockerSandboxProvider、空闲回收
│       │   │   ├── acp/            # AcpClientService (封装 @agentclientprotocol/sdk 与 WS 流适配)
│       │   │   ├── session/        # 会话编排、消息持久化、中断转发
│       │   │   └── stream/         # SSE 事件广播中心
│       │   └── main.ts
│       ├── drizzle/ (或 prisma/)   # MVP 使用 SQLite 零外部数据库依赖
│       ├── tsconfig.build.json     # 开启装饰器元数据支持
│       └── package.json
│
├── packages/
│   ├── shared/                     # 跨端共享契约包 (使用 vp pack / tsdown 打包)
│   │   ├── src/
│   │   │   ├── acp-events.ts       # 基于 @agentclientprotocol/sdk 派生的统一 SSE 事件信封
│   │   │   └── dto.ts              # REST 接口请求/响应 DTO 类型定义
│   │   └── package.json
│   │
│   └── acp-tunnel/                 # 沙箱内通用 WS <-> stdio JSON-RPC 桥接器 (使用 vp pack 打包单文件)
│       ├── src/
│       │   ├── index.ts            # HTTP /health + WebSocket /acp 服务入口
│       │   └── process-bridge.ts   # 子进程拉起 (默认 dsh --profile acp) 与 NDJSON 行流转发
│       └── package.json
│
├── docker/
│   └── sandbox/
│       ├── Dockerfile              # 集成 Node 24 + @deepseek-ai/dsh + @repo/acp-tunnel
│       └── entrypoint.sh           # 初始化工作区权限并启动 acp-tunnel
│
├── pnpm-workspace.yaml             # Workspace 包声明与统一依赖版本 Catalog (锁定 acp sdk 与 dsh 版本)
├── vite.config.ts                  # Vite+ 根配置 (全局 Oxlint / Oxfmt / Task 拓扑编排)
└── package.json                    # 根脚本入口
```

### 4.2 `vite-plus` 工具链配置要点

1. **`packages/acp-tunnel` 独立零依赖产物打包**：
   使用 `vp pack`（底层 `tsdown`）将 `acp-tunnel` 及其轻量级 WS 依赖打包为独立的 ESM bundle（`dist/index.mjs`），这样在构建沙箱 Docker 镜像时无需把整个 Monorepo 的 `node_modules` 拷入镜像，大幅减小沙箱镜像体积。
2. **NestJS 与 `vite-plus` 协同**：
   - 根目录 `vite.config.ts` 使用 `defineConfig` 统一接管全仓 `vp check`（Oxfmt + Oxlint + 类型检查）。针对 `apps/gateway/**/*.ts` 在 `lint.overrides` 中适配 NestJS 依赖注入构造函数规则。
   - `apps/gateway` 编译运行采用 `@swc/cli`（确保 `emitDecoratorMetadata` 反射元数据完整；不用 `@nestjs/cli`，见 §8.7），注册进子包 `dev`/`build` 脚本后由根部 `vp run` 统一调度。

---

## 5. 核心模块详细设计

### 5.1 沙箱镜像与 `acp-tunnel` 设计（`docker/sandbox/Dockerfile`）

- **基础运行环境**：选用 `node:24-bookworm-slim`（`@deepseek-ai/dsh@0.2.2-rc.5` 声明 `engines.node >=24.9.0`，构建时需校验镜像内 Node 小版本；宿主机开发环境 Node 22.18+ 即可，仅沙箱需要 Node 24），预装 `git`、`bash`、`curl`、`ripgrep` (`rg`)、`jq`、`python3`。
- **核心组件安装**：
  - 全局安装固定版本的 `@deepseek-ai/dsh`（避免上游破坏性变更）。
  - 拷入 `@repo/acp-tunnel/dist` 构建产物。
- **非特权隔离运行**：
  - 创建普通用户 `agent`（UID `1000`），默认工作区 `/workspace` 与配置目录 `/home/agent/.dsh`（设置 `DSH_HOME=/home/agent/.dsh`；`acp` profile 首次启动会从内置模板自动初始化到该目录，因此必须可写）。
  - `dsh` 以**调用进程的 cwd** 作为工作区根目录，`acp-tunnel` spawn 子进程时必须显式传 `cwd: ACP_CWD`。
  - 容器默认环境变量：`PORT=3080`、`ACP_AGENT_CMD="dsh --profile acp"`、`ACP_CWD="/workspace"`。
- **本地 Docker 资源与安全配额**：
  - 限制单沙箱 `2 CPU` / `2GB RAM` / `PidsLimit: 256`。
  - `CapDrop: ['ALL']`，`SecurityOpt: ['no-new-privileges:true']`。

### 5.2 NestJS `AcpClientService` 适配设计

> **修订（已对照 `@agentclientprotocol/sdk@2.12.0` 核实）**：SDK 2.x 的 v1 入口**已不再导出 `ClientSideConnection`**，改为 builder 风格的 `client({ name })` API；同时 SDK 自带 WebSocket 传输 `createWebSocketStream`（`@agentclientprotocol/sdk/experimental/ws-client`），无需手写 WS → Web Stream 适配器。

在 `apps/gateway` 中：

1. **传输层**：`createWebSocketStream(acpWsUrl, { WebSocket: ws.WebSocket, headers: { Authorization: "Bearer <SANDBOX_TOKEN>" } })` 直接得到 SDK 所需的 `Stream`（Node 侧需显式注入 `ws` 构造器）。
2. **连接握手与会话初始化流程**（`client({ name: 'cloud-harness-gateway' }).onRequest(...).onNotification(...).connectWith(stream, async (ctx) => { ... })`）：
   - `ctx.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })` —— **关键设计**：显式声明客户端不接管本地文件系统与终端，强制 Harness 所有文件读写与命令执行均在**沙箱容器内部**闭环完成。记录返回的 `agentCapabilities.sessionCapabilities.resume`，决定空闲回收后能否 `session/resume` 恢复（见 §8.4）。
   - `ctx.request(methods.agent.session.new, { cwd: '/workspace', mcpServers: [] })`，获取 `acpSessionId` 并绑定至网关会话表。
3. **注册 Client 侧处理器**：
   - `onNotification(methods.client.session.update, ...)`：实时收到沙箱推送的思考块、文本流、工具调用状态、终端输出或文件 Diff，**先追加写入 `session_events` 事件日志（分配 `seq`），再广播给 SSE 订阅者**（见 §8.2）。
   - `onRequest(methods.client.session.requestPermission, ...)`：MVP 阶段因执行环境已在隔离容器内，默认自动选择 `kind === 'allow_once'` 的选项（同时将该权限请求事件记录进轨迹供前端查看；V2 可改为挂起等待前端用户点击确认）。
   - 具体方法常量名以 SDK 导出的 `methods` 对象为准，实现时以类型检查校验。

### 5.3 前后端统一 SSE 事件契约（`packages/shared/src/acp-events.ts`）

网关向前端推送的 SSE 数据流采用“平台生命周期外壳 + 原生 ACP `SessionUpdate` 内核”的组合结构。

> **修订**：所有事件统一外包一层 `{ seq: number; event: GatewaySseEvent }` 信封（实现见 `packages/shared/src/acp-events.ts`）。`seq` 为会话内单调递增序号，同时作为 SSE 的 `id:` 字段；浏览器断线重连时自动携带 `Last-Event-ID`，网关从该序号之后补发——这是 §3.2 所说“刷新/断线可恢复”的具体机制，原设计中缺失。

```typescript
import type { SessionUpdate, StopReason } from "@agentclientprotocol/sdk";

export type GatewaySseEvent =
  // 1. 沙箱容器生命周期状态事件（平台层）
  | {
      type: "sandbox.lifecycle";
      sessionId: string;
      status: "creating" | "booting" | "acp_handshaking" | "ready" | "stopped" | "error";
      message?: string;
      timestamp: number;
    }
  // 2. 标准 ACP 会话实时更新事件（直接透传 ACP v1 SessionUpdate）
  // 包含: agent_thought_chunk | agent_message_chunk | tool_call | tool_call_update | plan | current_mode_update
  | {
      type: "acp.session_update";
      sessionId: string;
      turnId: string;
      update: SessionUpdate;
      timestamp: number;
    }
  // 3. 单轮对话结束与异常事件
  | {
      type: "turn.completed";
      sessionId: string;
      turnId: string;
      stopReason: StopReason; // 如 'end_turn' | 'cancelled' | 'max_tokens'
      timestamp: number;
    }
  | {
      type: "turn.error";
      sessionId: string;
      turnId: string;
      code: string;
      message: string;
      timestamp: number;
    };
```

### 5.4 NestJS Gateway 数据模型与核心 API

#### 核心 SQLite 表结构

1. **`providers`**：`id`, `name`, `driver` (`deepseek` | `openai-compatible`), `baseUrl`, `encryptedApiKey`, `modelsJson` (可用模型列表), `defaultModel`, `isDefault`, `createdAt`。
2. **`sessions`**：`id`, `title`, `providerId`, `model`, `acpSessionId` (沙箱内 ACP 会话 ID), `sandboxId`, `sandboxStatus`, `lastActiveAt`, `createdAt`。
3. **`turns`**：`id`, `sessionId`, `userPrompt`, `assistantText` (聚合后的最终回复), `acpUpdatesJson` (按序存储该轮所有 `SessionUpdate` 归档，用于历史回放), `stopReason`, `status`, `createdAt`。
4. **`session_events`**：追加式事件日志，取代 `turns.acpUpdatesJson`，详见 §8.2。

#### 对外 REST / SSE 接口清单

| 方法与路径                      | 职责说明                                                                           |
| :------------------------------ | :--------------------------------------------------------------------------------- |
| `GET /api/providers`            | 查询已配置的 Provider 列表（API Key 脱敏展示）                                     |
| `POST /api/providers`           | 创建/更新 Provider 配置（AES-256-GCM 加密存储）                                    |
| `POST /api/providers/:id/test`  | 测试 Provider BaseURL 与 API Key 有效性                                            |
| `POST /api/sessions`            | 创建新会话（绑定指定 Provider 与 Model）                                           |
| `GET /api/sessions/:id`         | 获取会话元信息及所有历史 `turns`（含完整 ACP 轨迹回放数据）                        |
| `GET /api/sessions/:id/stream`  | **SSE 实时订阅端点**，持续输出 `GatewaySseEvent`                                   |
| `POST /api/sessions/:id/prompt` | 发送用户提问：若沙箱未运行则自动拉起并完成 ACP 握手，随后调用 ACP `session/prompt` |
| `POST /api/sessions/:id/cancel` | 中断当前执行：底层向沙箱发送标准 ACP `session/cancel` 通知                         |
| `DELETE /api/sessions/:id`      | 删除会话并销毁对应的沙箱实例                                                       |

### 5.5 React Web 工作台设计（`apps/web`）

前端页面围绕 ACP 的标准数据结构做组件化映射，采用**三栏式布局**：

1. **左侧栏（会话导航与 Provider 设置）**：
   - 会话列表及对应沙箱状态指示灯（运行中 / 已休眠）。
   - 底部 **Provider 配置弹窗**：内置 DeepSeek 官方模板（默认 `https://api.deepseek.com`）与自定义 OpenAI 兼容端点配置，支持填写 API Key、添加模型列表并一键验证连通性。
2. **中间主栏（流式对话视图）**：
   - 实时拼接 `agent_thought_chunk` 渲染为可折叠的“思考过程（Thinking）”区块。
   - 实时拼接 `agent_message_chunk` 渲染 Markdown 回复正文。
   - 内嵌轻量级 `tool_call` 状态条（展示 ACP 标准 `kind` 图标：`execute` 终端、`read` 读取、`edit` 修改、`search` 搜索，以及 `pending -> in_progress -> completed/failed` 状态流转），点击可联动展开右侧详情。\*若 Agent 返回 `plan` 更新事件，在输入框上方展示实时任务进度清单（Todo Plan）。
3. **右侧详情栏（ACP Trajectory Inspector）**：
   - 按时间序展示当前会话所有 `tool_call` 卡片及其关联的 `tool_call_update`。
   - 根据 ACP `ToolCallContent` 类型自动切换渲染器：
     - 普通文本/终端输出：使用等宽暗色终端视图渲染。
     - `diff` 类型内容（包含 `path`, `oldText`, `newText`）：直接渲染代码变更对比视图（Diff Viewer）。

---

## 6. 核心交互时序流程（基于 ACP 的懒启动与多轮对话）

```text
React Web               NestJS Gateway              Docker Engine          Sandbox (acp-tunnel + dsh)
   |                    (ACP Host/Client)                 |                            |
   |-- 1. 订阅 SSE 流 -------->|                          |                            |
   |   GET /sessions/1/stream  |                          |                            |
   |                           |                          |                            |
   |-- 2. 发送提问 ----------->|                          |                            |
   |   POST /sessions/1/prompt |                          |                            |
   |                           |-- 3. 解密 Provider 凭据  |                            |
   |<-- SSE: sandbox.creating -|-- 4. 创建并拉起容器 ---->|                            |
   |                           |   (注入 KEY/URL/TOKEN)   |-- 启动容器进程 ----------->|
   |                           |                          |                            |-- 启动 WS :3080
   |                           |-- 5. 轮询 GET /health ------------------------------->|
   |<-- SSE: acp_handshaking --|<-- 200 OK --------------------------------------------|
   |                           |                                                       |
   |                           |-- 6. 建立 WS /acp 连接 ------------------------------->|
   |                           |                                                       |-- spawn("dsh --profile acp")
   |                           |-- ACP RPC: initialize ------------------------------->|
   |                           |<-- ACP Resp: agentCapabilities -----------------------|
   |                           |-- ACP RPC: session/new (cwd: "/workspace") ---------->|
   |<-- SSE: sandbox.ready ----|<-- ACP Resp: { sessionId: "acp_xxx" } ----------------|
   |                           |                                                       |
   |                           |-- 7. ACP RPC: session/prompt ------------------------>|
   |                           |                                                       |-- 调用大模型 API
   |<-- SSE: thought_chunk ----|<-- ACP Notify: session/update (agent_thought_chunk) --|
   |<-- SSE: tool_call --------|<-- ACP Notify: session/update (tool_call: bash) ------|-- 沙箱内执行命令
   |<-- SSE: tool_call_update -|<-- ACP Notify: session/update (tool_call_update) -----|
   |<-- SSE: message_chunk ----|<-- ACP Notify: session/update (agent_message_chunk) --|
   |                           |<-- ACP Resp: { stopReason: "end_turn" } --------------|
   |                           |-- 8. 归档本轮文本与 ACP 轨迹至 SQLite                 |
   |<-- SSE: turn.completed ---|                                                       |
```

_(注：**后续对话轮次**直接复用已建立的 ACP WebSocket 连接与 `acpSessionId` 调用步骤 7，延迟为毫秒级；当会话闲置超过 15 分钟，网关 `IdleReaper` 自动停止容器回收资源，下次提问时通过 `session/resume` 恢复上下文，失败则 `session/new`（见 §8.4）。)_

---

## 7. MVP 分阶段实施路线图

- **Milestone 1：Vite+ Monorepo 骨架与 ACP 共享契约（Day 1）**
  - 使用 `vp` 初始化 Monorepo（`apps/web`, `apps/gateway`, `packages/shared`, `packages/acp-tunnel`）。
  - 引入 `@agentclientprotocol/sdk` 定义 `packages/shared` 中的 SSE 事件结构，跑通全仓 `vp check` 与 `vp pack`。
- **Milestone 2：`acp-tunnel` 与本地沙箱镜像验证（Day 2 - Day 3）**
  - 实现不到 100 行核心代码的 `packages/acp-tunnel`（HTTP `/health` + WS `<->` `stdio` 进程桥接）。
  - 编写 `docker/sandbox/Dockerfile` 集成 `@deepseek-ai/dsh`。本地手动 `docker run` 启动容器，编写最小测试脚本通过 `@agentclientprotocol/sdk` 连入 `ws://localhost:3080/acp`，跑通 `initialize -> session/new -> session/prompt` 全链路并观测 `dsh` 输出的 ACP 事件流。
- **Milestone 3：NestJS Gateway 控制面闭环（Day 4 - Day 5）**
  - 完成 SQLite 表结构、Provider AES-GCM 加密配置接口。
  - 完成 `DockerSandboxProvider`（容器调度、端口动态分配、空闲超时回收）与 `AcpClientService`（WS Stream 适配、自动权限放行、轨迹持久化与 SSE 转发）。
- **Milestone 4：React Web 工作台开发与端到端联调（Day 6 - Day 7）**
  - 完成 Provider 配置弹窗、流式对话气泡以及基于 ACP `SessionUpdate` 的右侧过程查看器（含终端输出与文件 Diff 展示）。
  - 端到端验收：在网页配置 DeepSeek API Key -> 让智能体在沙箱内创建项目、运行脚本并排错 -> 验证思考流、工具过程、取消中断（`session/cancel`）以及刷新页面历史轨迹回放均正常工作。

---

## 8. MVP 补充决策（初始化前评审新增）

以下内容是原文档未定义、但不定下来就无法开工或会在 M3/M4 返工的部分。

### 8.1 网关模块深度调整：收敛为一个深模块 `SessionRuntime`

§4.1 把网关拆成 `acp / session / stream / sandbox / provider` 五个模块。按“删除测试”审视：`StreamHubService` 只是把 `sessionUpdate` 转发给 SSE，删掉后复杂度不会扩散到别处，是一个**浅的转发层**；`AcpClientService` 与 `SessionModule` 之间共享“沙箱是否就绪 / 当前是否有进行中的轮次 / acpSessionId”这组状态，拆开后两边都得知道对方的不变式。

调整为：**一个深模块 + 两个真实 Seam**。

```typescript
// apps/gateway/src/runtime/session-runtime.ts —— Controller 只依赖这个接口
interface SessionRuntime {
  /** 懒启动沙箱 + ACP 握手（若需要）后发起一轮对话；会话已有进行中的轮次时抛 TurnInProgressError（HTTP 409）。 */
  prompt(sessionId: string, text: string): Promise<{ turnId: string }>;
  /** 向沙箱发送 session/cancel；无进行中轮次时为 no-op。 */
  cancel(sessionId: string): Promise<void>;
  /** 先回放 seq > afterSeq 的已持久化事件，再无缝衔接实时事件；SSE 与历史回放共用此入口。 */
  subscribe(sessionId: string, afterSeq: number): AsyncIterable<SequencedEvent>;
  /** 停止 ACP 连接并销毁沙箱。 */
  dispose(sessionId: string): Promise<void>;
}
```

隐藏在其后的实现：沙箱懒启动与健康轮询、ACP 握手、单会话单轮次互斥、事件 `seq` 分配与落库、权限自动放行、空闲回收（IdleReaper）、网关重启后的孤儿容器清理。

Seam（每个都有两个 Adapter，因此是真实 Seam 而不是假设的）：

| Seam                                            | 生产 Adapter                         | 测试/本地 Adapter                                                                                                          |
| :---------------------------------------------- | :----------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| `SandboxProvider`（§3.4 的 `ISandboxProvider`） | `DockerSandboxProvider`（dockerode） | `LocalProcessSandboxProvider`：在宿主机直接 spawn `acp-tunnel` 进程，无需 Docker 即可跑集成测试                            |
| `ACP_AGENT_CMD`（沙箱内被桥接的 Agent 进程）    | `dsh --profile acp`                  | `fake-acp-agent`：基于 SDK `agent()` 写的脚本化假 Agent，按剧本吐出 thought/tool_call/diff/message，**不消耗模型 API Key** |

`ProviderModule`（凭据 CRUD + 加解密）与运行时无共享状态，保持独立。

### 8.2 事件日志取代“每轮一个 JSON 大字段”

§5.4 的 `turns.acpUpdatesJson` 只能在轮次结束后整体写入：轮次进行中网关崩溃会丢失全部轨迹，且 SSE 断线补发无数据可读。改为追加式事件表：

- **`session_events`**：`sessionId`, `seq`（会话内单调递增，与 SSE `id` 一致）, `turnId`（可空，生命周期事件无轮次）, `type`, `payloadJson`, `createdAt`；主键 `(sessionId, seq)`。
- **`turns`** 去掉 `acpUpdatesJson`，保留 `userPrompt / assistantText / stopReason / status`，作为列表展示用的派生摘要。
- 历史回放 = `subscribe(sessionId, 0)`；刷新恢复 = `subscribe(sessionId, lastEventId)`。前端只需一套“按 seq 归约事件”的状态机。
- `agent_message_chunk` 等高频小事件逐条写 SQLite 在单机 MVP 下可接受（WAL 模式）；若成为瓶颈，在 `SessionRuntime` 内部做 50ms 批量写入，不影响接口。

### 8.3 并发与状态机

- 同一会话同一时刻只允许一个进行中的轮次；重复 `POST /prompt` 返回 `409 Conflict`。
- `sessions.sandboxStatus`：`none → creating → booting → acp_handshaking → ready → (idle 15min) → stopped`，任何阶段失败进入 `error`，下一次 `prompt` 从 `error/stopped/none` 重新拉起。
- 沙箱启动超时：健康检查 60s 未就绪即判定失败（首次需初始化 dsh profile，不宜过短）。

### 8.4 空闲回收后的上下文恢复

IdleReaper **停止**（`stop`）而非**销毁**（`destroy`）容器。dsh 把会话持久化在 `$DSH_HOME/sessions/--workspace--/<acpSessionId>/session.v4.jsonl.zstd`，随容器文件系统保留。重新拉起后：

1. 若 `initialize` 返回 `agentCapabilities.sessionCapabilities.resume`，调用 `session/resume`（`{ sessionId, cwd: '/workspace', mcpServers: [] }`）恢复；
2. 不支持或失败则调用 `session/new`，并推送 `sandbox.lifecycle`（`message: "context_reset"`），UI 显示“上下文已重置，工作区文件保留”。

> **修订**：原设计中的 `session/load` 第二选择**不实现**（dsh 不支持 load，且需要丢弃重放事件），见 ADR-0008。

只有 `DELETE /api/sessions/:id` 才 `destroy`。

### 8.5 网关重启与孤儿容器

`DockerSandboxProvider` 创建容器时打标签 `cloud-harness.session=<sessionId>`。网关启动时：列出带该标签的容器 → 全部 `stop` → 将数据库中非 `stopped/error` 的会话置为 `stopped`，进行中的轮次置为 `turn.error`（`code: "gateway_restart"`）。MVP 不做“重启后重连仍在运行的 ACP 连接”。

### 8.6 鉴权、密钥与配置

| 环境变量（网关）   | 用途                                                                                                                                                     |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_TOKEN`    | 单用户鉴权：前端 REST 请求带 `Authorization: Bearer`；SSE 因 `EventSource` 不能设置 Header，改用 `?token=` 查询参数（或同站 Cookie）。**必填**，见 §8.12 |
| `PROVIDER_ENC_KEY` | AES-256-GCM 主密钥（32 字节 base64）；缺失时网关拒绝启动                                                                                                 |
| `SANDBOX_IMAGE`    | 沙箱镜像名，默认 `cloud-harness/sandbox:dev`                                                                                                             |
| `DATABASE_PATH`    | SQLite 文件路径，默认 `./data/gateway.db`                                                                                                                |

`SANDBOX_TOKEN` 每个沙箱随机生成（32 字节）。**修订：需要存进 `sessions.sandbox_token`**，因为 Docker 重新启动已停止的容器时会沿用创建时的环境变量；如果 token 只存在内存里，网关重启后就连不上这些容器了。它只是本机内部网络上的凭据，MVP 阶段明文存放；V2 可以用 `PROVIDER_ENC_KEY` 加密。

其他网关环境变量：

| 环境变量            | 用途                                                                                                 |
| :------------------ | :--------------------------------------------------------------------------------------------------- |
| `SANDBOX_DRIVER`    | `docker`（默认）或 `local`。`local` 在宿主机直接起 `acp-tunnel` 进程，**没有隔离**，只用于开发和测试 |
| `LOCAL_SANDBOX_DIR` | `local` 驱动的沙箱目录，默认 `./data/sandboxes`                                                      |
| `ACP_AGENT_CMD`     | 覆盖沙箱内的 Agent 命令（测试时指向假 Agent）                                                        |
| `IDLE_TIMEOUT_MS`   | 空闲回收时间，默认 15 分钟                                                                           |

### 8.7 选型落定（消除文档中的“或”）

- ORM：**Drizzle + better-sqlite3**（`prisma/` 选项移除）。better-sqlite3 含原生构建脚本，需在 `pnpm-workspace.yaml` 的 `allowBuilds` 中显式批准。
- Docker：`dockerode`；macOS Docker Desktop 下端口映射到 `127.0.0.1:<随机端口>`，网关以宿主机身份访问。
- 前端：React 19 + Zustand + `@vitejs/plugin-react`；Diff 渲染选用轻量库（M4 再定，不影响骨架）。
- TypeScript：Vite+ 模板默认 TypeScript 7（原生编译器）。NestJS 依赖 `emitDecoratorMetadata`，网关的**编译**直接用 `@swc/cli`（`.swcrc` 开启 `legacyDecorator` + `decoratorMetadata`），TS 7 只负责类型检查（`vp check`）。**不使用 `@nestjs/cli`**：它依赖 TypeScript 编译器 API，而 TS 7.0 不再提供（官方预计 7.1 恢复）。

### 8.8 测试策略

- `packages/acp-tunnel`：用一个 echo 子进程验证 WS ↔ stdio 双向行转发、鉴权拒绝、`/health`、子进程退出时关闭 WS。
- `packages/shared`：纯类型 + 少量守卫函数，单元测试。
- 网关核心：`SessionRuntime` 通过其接口测试，组合 `LocalProcessSandboxProvider` + `fake-acp-agent`，覆盖 懒启动 → 多轮 → 取消 → 断线补发 → 空闲回收恢复。不 mock ACP SDK 内部。
- 端到端（M4）：真实 Docker + 真实 dsh + 真实 DeepSeek Key，手工验收清单见 §7。

### 8.9 dsh 实测记录（2026-11-29，镜像 `cloud-harness/sandbox:dev`，dsh 0.2.2-rc.5，容器内 Node 24.22.3）

用 `apps/gateway/scripts/acp-probe.mts` 经 `acp-tunnel` 连接真实 dsh 的结果：

- `initialize` → `agentInfo: deepseek-harness-acp@0.0.1`，`protocolVersion: 1`，`authMethods: []`。
- `agentCapabilities`：`mcpCapabilities.http`；`promptCapabilities` 的 image/audio/embeddedContext 均为 `false`（前端 MVP 只发纯文本）；`sessionCapabilities: { close, list, resume }`；**没有 `loadSession`**。
- `session/new` 返回的 `configOptions`：
  - `id: "model"`（`category: "model"`），选项值是 **JSON 字符串编码的 `[routeId, modelId]`**，如 `"[\"deepseek-official\",\"deepseek-v4-flash\"]"`。网关调用 `session/set_config_option` 时原样回传选项的 `value`，不要自己拼。
  - `id: "reasoning_effort"`（`category: "thought_level"`）：`off | low | high | max`，默认 `high`。
- `docker stop` + `docker start` 后，用原 `sessionId` 调 `session/resume` 成功。
- `session/prompt` 全链路已跑通（写文件 → 运行 → 编辑 → 再运行，约 4–10 秒，`stopReason: end_turn`）。

**`session/prompt` 实测结论，以及对 §5.1 / §5.2 / §5.5 的修正：**

1. **dsh 自带命令沙箱，必须关掉。** dsh 默认以 `workspace-write` 模式执行 bash，依赖 bubblewrap 或 Landlock；在 `CapDrop: ALL` 的容器里无法启动。结果每条命令先失败一次，模型再自行申请 `danger-full-access` 并触发 `session/request_permission`，被网关自动放行后才执行。这会浪费调用，而且行为取决于模型判断。解决：镜像设置 `DSH_PERMISSION_MODE=danger-full-access`（dsh-base 读取它，同时把审批策略设为 `never`）。容器本身就是隔离边界，不需要两层沙箱。
2. **设置后 dsh 不再发 `session/request_permission`。** 网关的自动放行处理器仍保留，供其他引擎使用。V2 若要做人工审批，需改回 `ask` 策略，见 dsh `permission` 条目的 presets 配置。
3. **所有工具调用的 `kind` 都是 `"other"`**，工具名在 `title` 里（`bash` / `write` / `edit` / `read` 等），参数在 `rawInput` 里。§5.5 设想的“按 `kind` 显示 execute/read/edit 图标”不成立，前端改为按 `title` 映射图标。
4. **没有 `diff` 类型的内容，也没有 `locations`。** `tool_call_update.content` 都是 `{ type: "content", content: { type: "text", text } }`。Diff 视图需要从 `tool_call.rawInput` 推导：
   - `edit`：`{ file_path, old_string, new_string }`，直接作为 old/new 文本对比；
   - `write`：`{ file_path, content }`，显示为新增文件；
   - `bash`：`{ command, justification?, sandbox_permissions? }`，输出在 update 的 text 里，用终端样式显示。
   - 前端渲染器应设计成“先看 ACP 标准 `diff` 内容，没有再按 `title` + `rawInput` 推导”，这样换其他引擎时仍然可用。
5. **流式粒度很粗。** 每段思考和回复都只来了一个 `agent_thought_chunk` / `agent_message_chunk`，内容是整段文本，不是逐字推送。前端照常按 chunk 拼接即可，但不要指望打字机效果。
6. **会发 `usage_update`**（每次模型调用后一条，§5.3 未列出）。原样透传并落库，前端可选显示 token 用量。
7. 权限请求的选项 id 是 `allow-once` / `reject-once`。按 `kind` 选择，不要写死 id。

### 8.10 M3 实现记录（2026-11-30）

网关代码位置：`apps/gateway/src/runtime/`（`SessionRuntime` 及其两个 Seam）、`provider/`、`session/`、`db/`。实现中对原设计的补充：

- **新增 `turn.started` 事件**，携带用户的 prompt。这样只靠事件日志就能回放完整对话，前端不必再合并 `turns` 表。
- **`prompt()` 在轮次被接受后立即返回**（HTTP 202）。沙箱启动、握手和模型调用都在后台进行，进度全部通过事件推送；启动失败表现为 `turn.error`（`code: "sandbox_boot_failed"`）。
- `turn.error` 的错误码：`sandbox_boot_failed`、`sandbox_disconnected`（Agent 进程崩溃或 WS 断开）、`agent_error`（Agent 返回 JSON-RPC 错误）、`gateway_restart`、`internal_error`。
- **启动期间取消**：等握手完成后不再发送 `session/prompt`，直接以 `stopReason: "cancelled"` 结束本轮。
- **Agent 崩溃后的恢复**：tunnel 进程还在，下一次 prompt 会建立新的 WS 连接、拉起新的 Agent，再用 `session/resume` 接回原会话。
- **模型选择**：在 Agent 的模型选项中按显示名或原始值匹配会话的 `model`；匹配不到时保留 Agent 的默认模型，并记录日志。
- **凭据注入**：两种 Provider 驱动都注入 `DEEPSEEK_API_KEY`；只有 `baseUrl` 不是 `https://api.deepseek.com` 时才注入 `DEEPSEEK_BASE_URL`。**MVP 限制**：`openai-compatible` 同样走 dsh 的 DeepSeek 路由，因此要求端点兼容 DeepSeek/OpenAI 的 chat 接口，并提供同名模型。
- **Docker Desktop**：容器刚启动时，`inspect` 可能短暂返回空的端口映射，`DockerSandboxProvider` 会重试最多 5 秒。
- **NestJS 依赖注入一律显式 `@Inject(token)`**，不依赖 `emitDecoratorMetadata`，所以 vitest（oxc 转换）和 SWC 构建的行为一致。
- 测试分层（共 27 个）：`SessionRuntime` 集成测试（本机进程沙箱 + 假 Agent）；HTTP 端到端测试（真实 Nest 应用 + SSE）；Docker 测试（真实 Docker + 真实 dsh 握手，Docker 不可用时自动跳过）。
- 已手工验证完整的生产链路：编译后的网关 → Docker → dsh → DeepSeek API，两轮对话分别耗时 5.4 秒（冷启动）和 2.6 秒。

### 8.11 M4 实现记录（2026-12-01）

前端代码位置：`apps/web/src/`。与 §4.1 / §5.5 的差异和补充：

- **不使用 Zustand。** 前端的核心是纯函数 `reduceEvents`（`state/session-state.ts`），把有序事件归约成界面状态。实时 SSE 和历史回放都只经过这一个入口；同一 `seq` 只应用一次，重连时回放和实时推送重叠也不会重复。剩下的全局状态只有 token、会话列表和当前选中的会话，用 React 自带的 state 就够了。
- **SSE 直接用浏览器的 `EventSource`**：首次连接带 `after=0` 回放全部事件，断线后浏览器自动带上 `Last-Event-ID` 续传。回放的大量事件按动画帧批量归约。
- **工具渲染**：图标按 `title` 映射，`kind` 只作后备（dsh 一律返回 `"other"`）；内容优先使用 ACP 标准的 `diff` / `terminal`，没有时再按 `title` + `rawInput` 推导（§8.9）。
- **对话区的条目按到达顺序交错显示**（思考 → 工具 → 回复 → …），相邻的同类文本块会合并。
- Provider 弹窗内置 DeepSeek 模板，默认模型为 `deepseek-v4-flash`（与 dsh 实际提供的模型名一致，网关据此选择模型）。
- **验收**：用无头 Chromium 驱动真实浏览器完成 §7 M4 的验收流程，分别对接假 Agent 和真实 Docker + dsh + DeepSeek：
  - Token 校验；
  - 配置 Provider（Key 脱敏显示）；
  - 新建会话，多次工具调用（write → bash → edit → bash）；
  - edit 的 Diff 和 bash 的终端输出渲染正确；
  - 停止按钮在 dsh 执行 `sleep 60` 时生效，约 90 毫秒后本轮结束；
  - 刷新页面后历史完整回放；
  - 沙箱启动失败时显示错误信息和错误码。

### 8.12 默认安全（2026-12-06）

沙箱内的 Agent 以完全权限运行（§8.9），所以能访问网关 API 的人就等于能在宿主机的容器里执行任意命令。因此网关默认“关闭”：

- **`GATEWAY_TOKEN` 必填**，缺失时进程直接退出。仅本地开发可设 `ALLOW_INSECURE_NO_AUTH=1` 跳过，此时启动会打印警告。
- **默认只监听 `127.0.0.1`**，用 `GATEWAY_HOST` 修改。没有 Token 时，即使设置了 `ALLOW_INSECURE_NO_AUTH=1`，也不允许绑定到非回环地址。
- 部署到公网时应放在带 TLS 的反向代理之后：SSE 用 `?token=` 传递凭据，会出现在访问日志和浏览器历史里。
- 已知且暂未解决的风险：Provider 的 API Key 通过环境变量注入沙箱，沙箱内的 Agent 能读到它。根治办法是由网关做模型代理，沙箱只持有短期令牌（留待后续）。
