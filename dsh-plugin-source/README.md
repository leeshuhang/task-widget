# dsh-task-widget-source

DeepSeek Harness **官方形态纯 cordis 插件**（0811 起 repository-plugins 机制已移除，外部插件统一为 npm 包经 web profile 安装）。

在 DSH 的 Node 进程内启动一个**本地数据源**（默认 `http://127.0.0.1:9010`），为桌面悬浮窗提供标准契约：
从工作区实时解析测试用例文档（如 `test_case1.md`），按测试分类/逐条用例组织数据，支持完成推进与实时推送。

## 安装（每设备独立，数据互不相通）

```sh
# 1. 把本包加入 web profile（包路径 / npm 包名 / git 源三选一）
dsh plugin --profile web add dsh-task-widget-source@0.1.0
# 或本地目录：cd 到本目录后
dsh plugin --profile web add .
# 或 git 源（仓库合入后）
dsh plugin --profile web add "github:<your-org>/task-widget#path:/dsh-plugin-source"
```

```yaml
# 2. 在 profile 的 cordis.patch.yml 追加 insert 行（HMR 实时生效，无需重启）
- insert:
    - id: dsh-task-widget-source
      name: 'dsh-task-widget-source'
```

## 配置（环境变量）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `TASK_WIDGET_PORT` | `9010` | 数据源 HTTP/SSE 端口（悬浮窗壳配置的 baseUrl 需一致） |
| `TASK_WIDGET_MD` | 工作区 `test_case1.md` | 用例文档路径（缺省时自动尝试，找不到用内置示例） |
| `TASK_WIDGET_PROGRESS` | 工作区 `.task-widget-progress.json` | 已通过进度持久化文件 |

## 接口

- `GET /api/state` — 完整状态（9 个分类 → 悬浮窗任务卡片，当前用例标题/步骤/预期/优先级）
- `GET /api/events` — SSE（`hello` / `state-changed`，25s 心跳）
- `POST /api/task/complete` — 当前用例标记通过，自动推进下一条；分类完成自动切换
- `POST /api/task/switch` — 切换分类
- `GET /healthz` — 健康检查

完整契约版本历史见仓库根 `API.md`。启动后把悬浮窗壳的 `config.json` 指向
`{"dataSource": { "mode": "external", "baseUrl": "http://127.0.0.1:9010" }}` 即可使用。