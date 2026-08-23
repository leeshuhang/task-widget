# 🎮 Task Widget — DeepSeek Harness 桌面任务引导悬浮窗

一个常驻桌面右上角的**玻璃态任务引导悬浮窗**：无边框透明、置顶、超宽文字自动滚动，
展示 `n/m` 进度、当前任务/用例的步骤与预期，带「✔ 通过」按钮与 **酷狗歌词式锁定/穿透**。
数据源**完全可插拔**——通过标准 HTTP/SSE 契约对接任意后端，原生支持 DSH 工作区的测试用例文档。

> **DSH 生态定位**：dsh-plugin。
> 悬浮窗是带原生窗口/托盘/置顶能力的**独立 Electron 应用**（DSH 进程内 Cordis 插件无法提供这些能力），
> 通过本仓库的 **DSH 官方形态插件**（`dsh-plugin-source`，起本地数据源）与 DSH 工作区数据打通。

## ✨ 特性

- 真玻璃 HUD：透明 + 置顶 + 桌面右上角悬挂，卡片以外区域鼠标穿透
- 逐条任务引导：标题/步骤/预期完整展示，超宽自动横向滚动（跑马灯），不截断信息
- 酷狗歌词式**锁定/解锁**：锁定后整窗鼠标穿透，下层按钮随便点；托盘图标一键切换
- 数据源可插拔：`builtin`（内置参考后端）/ `external`（任意实现契约的服务 / DSH 插件）
- 实时推送：SSE 长期订阅 + 轮询兜底，多窗口同步

## 🧩 仓库组成

```
task-widget/
├── widget.cjs            # 悬浮窗壳：Electron 无边框透明窗口（读 config.json）
├── preload.cjs           # 安全桥：配置注入 / 点击穿透 / 锁定状态
├── public/index.html     # 玻璃态 HUD 前端（配置驱动，无构建）
├── config.json           # 插件总配置（窗口/主题/数据源/行为）
├── server.mjs            # builtin 参考后端（零依赖，数据存 data.json）
├── test-case-backend.mjs # 独立用例数据源示例（直接解析 md，9001 端口）
├── dsh-plugin-source/    # ✅ DSH 官方形态插件（纯 cordis）：DSH 进程内起数据源
├── API.md                # 接口契约完整文档（数据模型/错误约定/接入示例）
└── start.ps1 / start.bat # 一键启动
```

## 🚀 快速开始

### 方式 A：数据源用 DSH 插件（推荐，数据长在 DSH 里）

```sh
# 1. 安装 DSH 侧插件（见 dsh-plugin-source/README.md，profile insert 行实时生效）
dsh plugin --profile web add dsh-task-widget-source@0.1.0
# 2. 悬浮窗配置指向它
#    config.json -> "dataSource": { "mode": "external", "baseUrl": "http://127.0.0.1:9010" }
# 3. 启动悬浮窗
npm run widget        # 即 electron widget.cjs（首次需 npm install，见下）
```

### 方式 B：独立 Node 数据源（无需 DSH）

```bash
node test-case-backend.mjs            # 终端 1：从工作区 test_case1.md 解析用例
npm run widget                         # 终端 2：悬浮窗（config 指向 9001）
```

### 首次准备（任一机器一次）

```powershell
cd task-widget
npm install --cache ..\.npm-cache
$env:electron_config_cache = "..\.npm-cache\electron"
node node_modules\electron\install.js   # 下载 Electron 运行时
start.bat                               # 一键启动
```

## 💻 多设备安装（每设备独立数据）

1. 每台设备按上文「快速开始」安装**壳**与**数据源**（DSH 插件或独立后端）；
2. 每设备各自的 `test_case1.md` / `test-progress.json` 即该设备独立进度（默认如此，数据不相通）；
3. 若需多设备共享同一份进度，改为**中央部署**：只在一台机器跑数据源，
   其他设备 `config.json` 的 `baseUrl` 指向 `http://<中央机IP>:9001`（数据源默认监听所有网卡）。

## 🔌 接口契约（摘要）

| 方法 | 默认路径 | 说明 |
| --- | --- | --- |
| GET | `/api/state` | 完整状态（分类 → 任务卡片，含当前用例） |
| GET | `/api/events` | SSE：`hello` / `state-changed`，25s 心跳 |
| POST | `/api/task/complete` | 当前用例通过，自动推进/切换 |
| POST | `/api/task/switch` | 切换分类 |
| GET | `/healthz` | 健康检查 |

完整数据模型、错误约定、CORS 要求与 Node/Flask 最小实现见 [API.md](./API.md)。
所有路径可在 `config.json → dataSource.paths` 重映射。

## 🖱️ 交互

| 操作 | 效果 |
| --- | --- |
| 托盘图标单击 / 菜单 | **锁定**（整窗鼠标穿透，不挡下层按钮）/ **解锁** / 退出 |
| 右键卡片 | 「✕ 关闭悬浮窗」（仅关 UI，服务保留） |
| 轻点标题 | 切换下一个分类 |
| 点 ✔ | 当前用例通过，自动跳下一条 |
| 按住卡片空白拖动 | 移动位置 |
| 卡片外区域 | 鼠标穿透直达桌面/后方应用 |

## ⚙️ 配置（config.json）

`window`（尺寸/位置/置顶/穿透/锁定）、`theme`（卡片宽/强调色）、`dataSource`（mode/baseUrl/路径映射）、
`behavior`（轮询间隔/动画）。字段级说明见 [API.md §5](./API.md#5-configjson-配置项全表)。

## 📄 License

MIT © task-widget contributors（见 [LICENSE](./LICENSE)）

## 🚢 发布

更新与发布流程（打 tag 自动出 Release / 手动打包 / npm 发布）见 **[PUBLISHING.md](./PUBLISHING.md)**；版本记录见 [CHANGELOG.md](./CHANGELOG.md)。