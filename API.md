# 任务引导悬浮窗 · 接口文档（API v1）

> 本文档定义悬浮窗插件与数据源之间的完整通信契约。
> 任何语言/框架的后端只要实现本文约定的接口，即可驱动悬浮窗显示，无需改动插件代码。

---

## 1. 架构与接入模式

```
┌──────────────────────────┐         ┌─────────────────────────────┐
│  Electron 悬浮窗（插件）   │  HTTP   │        数据源（可替换）        │
│  widget.cjs + index.html │ ──────► │                             │
│  · 无边框透明置顶窗口       │  GET    │  mode=builtin → server.mjs  │
│  · 渲染 n/m、文字、按钮     │  SSE    │                （参考实现）    │
│  · 完成按钮 / 点击切换      │  POST   │  mode=external → 你的系统     │
└──────────────────────────┘         └─────────────────────────────┘
              ▲                                    │
              └───────── config.json 决定一切 ───────┘
```

| 模式 | 说明 | 适用场景 |
| --- | --- | --- |
| `builtin` | 使用插件自带的 `server.mjs` 参考后端，任务数据存于 `data.json` | 快速上手、单机使用 |
| `external` | 对接任意已实现本契约的 HTTP 服务 | 接入游戏/业务系统自有后端 |

切换方式：编辑 `config.json` 的 `dataSource.mode` 与 `dataSource.baseUrl`。

---

## 2. 数据模型

### 2.1 State（完整状态对象）

悬浮窗通过 `state` 接口获取、并通过 SSE 推送更新的顶层对象。

| 字段 | 类型 | 必需 | 说明 |
| --- | --- | --- | --- |
| `ok` | boolean | 是 | 固定为 `true`，表示响应有效 |
| `activeIndex` | number | 是 | 当前显示任务的数组下标，`0 ≤ activeIndex < tasks.length` |
| `tasks` | Task[] | 是 | 任务列表，可为任意数量；建议 1~10 个 |
| `updatedAt` | string | 否 | ISO-8601 时间戳，仅用于调试 |

### 2.2 Task（单个任务条目）

| 字段 | 类型 | 必需 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 是 | 任务唯一标识，完成操作回传该值 |
| `icon` | string | 否 | 标题左侧 emoji 图标，缺省渲染 `🎯` |
| `title` | string | 是 | 任务标题，超长自动省略号截断 |
| `desc` | string | 否 | 任务描述文字，支持换行前的普通文本 |
| `current` | number | 是 | 当前进度 n，整数且 `0 ≤ current ≤ target` |
| `target` | number | 是 | 目标进度 m，正整数 |
| `kicker` | string | 否 | 自定义角标文字（默认 `QUEST`），如 `DAILY QUEST` |

**派生规则**（悬浮窗自动判断，无需服务端下发）：当 `current >= target` 时显示"已完成 ✔"金色徽章，完成按钮变为禁用态。

---

## 3. 接口契约

以下 `{base}` 为 `config.json` 中 `dataSource.baseUrl`，四个路径均可在 `dataSource.paths` 里重映射。

### 3.1 获取数据 — `GET {base}{paths.state}`（必需）

获取完整状态，悬浮窗启动时调用一次，之后作为 SSE 断线恢复与低频对齐的兜底。

**请求示例**

```bash
curl http://localhost:8787/api/state
```

**成功响应 `200 OK`**

```json
{
  "ok": true,
  "activeIndex": 0,
  "updatedAt": "2025-01-01T00:00:00.000Z",
  "tasks": [
    {
      "id": "daily-sign",
      "icon": "🌅",
      "title": "晨间签到",
      "desc": "完成今日登录并领取登录奖励",
      "current": 1,
      "target": 3
    }
  ]
}
```

### 3.2 更新数据的推送 — `GET {base}{paths.events}`（必需，SSE）

Server-Sent Events 长连接。数据源在**任何数据变更后**向所有订阅者广播最新完整状态。

**协议要求**

| 项目 | 要求 |
| --- | --- |
| Content-Type | `text/event-stream; charset=utf-8` |
| 缓存 | `Cache-Control: no-store`（禁止代理缓冲，建议附 `X-Accel-Buffering: no`） |
| 心跳 | 每 ≤30s 发送一行注释 `: ping\n\n`，防止中间层断开空闲连接 |
| 连接关闭 | 客户端断开后服务端应清理该连接并停止推送 |

**事件定义**

| 事件名 | 触发时机 | data 格式 |
| --- | --- | --- |
| `hello` | 连接建立后立即发送一次 | `{"state": <State>}` |
| `state-changed` | 任何数据变更后（含外部直接改文件/数据库） | `{"reason": "<string>", "state": <State>}` |

`reason` 为变更原因的可读标识（如 `progress` / `completed` / `switch` / `update`），悬浮窗仅作展示参考，不参与逻辑。

**data 示例**

```
event: state-changed
data: {"reason":"progress","state":{"ok":true,"activeIndex":0,"tasks":[{"id":"daily-sign","icon":"🌅","title":"晨间签到","desc":"...","current":2,"target":3}]}}

```

