# Changelog

本仓库所有值得记录的变更（格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/)）。

## [1.0.1] - 2026-08-23

### 修复

- 悬浮窗文字滚动由「往返」改为**无缝走马灯**：文本双份首尾衔接、单向无限循环，消除滚到结尾被切回开头的瞬间，末尾文字始终清晰可读（标题与步骤/预期描述同步生效）

## [1.0.0] - 2026-08-22

### 新增（首个正式版本）

- **玻璃态桌面 HUD 悬浮窗**：Electron 无边框透明窗口，右上角悬挂、置顶、卡片外鼠标穿透
- **酷狗歌词式锁定/解锁**：锁定后整窗穿透不挡下层按钮，托盘图标一键切换，锁定态卡片变淡提示
- **横向跑马灯**：标题与步骤/预期文字超宽时自动往返滚动，信息不截断
- **数据源可插拔**：`builtin`（参考后端）/ `external`（任意实现 API.md 契约的服务 / DSH 插件）
- **DSH 官方形态插件**（`dsh-plugin-source`）：纯 cordis npm 包，DSH 进程内起 HTTP+SSE 数据源，实时解析工作区测试用例文档，profile insert 行 HMR 实时生效
- **测试用例逐条引导**：分类 → 用例映射，✔ 通过自动推进下一条、分类完成自动切换，P0/P1/P2 优先级徽章
- **接口契约文档**（`API.md`）：State/Task 数据模型、四接口、SSE 协议、CORS 约定、Node/Flask 最小接入示例
- **打包发布**：electron-builder 产出 Windows 绿色版 exe，`config.json` 外部化到 `resources/`（可配置）
- **GitHub Actions 自动发布**：打 `v*` tag 即云端打包并生成 Release

### 修复

- 打包版 `userData` 指向 asar 只读归档的隐患（改为系统 appData）
- `data.json` 运行时数据移出 git 跟踪，避免仓库携带易变进度

### 安全

- 全量扫描确认分发文件无用户名/绝对路径/局域网 IP/邮箱/密钥泄漏