/**
 * task-widget 服务端（零依赖，Node >= 18）
 *
 * 提供：
 *   GET  /api/state          获取全部任务数据（展示数据的 get 接口）
 *   GET  /api/events         SSE 长连接：任何数据变更都会推送到所有悬浮窗（更新数据的推送）
 *   POST /api/task/complete  完成按钮调用的更改数据接口：当前任务进度 n -> n+1
 *   POST /api/task/switch    点击切换数据：切换当前显示的任务
 *   POST /api/task/reset     重置某任务进度
 *   POST /api/task/add       新增任务
 *   POST /api/task/update    通用字段更新（title/desc/target/current）
 *   POST /api/task/remove    删除任务
 *   GET  /healthz            健康检查
 *   静态托管 public/ 目录（悬浮窗页面）
 *
 * 数据持久化在同目录 data.json，支持原子写入；
 * 同时监听该文件的磁盘变化——即使绕过接口手改文件，也会向所有客户端推送最新状态。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = path.join(__dirname, 'data.json');

// ---------------------------------------------------------------------------
// 启动参数：--port 8787 或环境变量 TASK_WIDGET_PORT
// ---------------------------------------------------------------------------
function resolvePort() {
  const argIdx = process.argv.indexOf('--port');
  if (argIdx !== -1 && process.argv[argIdx + 1]) return Number(process.argv[argIdx + 1]);
  if (process.env.TASK_WIDGET_PORT) return Number(process.env.TASK_WIDGET_PORT);
  return 8787;
}

// ---------------------------------------------------------------------------
// 默认数据（data.json 不存在时生成）
// ---------------------------------------------------------------------------
const DEFAULT_DATA = {
  activeIndex: 0,
  updatedAt: new Date().toISOString(),
  tasks: [
    {
      id: 'daily-sign',
      icon: '🌅',
      title: '晨间签到',
      desc: '完成今日登录并领取登录奖励',
      current: 0,
      target: 3,
    },
    {
      id: 'daily-explore',
      icon: '🗺️',
      title: '探索地图',
      desc: '在任意地图中击败 10 个野怪',
      current: 0,
      target: 10,
    },
    {
      id: 'weekly-boss',
      icon: '⚔️',
      title: '周常首领战',
      desc: '组队挑战深渊领主并获得战利品',
      current: 0,
      target: 2,
    },
  ],
};

// ---------------------------------------------------------------------------
// 状态读写与持久化
// ---------------------------------------------------------------------------
let state = null;

function normalizeTask(raw, i) {
  const t = raw && typeof raw === 'object' ? raw : {};
  const target = Math.max(1, Math.floor(Number(t.target) || 1));
  const current = Math.min(Math.max(0, Math.floor(Number(t.current) || 0)), target);
  return {
    id: typeof t.id === 'string' && t.id ? t.id : `task-${Date.now()}-${i}`,
    icon: typeof t.icon === 'string' && t.icon ? t.icon : '🎯',
    title: typeof t.title === 'string' && t.title ? t.title : `任务 ${i + 1}`,
    desc: typeof t.desc === 'string' ? t.desc : '',
    current,
    target,
  };
}

function loadData() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
    if (!Array.isArray(parsed.tasks)) throw new Error('tasks 字段缺失');
    const tasks = parsed.tasks.map(normalizeTask);
    let activeIndex = Math.floor(Number(parsed.activeIndex));
    if (!Number.isFinite(activeIndex) || activeIndex < 0 || activeIndex >= tasks.length) activeIndex = 0;
    state = { activeIndex, tasks, updatedAt: parsed.updatedAt || new Date().toISOString() };
    console.log(`[data] 已加载 ${tasks.length} 个任务`);
  } catch {
    state = structuredClone(DEFAULT_DATA);
    saveData();
    console.log('[data] 未找到有效 data.json，已写入默认任务');
  }
}

/** 原子写入：先写临时文件再替换，避免半截 JSON */
function saveData() {
  state.updatedAt = new Date().toISOString();
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, DATA_FILE);
}

// ---------------------------------------------------------------------------
// SSE 客户端管理与广播
// ---------------------------------------------------------------------------
const sseClients = new Set();