> 悬浮窗收到任一事件即以 `msg.state` 整体覆盖本地状态，因此**每次推送都必须携带完整 State**。

### 3.3 更改数据（完成按钮）— `POST {base}{paths.complete}`（必需）

用户点击悬浮窗"✔ 完成"按钮时调用。语义：**将指定任务（缺省为当前显示任务）的 current + 1，并封顶于 target**。

**请求体**

```json
{ "id": "daily-sign" }
```

| 字段 | 类型 | 必需 | 说明 |
| --- | --- | --- | --- |
| `id` | string | 否 | 任务 id；省略时作用于当前显示任务（activeIndex 指向的任务） |

**成功响应 `200 OK`**

```json
{
  "ok": true,
  "task": { "id": "daily-sign", "icon": "🌅", "title": "晨间签到", "desc": "...", "current": 2, "target": 3 },
  "justCompleted": false
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `task` | Task | 操作后的最新任务对象 |
| `justCompleted` | boolean | 本次操作是否恰好达成 target（可用于成就触发等扩展场景） |

**错误响应**：`404` 任务不存在；`400` 请求体非法。错误体统一为 `{"ok": false, "error": "<message>"}`。

**副作用要求**：处理完成后必须触发一次 §3.2 的 `state-changed` 广播。

### 3.4 切换当前任务 — `POST {base}{paths.switch}`（推荐）

用户轻点悬浮窗标题区域时调用，用于循环切换显示的任务。

**请求体（三选一）**

```json
{ "dir": "next" }
{ "dir": "prev" }
{ "id": "weekly-boss" }
{ "index": 2 }
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `dir` | string | `"next"`（默认）/ `"prev"`，环形移动 activeIndex |
| `id` | string | 直接激活指定任务 |
| `index` | number | 直接激活指定下标 |

**成功响应 `200 OK`**

```json
{ "ok": true, "activeIndex": 1, "task": { "…": "被激活的任务对象" } }
```

> ⚠️ 若不实现此接口，点击标题切换将不可用（其余功能不受影响）。悬浮窗对失败请求静默降级。

### 3.5 可选增强接口（参考实现提供，第三方按需实现）

| 方法 | 路径（默认） | 说明 | 请求体 |
| --- | --- | --- | --- |
| POST | `/api/task/reset` | 将任务进度重置为 0 | `{"id": "..."}` 省略则作用于当前任务 |
| POST | `/api/task/update` | 更新字段 title/desc/icon/target/current/kicker | `{"id":"...","title":"新标题","target":20}` |
| POST | `/api/task/add` | 新增任务并激活 | `{"icon":"🛡️","title":"装备强化","desc":"...","target":5}` |
| POST | `/api/task/remove` | 删除任务 | `{"id":"..."}` |
| GET | `/healthz` | 健康检查 | — 返回 `{"ok":true,...}` |

### 3.6 通用约定

- **CORS**：页面以 `file://` 或独立源加载，所有响应**必须**携带
  `Access-Control-Allow-Origin: *`（SSE 同样需要）。缺少该头将导致悬浮窗无法读取数据。
- **编码**：请求与响应均为 UTF-8 JSON（SSE 除外）。
- **错误格式**：非 2xx 响应体统一为 `{"ok": false, "error": "<人类可读信息>"}`。
- **幂等性**：`complete` 不幂等（每次调用进度 +1）；其余接口幂等。

---

## 4. 接入指南

### 4.1 模式 A：使用内置参考后端

1. 保持 `config.json` 中 `dataSource.mode = "builtin"`。
2. 编辑 `data.json` 配置你的任务（保存即生效，300ms 内推送到全部悬浮窗）；
   或直接调用 §3.5 的 add/update/remove 接口动态维护。
3. 双击 `start.bat` 启动。

### 4.2 模式 B：对接自有系统

1. 在你的服务中实现 §3.1 ~ §3.4（前三个必需，switch 推荐）。
2. 修改 `config.json`：

```json
{
  "dataSource": {
    "mode": "external",
    "baseUrl": "https://your-game-server.example.com",
    "paths": {
      "state": "/game/quest/state",
      "events": "/game/quest/events",
      "complete": "/game/quest/complete",
      "switch": "/game/quest/next"
    }
  }
}
```

3. 重启悬浮窗（或仅重启 widget 进程）。启动脚本会跳过内置服务的启动。

### 4.3 最小实现示例

**Node.js（零依赖，约 40 行）**

