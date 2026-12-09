# 用 vite-plus 管理 Monorepo，NestJS 用 SWC 编译

整个仓库用 `vite-plus`（`vp` CLI）统一负责依赖、构建、打包、类型检查、Lint/Format 和任务编排。

Vite+ 模板默认使用 TypeScript 7（原生编译器），而 TS 7.0 不再提供编译器 API，`@nestjs/cli` 用不了。所以 Gateway 用 `@swc/cli` 编译（开启 `legacyDecorator` 和 `decoratorMetadata`），TS 7 只做类型检查。**不要换回 `@nestjs/cli`**，至少要等到 TS 7.1 恢复编译器 API 之后。

## Consequences

NestJS 的依赖注入一律显式写 `@Inject(token)`，不依赖 `emitDecoratorMetadata`。这样 vitest（oxc 转换）和 SWC 构建的行为才能一致。
