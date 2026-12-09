# Gateway 默认安全：必须配置 Token，只监听回环地址

因为 ADR-0010，Gateway 的 API 等同于在宿主机上执行任意命令的能力。所以默认关闭：

- 没有配置 `GATEWAY_TOKEN` 时进程直接退出。只有本地开发时才能设置 `ALLOW_INSECURE_NO_AUTH=1` 跳过，启动时会打印警告。
- 默认只监听 `127.0.0.1`。没有 Token 时，即使设置了跳过鉴权，也不允许绑定到非回环地址。
- MVP 只支持单个用户，一个 Token 就是全部权限，不做多租户和 RBAC。