```js
// my-backend.mjs —— node my-backend.mjs 后将 config.json 的 baseUrl 指向 http://localhost:9000
import http from 'node:http';
const state = {
  ok: true, activeIndex: 0,
  tasks: [{ id: 'q1', icon: '🗡️', title: '击杀恶龙', desc: '组队讨伐', current: 0, target: 5 }],
};
const clients = new Set();
const push = () => { for (const r of clients) r.write(`event: state-changed\ndata: ${JSON.stringify({ reason: 'change', state })}\n\n`); };
const cors = (r) => ({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' });

http.createServer(async (req, res) => {
  const p = new URL(req.url, 'x').pathname;
  if (req.method === 'GET' && p === '/api/state') { res.writeHead(200, cors()); return res.end(JSON.stringify(state)); }
  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, { ...cors(), 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write(`event: hello\ndata: ${JSON.stringify({ state })}\n\n`);
    clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  if (req.method === 'POST' && p === '/api/task/complete') {
    const t = state.tasks[state.activeIndex];
    t.current = Math.min(t.current + 1, t.target); push();
    res.writeHead(200, cors()); return res.end(JSON.stringify({ ok: true, task: t, justCompleted: t.current >= t.target }));
  }
  if (req.method === 'POST' && p === '/api/task/switch') {
    state.activeIndex = (state.activeIndex + 1) % state.tasks.length; push();
    res.writeHead(200, cors()); return res.end(JSON.stringify({ ok: true, activeIndex: state.activeIndex }));
  }
  res.writeHead(404, cors()); res.end('{"ok":false,"error":"not found"}');
}).listen(9000);
```

**Python Flask**

```python
# my_backend.py —— pip install flask-cors 后运行 flask run，baseUrl 指向对应地址
from flask import Flask, request, jsonify, Response
from flask_cors import CORS
import json, copy

app = Flask(__name__)
CORS(app)  # 必须：允许跨域
state = {"ok": True, "activeIndex": 0,
         "tasks": [{"id": "q1", "icon": "🗡️", "title": "击杀恶龙", "desc": "组队讨伐", "current": 0, "target": 5}]}
clients = set()

def broadcast():
    payload = f"event: state-changed\ndata: {json.dumps({'reason': 'change', 'state': state}, ensure_ascii=False)}\n\n"
    dead = set()
    for q in clients:
        try: q.put(payload)
        except Exception: dead.add(q)
    clients.difference_update(dead)

@app.get("/api/state")
def get_state(): return jsonify(state)

@app.get("/api/events")
def events():
    def gen(q):
        yield f"event: hello\ndata: {json.dumps({'state': state}, ensure_ascii=False)}\n\n"
        while True:
            item = q.get()
            yield item
    import queue; q = queue.Queue(); clients.add(q)
    return Response(gen(q), mimetype="text/event-stream",
                    headers={"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"})

@app.post("/api/task/complete")
def complete():
    t = state["tasks"][state["activeIndex"]]
    t["current"] = min(t["current"] + 1, t["target"]); broadcast()
    return jsonify({"ok": True, "task": t, "justCompleted": t["current"] >= t["target"]})

@app.post("/api/task/switch")
def switch():
    state["activeIndex"] = (state["activeIndex"] + 1) % len(state["tasks"]); broadcast()
    return jsonify({"ok": True, "activeIndex": state["activeIndex"], "task": state["tasks"][state["activeIndex"]]})
```

---

## 5. config.json 配置项全表

### window — 窗口行为

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `width` / `height` | number | 380 / 300 | 悬浮窗整体尺寸（px），卡片四周留透明边距 |
| `position` | string | `top-right` | `top-right` \| `top-left` \| `bottom-right` \| `bottom-left` \| `custom` |
| `customX` / `customY` | number\|null | null | `position=custom` 时的屏幕绝对坐标 |
| `marginX` / `marginY` | number | 16 / 16 | 距屏幕工作区边缘的边距 |
| `alwaysOnTop` | string | `screen-saver` | `off` \| `normal` \| `screen-saver`（最高级别置顶） |
| `skipTaskbar` | boolean | true | 是否不在任务栏显示 |
| `clickThroughOutside` | boolean | true | 卡片外透明区域是否鼠标穿透（直通桌面） |
| `resizable` | boolean | false | 是否允许调整窗口大小 |

### theme — 外观

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `cardWidth` | number | 360 | 玻璃卡片宽度（px） |
| `accent` | color | `#6ee7ff` | 主强调色（数字渐变起点、徽章、连接灯） |
| `accent2` | color | `#a78bfa` | 次强调色（数字渐变终点、按钮渐变） |
| `gold` | color | `#ffd166` | 已完成态强调色 |

### dataSource — 数据源

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `mode` | string | `builtin` | `builtin` 使用 server.mjs；`external` 连接外部服务 |
| `baseUrl` | string | `http://localhost:8787` | 数据源根地址 |
| `paths.state` | string | `/api/state` | 获取数据接口路径 |
| `paths.events` | string | `/api/events` | SSE 推送接口路径 |
| `paths.complete` | string | `/api/task/complete` | 完成按钮调用的接口路径 |
| `paths.switch` | string | `/api/task/switch` | 点击切换调用的接口路径 |

### behavior — 行为微调

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `pollFallbackMs` | number | 30000 | SSE 正常时的低频对齐轮询间隔（ms） |
| `pollRecoverMs` | number | 5000 | SSE 断线时的高频恢复轮询间隔（ms） |
| `swapAnimMs` | number | 180 | 切换任务淡出动画时长（ms） |

---

## 6. 版本

- **v1.0**（当前）：State/Task 模型、state/events/complete/switch 四接口契约、CORS 约定、config.json 全表。