function broadcast(reason = 'change') {
  const payload = `event: state-changed\ndata: ${JSON.stringify({ reason, state })}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
  if (sseClients.size > 0) console.log(`[sse] 已向 ${sseClients.size} 个客户端推送 (${reason})`);
}

// 监听 data.json 的磁盘变化（外部编辑也能触发推送），300ms 防抖 + 内容去重
let lastPushedJson = '';
let watchTimer = null;
try {
  fs.watch(path.dirname(DATA_FILE), (event, filename) => {
    if (filename && filename !== path.basename(DATA_FILE)) return;
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      try {
        const disk = fs.readFileSync(DATA_FILE, 'utf-8');
        if (disk === lastPushedJson) return; // 自己刚写的，忽略
        const before = JSON.stringify(state);
        loadData();
        if (JSON.stringify(state) !== before) broadcast('external-file-change');
      } catch { /* 文件正在写入中，等下次事件 */ }
    }, 300);
  });
} catch (e) {
  console.warn('[watch] data.json 监听不可用:', e.message);
}

// ---------------------------------------------------------------------------
// 业务变更操作
// ---------------------------------------------------------------------------
function touchAndBroadcast(reason) {
  saveData();
  lastPushedJson = fs.readFileSync(DATA_FILE, 'utf-8');
  broadcast(reason);
}

/** 完成：current + 1，达到 target 自动标记完成 */
function opComplete({ id } = {}) {
  const task = id ? state.tasks.find((t) => t.id === id) : state.tasks[state.activeIndex];
  if (!task) return { ok: false, status: 404, error: 'task not found' };
  const wasDone = task.current >= task.target;
  task.current = Math.min(task.current + 1, task.target);
  const nowDone = task.current >= task.target;
  const justCompleted = !wasDone && nowDone;
  touchAndBroadcast(justCompleted ? 'completed' : 'progress');
  return { ok: true, task, justCompleted };
}

/** 切换：dir=next/prev 或 index */
function opSwitch(body = {}) {
  const len = state.tasks.length;
  if (len === 0) return { ok: false, status: 400, error: 'no tasks' };
  let idx = state.activeIndex;
  if (typeof body.index === 'number') {
    idx = body.index;
  } else if (body.dir === 'prev') {
    idx = (idx - 1 + len) % len;
  } else if (body.id) {
    idx = state.tasks.findIndex((t) => t.id === body.id);
    if (idx === -1) return { ok: false, status: 404, error: 'task not found' };
  } else {
    idx = (idx + 1) % len; // 默认 next
  }
  if (!Number.isInteger(idx) || idx < 0 || idx >= len) return { ok: false, status: 400, error: 'bad index' };
  state.activeIndex = idx;
  touchAndBroadcast('switch');
  return { ok: true, activeIndex: idx, task: state.tasks[idx] };
}

/** 重置进度 */
function opReset({ id } = {}) {
  const task = id ? state.tasks.find((t) => t.id === id) : state.tasks[state.activeIndex];
  if (!task) return { ok: false, status: 404, error: 'task not found' };
  task.current = 0;
  touchAndBroadcast('reset');
  return { ok: true, task };
}

/** 新增任务 */
function opAdd(body = {}) {
  const task = normalizeTask({ ...body, id: body.id || `task-${Date.now()}` }, state.tasks.length);
  state.tasks.push(task);
  state.activeIndex = state.tasks.length - 1;
  touchAndBroadcast('add');
  return { ok: true, task };
}

/** 通用字段更新 */
function opUpdate({ id, ...patch } = {}) {
  const task = id ? state.tasks.find((t) => t.id === id) : state.tasks[state.activeIndex];
  if (!task) return { ok: false, status: 404, error: 'task not found' };
  if (typeof patch.title === 'string' && patch.title.trim()) task.title = patch.title.trim();
  if (typeof patch.desc === 'string') task.desc = patch.desc;
  if (typeof patch.icon === 'string' && patch.icon) task.icon = patch.icon;
  if (patch.target !== undefined) {
    const v = Math.max(1, Math.floor(Number(patch.target)));
    if (!Number.isFinite(v)) return { ok: false, status: 400, error: 'bad target' };
    task.target = v;
    if (task.current > v) task.current = v;
  }
  if (patch.current !== undefined) {
    const v = Math.floor(Number(patch.current));
    if (!Number.isFinite(v) || v < 0) return { ok: false, status: 400, error: 'bad current' };
    task.current = Math.min(v, task.target);
  }
  touchAndBroadcast('update');
  return { ok: true, task };
}

/** 删除任务 */
function opRemove({ id } = {}) {
  const i = state.tasks.findIndex((t) => t.id === id);
  if (i === -1) return { ok: false, status: 404, error: 'task not found' };
  state.tasks.splice(i, 1);
  if (state.tasks.length === 0) {
    state.tasks.push(normalizeTask({}, 0));
    state.activeIndex = 0;
  } else if (state.activeIndex >= state.tasks.length) {
    state.activeIndex = state.tasks.length - 1;
  }
  touchAndBroadcast('remove');
  return { ok: true };
}

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', (c) => {
      buf += c;
      if (buf.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!buf) return resolve({});
      try { resolve(JSON.parse(buf)); } catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

async function handleApi(req, res, pathname) {
  // CORS 预检
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  // ---- GET ----
  if (req.method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, { ok: true, activeIndex: state.activeIndex, tasks: state.tasks, updatedAt: state.updatedAt });
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ state })}\n\n`);
    sseClients.add(res);
    console.log(`[sse] 客户端接入 (共 ${sseClients.size})`);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* ignore */ }
    }, 25_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
      console.log(`[sse] 客户端断开 (剩 ${sseClients.size})`);
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, clients: sseClients.size, uptime: process.uptime() });
  }

  // ---- POST ----
  if (req.method === 'POST') {
    let body = {};
    try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
    let result;
    switch (pathname) {
      case '/api/task/complete': result = opComplete(body); break;
      case '/api/task/switch': result = opSwitch(body); break;
      case '/api/task/reset': result = opReset(body); break;
      case '/api/task/add': result = opAdd(body); break;
      case '/api/task/update': result = opUpdate(body); break;
      case '/api/task/remove': result = opRemove(body); break;
      default: result = { ok: false, status: 404, error: 'unknown api' };
    }
    return sendJson(res, result.ok ? 200 : (result.status || 500), result);
  }

  return sendJson(res, 405, { ok: false, error: 'method not allowed' });
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------------------------------------------------------------------------
// 服务器启动（端口占用时自动向后尝试 5 次）
// ---------------------------------------------------------------------------
loadData();
lastPushedJson = fs.readFileSync(DATA_FILE, 'utf-8');

