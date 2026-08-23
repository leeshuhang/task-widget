/**
 * dsh-task-widget-source —— DeepSeek Harness 官方形态插件（纯 cordis）
 *
 * 作用：在 DSH 的 Node 进程内启动一个本地 HTTP + SSE 数据源（默认端口 9010），
 * 为桌面悬浮窗提供标准契约（见仓库根 README「接口契约」与 API.md）：
 *
 *   GET  /api/state           完整状态（9 个测试分类 → 悬浮窗的任务卡片）
 *   GET  /api/events          SSE 推送（hello / state-changed，25s 心跳）
 *   POST /api/task/complete   当前用例标记通过，自动推进到下一条
 *   POST /api/task/switch     切换当前分类
 *   GET  /healthz             健康检查
 *
 * 数据来源（优先级）：
 *   1. 环境变量 TASK_WIDGET_MD 指定的用例文档；
 *   2. 进程工作目录下的 test_case1.md（DSH 会话工作区）；
 *   3. 内置兜底示例。
 * 已通过进度持久化在 TASK_WIDGET_PROGRESS（默认工作区 .task-widget-progress.json）。
 *
 * 安装（其他设备，每设备独立数据）：
 *   dsh plugin --profile web add <本包路径或 git 源>
 *   并在 profile 的 cordis.patch.yml 写 insert 行（详见本目录 README.md）。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const name = 'dsh-task-widget-source';

const PORT = Number(process.env.TASK_WIDGET_PORT || 9010);
const MD_FILE = process.env.TASK_WIDGET_MD
  || path.resolve(process.cwd(), 'test_case1.md');
const PROGRESS_FILE = process.env.TASK_WIDGET_PROGRESS
  || path.resolve(process.cwd(), '.task-widget-progress.json');

const CATEGORY_META = {
  '3.1': { icon: '🔑', name: '正常登录' },
  '3.2': { icon: '⚠️', name: '异常登录' },
  '3.3': { icon: '🔐', name: '验证码与二次验证' },
  '4':   { icon: '🔄', name: '会话与状态' },
  '5':   { icon: '🖥️', name: '界面与交互' },
  '6':   { icon: '🌐', name: '兼容性' },
  '7':   { icon: '⚡', name: '性能与稳定性' },
  '8':   { icon: '🛡️', name: '安全性' },
  '9':   { icon: '🧩', name: '辅助入口' },
};

// ---------------- 标记语言解析（与仓库 test-case-backend.mjs 同源逻辑） ----------------
const cleanCell = (s) => s
  .replace(/<br\s*\/?>/gi, '；')
  .replace(/<[^>]+>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

function parseMarkdown(md) {
  const groups = [];
  let current = null;
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    const h = line.match(/^#{2,4}\s+(\d+(?:\.\d+)*)\.?\s+(.+)$/);
    if (h) { current = { num: h[1], name: h[2].trim(), cases: [] }; groups.push(current); continue; }
    if (!line.startsWith('|') || !current) continue;
    const cells = line.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((s) => s.trim());
    if (!/^TC-[A-Z]+-\d+$/.test(cells[0] || '')) continue;
    let prIdx = -1;
    for (let i = cells.length - 1; i >= 1; i--) {
      if (/^P[012]$/.test(cells[i])) { prIdx = i; break; }
    }
    if (prIdx === -1) continue;
    current.cases.push({
      id: cells[0],
      name: cleanCell(cells[1]),
      steps: prIdx >= 2 ? cleanCell(cells[prIdx - 2]) : '',
      expect: prIdx >= 1 ? cleanCell(cells[prIdx - 1]) : '',
      pr: cells[prIdx],
    });
  }
  return groups.filter((g) => g.cases.length > 0);
}

const FALLBACK = `# 示例用例
## 1. 基础功能
| 用例编号 | 用例名称 | 操作步骤 | 预期结果 | 优先级 |
| --- | --- | --- | --- | --- |
| TC-DEMO-001 | 示例用例一 | 1. 打开页面；2. 点击按钮 | 功能正常 | P1 |
`;

// ---------------- 运行时状态 ----------------
let categories = [];
let order = [];
let runtime = {};   // catId -> { passed, ptr }
let activeIndex = 0;
const clients = new Set();

function loadRuntime() {
  try { return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8')); } catch { return {}; }
}
function saveRuntime() {
  try {
    const tmp = PROGRESS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(runtime, null, 2), 'utf-8');
    fs.renameSync(tmp, PROGRESS_FILE);
  } catch (e) { console.warn('[dsh-task-widget-source] 进度持久化失败:', e.message); }
}

function rebuild() {
  let md = FALLBACK;
  try {
    if (fs.existsSync(MD_FILE)) md = fs.readFileSync(MD_FILE, 'utf-8');
    else console.warn(`[dsh-task-widget-source] 未找到 ${MD_FILE}，使用内置示例`);
  } catch (e) { console.warn('[dsh-task-widget-source] 读取用例失败:', e.message); }
  categories = parseMarkdown(md);
  const saved = loadRuntime();
  order = [];
  runtime = {};
  for (const g of categories) {
    const meta = CATEGORY_META[g.num] || { icon: '📋', name: g.name };
    const id = `cat-${g.num.replace('.', '-')}`;
    order.push({ id, num: g.num, name: meta.name, icon: meta.icon });
    const total = g.cases.length;
    const passed = Math.min(Math.max(0, Math.floor(Number(saved[id]?.passed) || 0)), total);
    runtime[id] = { passed, ptr: Math.min(Math.max(0, Math.floor(Number(saved[id]?.ptr) || 0)), total - 1) };
  }
  if (activeIndex >= order.length) activeIndex = 0;
  console.log(`[dsh-task-widget-source] 解析 ${categories.reduce((s, g) => s + g.cases.length, 0)} 条用例 -> ${order.length} 个分类`);
}

function buildTasks() {
  return order.map((cat, i) => {
    const g = categories[i];
    const rt = runtime[cat.id];
    const c = g.cases[Math.min(rt.ptr, g.cases.length - 1)];
    return {
      id: cat.id,
      kicker: `${cat.num} ${cat.name}`,
      icon: cat.icon,
      title: `${c.id} ${c.name}`,
      desc: [c.steps && `【步骤】${c.steps}`, c.expect && `【预期】${c.expect}`].filter(Boolean).join('\n'),
      current: rt.passed,
      target: g.cases.length,
      priority: c.pr,
      caseIndex: Math.min(rt.ptr, g.cases.length - 1),
      caseTotal: g.cases.length,
    };
  });
}

function getState() {
  return { ok: true, activeIndex, updatedAt: new Date().toISOString(), tasks: buildTasks() };
}

function broadcast(reason) {
  const payload = `event: state-changed\ndata: ${JSON.stringify({ reason, state: getState() })}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

function sendJson(res, obj, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

// ---------------- Cordis 插件入口 ----------------
// 规范：所有副作用放进 ctx.effect，返回 disposer，停用自动清理（DSH 0811 官方契约）
export function apply(ctx) {
  ctx.effect(() => {
    rebuild();

    // md 变更自动重解析（工作区保存即可，无需重启 DSH）
    let watcher = null;
    try {
      watcher = fs.watch(path.dirname(MD_FILE), (_ev, filename) => {
        if (filename && filename !== path.basename(MD_FILE)) return;
        clearTimeout(watcher?._t);
        watcher._t = setTimeout(() => {
          const before = JSON.stringify(categories);
          rebuild();
          if (JSON.stringify(categories) !== before) broadcast('md-changed');
        }, 500);
      });
    } catch { /* 监测不可用时忽略 */ }

    const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      return res.end();
    }
    if (req.method === 'GET' && p === '/api/state') return sendJson(res, getState());
    if (req.method === 'GET' && p === '/healthz') return sendJson(res, { ok: true, clients: clients.size });

    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ state: getState() })}\n\n`);
      clients.add(res);
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 25_000);
      req.on('close', () => { clearInterval(hb); clients.delete(res); });
      return;
    }

    if (req.method === 'POST') {
      let body = {};
      try {
        let buf = '';
        for await (const c of req) buf += c;
        if (buf) body = JSON.parse(buf);
      } catch { body = {}; }

      if (p === '/api/task/complete') {
        const gi = body.id ? order.findIndex((c) => c.id === body.id) : activeIndex;
        if (gi === -1) return sendJson(res, { ok: false, error: 'category not found' }, 404);
        const rt = runtime[order[gi].id];
        const total = categories[gi].cases.length;
        const wasDone = rt.passed >= total;
        if (!wasDone) {
          rt.passed += 1;
          rt.ptr = Math.min(rt.passed, total - 1);
          saveRuntime();
        }
        let switchedTo = null;
        if (rt.passed >= total) {
          const next = order.findIndex((c) => runtime[c.id].passed < categories[order.indexOf(c)].cases.length);
          if (next !== -1 && next !== activeIndex) { activeIndex = next; switchedTo = order[next].id; }
        }
        broadcast(switchedTo ? 'category-done-switch' : 'case-passed');
        return sendJson(res, { ok: true, justCompleted: !wasDone && rt.passed >= total, switchedTo, state: getState() });
      }

      if (p === '/api/task/switch') {
        const len = order.length;
        if (typeof body.index === 'number') activeIndex = body.index;
        else if (body.dir === 'prev') activeIndex = (activeIndex - 1 + len) % len;
        else if (body.id) {
          const i = order.findIndex((c) => c.id === body.id);
          if (i === -1) return sendJson(res, { ok: false, error: 'category not found' }, 404);
          activeIndex = i;
        } else activeIndex = (activeIndex + 1) % len;
        if (activeIndex < 0 || activeIndex >= len) activeIndex = 0;
        broadcast('switch');
        return sendJson(res, { ok: true, activeIndex, state: getState() });
      }
      return sendJson(res, { ok: false, error: 'unknown api' }, 404);
    }

    res.writeHead(405, { 'Access-Control-Allow-Origin': '*' });
    res.end();
  });

  // 生命周期：随插件停用自动关闭服务与监听（Cordis disposer）
    server.listen(PORT, '127.0.0.1');
    console.log(`[dsh-task-widget-source] 数据源已启动: http://127.0.0.1:${PORT}`);
    return () => {
      try { server.close(); } catch { /* ignore */ }
      try { watcher?.close(); } catch { /* ignore */ }
    };
  });
}