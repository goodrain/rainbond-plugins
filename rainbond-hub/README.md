# Rainbond ImageHub

`rainbond-hub` 是一个 Rainbond 独立插件项目，提供当前集群 `RainbondCluster.spec.imageHub` 的镜像仓库管理能力。

## 目录

- `backend/`: Go 插件后端，负责读取 `imageHub` 配置并提供镜像管理 API
- `ui/`: 平台层插件前端，提供镜像列表、导入、导出、删除和改 tag 页面
- `docs/`: 设计文档与后续实现说明

## 第一版范围

- 只管理当前 `rbd-system/rainbondcluster` 中声明的 `spec.imageHub`
- 提供镜像仓库连接状态展示
- 提供镜像列表查询、删除、改 tag
- 预留浏览器上传 tar 导入和浏览器下载 tar 导出接口

## 当前状态

这个目录已经包含前后端插件骨架、设计文档和基础 API/UI 结构，后续可以继续迭代接入 tar 导入导出实现。

## 打包

- 前端产物：`ui/dist/main.js`
- 后端镜像：执行 `./scripts/build-amd-image.sh`
- 默认镜像地址：`registry.cn-hangzhou.aliyuncs.com/zhangqihang/rainbond-plugins:hub`