let basePort = resolvePort();
const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  try {
    if (pathname.startsWith('/api/') || pathname === '/healthz') return await handleApi(req, res, pathname);
    return serveStatic(req, res, pathname);
  } catch (e) {
    console.error('[http] 处理出错:', e);
    try { sendJson(res, 500, { ok: false, error: e.message }); } catch { /* ignore */ }
  }
});

function listen(port, triesLeft = 5) {
  server.once('error', (e) => {
    if (e.code === 'EADDRINUSE' && triesLeft > 0) {
      console.warn(`[http] 端口 ${port} 被占用，尝试 ${port + 1} ...`);
      listen(port + 1, triesLeft - 1);
    } else {
      console.error('[http] 启动失败:', e.message);
      process.exit(1);
    }
  });
  server.listen(port, () => {
    console.log('');
    console.log('  ┌─────────────────────────────────────────────┐');
    console.log('  │        🎮 任务引导悬浮窗服务已启动           │');
    console.log('  ├─────────────────────────────────────────────┤');
    console.log(`  │  悬浮窗页面 : http://localhost:${port}`.padEnd(48) + '│');
    console.log(`  │  获取数据   : GET  /api/state`.padEnd(48) + '│');
    console.log(`  │  变更推送   : GET  /api/events (SSE)`.padEnd(48) + '│');
    console.log(`  │  完成任务   : POST /api/task/complete`.padEnd(48) + '│');
    console.log(`  │  切换任务   : POST /api/task/switch`.padEnd(48) + '│');
    console.log('  └─────────────────────────────────────────────┘');
  });
}

listen(basePort);
