# plugin-free-enterprise

设计来源：

- [设计文档](/Users/zhangqihang/MyWork/workrc/rainbond-plugin-template/docs/plans/2026-04-07-plugin-free-enterprise-design.md)

执行目标：

1. 抽象统一的访问控制接口，让服务层不再写死企业授权实现
2. 新增 `free` edition，使插件可在无授权场景下直接运行
3. 保持 `enterprise` edition 的现有授权行为
4. 打通 Docker、GitHub Actions、部署清单和 README 的 edition 区分

实施顺序：

1. 先写失败测试，覆盖 `FreeGate`、服务层 gate 适配、edition 规范化
2. 再实现 `pkg/accessgate`、`pkg/server` 抽象和 `cmd/plugin/main.go` edition 分支
3. 最后补齐 Dockerfile、workflow、deploy 样例和文档
4. 收尾运行 `go test ./...`、`go vet ./...`、`go build ./...`

关键边界：

- 免费版不应初始化公钥解析和 K8s Client
- 企业版仍通过 `pkg/license.Checker` 提供授权状态
- `/static/main.js` 与 `/healthz` 只依赖通用 gate 接口
- 免费版部署清单不得要求读取 `rbd-license-info`
