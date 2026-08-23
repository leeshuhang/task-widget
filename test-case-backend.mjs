/**
 * test-case-backend.mjs —— 测试用例执行数据源（插件 external 模式示例）
 *
 * 核心语义：悬浮窗引导测试人员【逐条执行用例】。
 *   - 每个测试分类 = 一个可切换的任务卡片；
 *   - 卡片标题/描述显示【当前正在执行的那条用例】：编号 + 名称 + 操作步骤 + 预期结果；
 *   - 大数字 n/m = 该分类内 已通过数/用例总数；
 *   - 角标 = 分类号与分类名；徽章 = 当前用例优先级 P0/P1/P2；
 *   - 点一次"完成" = 当前用例通过：passed+1 并自动推进到分类内下一条用例；
 *     分类全部通过后自动切换到下一个未完成的分类。
 *
 * 数据来源：实时解析 test_case1.md 的用例表格；md 增删用例后自动重新解析并推送。
 * 进度持久化：test-progress.json（记录每个分类的 passed 与 casePtr），重启不丢。
 *
 * 接口契约（见 API.md）：
 *   GET  /api/state    GET /api/events(SSE)
 *   POST /api/task/complete    POST /api/task/switch    GET /healthz
 *
 * 启动：node test-case-backend.mjs [--port 9001] [--md D:\path\test_case1.md]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const argOf = (name, def) => {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const MD_FILE = argOf('--md', path.join(ROOT, '..', 'test_case1.md'));
const PROGRESS_FILE = path.join(ROOT, 'test-progress.json');
const PORT = Number(argOf('--port', process.env.TC_BACKEND_PORT || 9001));

// 各章节图标与简称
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

/** 清理表格单元格文本：<br> 转分隔符、压缩空白 */
const cleanCell = (s) => s
  .replace(/<br\s*\/?>/gi, '；')
  .replace(/<[^>]+>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * 解析 md：返回 [{ num, name, cases:[{ id, name, pre, steps, expect, pr }] }]
 * 兼容两种表宽：
 *   6 列：编号|名称|前置条件|操作步骤|预期结果|优先级
 *   5 列：编号|名称|操作步骤|预期结果|优先级
 */
function parseMarkdown(mdPath) {
  const text = fs.readFileSync(mdPath, 'utf-8');
  const groups = [];
  let current = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();

    const h = line.match(/^#{2,4}\s+(\d+(?:\.\d+)*)\.?\s+(.+)$/);
    if (h) {
      current = { num: h[1], name: h[2].trim(), cases: [] };
      groups.push(current);
      continue;
    }

    if (!line.startsWith('|') || !current) continue;
    const cells = line.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((s) => s.trim());
    if (!/^TC-[A-Z]+-\d+$/.test(cells[0] || '')) continue;

    // 从行尾向前定位优先级列，再回推预期/步骤列
    let prIdx = -1;
    for (let i = cells.length - 1; i >= 1; i--) {
      if (/^P[012]$/.test(cells[i])) { prIdx = i; break; }
    }
    if (prIdx === -1) continue;
    const expect = prIdx >= 1 ? cleanCell(cells[prIdx - 1]) : '';
    const steps = prIdx >= 2 ? cleanCell(cells[prIdx - 2]) : '';
    const name = cleanCell(cells[1]);
    current.cases.push({
      id: cells[0],
      name,
      steps,
      expect,
      pr: cells[prIdx],
    });
  }
  return groups.filter((g) => g.cases.length > 0);
}

// ---------------------------------------------------------------------------
// 运行时状态：categories(解析结果) + runtime(passed/casePtr) -> tasks 视图
// ---------------------------------------------------------------------------
let categories = [];   // 解析结果
let order = [];        // [{ id, num, name, icon }]
let runtime = {};      // catId -> { passed, ptr }
let activeIndex = 0;

function loadRuntime() {
  try { return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8')); }
  catch { return {}; }
}
function saveRuntime() {
  const tmp = PROGRESS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(runtime, null, 2), 'utf-8');
  fs.renameSync(tmp, PROGRESS_FILE);
}

function rebuild() {
  categories = parseMarkdown(MD_FILE);
  const saved = loadRuntime();
  order = [];
  runtime = {};
  for (const g of categories) {
    const meta = CATEGORY_META[g.num] || { icon: '📋', name: g.name };
    const id = `cat-${g.num.replace('.', '-')}`;
    order.push({ id, num: g.num, name: meta.name, icon: meta.icon });
    const prev = saved[id];
    const total = g.cases.length;
    const passed = Math.min(Math.max(0, Math.floor(Number(prev?.passed) || 0)), total);
    const ptr = Math.min(Math.max(0, Math.floor(Number(prev?.ptr) || 0)), total - 1);
    runtime[id] = { passed, ptr };
  }
  if (activeIndex >= order.length) activeIndex = 0;
  const totalCases = categories.reduce((s, g) => s + g.cases.length, 0);
  console.log(`[parse] ${path.basename(MD_FILE)} -> ${order.length} 个分类 / ${totalCases} 条用例`);
}

/** 组装悬浮窗视图：当前分类的"当前用例"填充 title/desc */
function buildTasks() {
  return order.map((cat, i) => {
    const g = categories[i];
    const rt = runtime[cat.id];
    const c = g.cases[Math.min(rt.ptr, g.cases.length - 1)];
    const descParts = [];
    if (c.steps) descParts.push(`【步骤】${c.steps}`);
    if (c.expect) descParts.push(`【预期】${c.expect}`);
    return {
      id: cat.id,
      kicker: `${cat.num} ${cat.name}`,
      icon: cat.icon,
      title: `${c.id} ${c.name}`,
      desc: descParts.join('\n'),
      current: rt.passed,
      target: g.cases.length,
      priority: c.pr,
      caseIndex: Math.min(rt.ptr, g.cases.length - 1),
      caseTotal: g.cases.length,
    };
  });
}

rebuild();

function getState() {
  return { ok: true, activeIndex, updatedAt: new Date().toISOString(), tasks: buildTasks() };
}

// ---------------------------------------------------------------------------
// SSE 广播
// ---------------------------------------------------------------------------
const clients = new Set();
function broadcast(reason) {
  const payload = `event: state-changed\ndata: ${JSON.stringify({ reason, state: getState() })}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
  if (clients.size) console.log(`[sse] 推送(${reason}) -> ${clients.size} 个客户端`);
}

// 监听 md 变化：用例增删后自动重新解析推送
try {
  fs.watch(path.dirname(MD_FILE), (event, filename) => {
    if (!filename || filename !== path.basename(MD_FILE)) return;
    clearTimeout(rebuild._t);
    rebuild._t = setTimeout(() => {
      const before = JSON.stringify(categories);
      rebuild();
      if (JSON.stringify(categories) !== before) broadcast('md-changed');
    }, 500);
  });
  console.log(`[watch] 正在监听 ${MD_FILE}`);
} catch (e) {
  console.warn('[watch] 文件监听不可用:', e.message);
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
function sendJson(res, obj, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

http.createServer(async (req, res) => {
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

  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ state: getState() })}\n\n`);
    clients.add(res);
    console.log(`[sse] 客户端接入 (共 ${clients.size})`);
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 25_000);
    req.on('close', () => { clearInterval(hb); clients.delete(res); });
    return;
  }

  if (req.method === 'GET' && p === '/healthz') {
    return sendJson(res, { ok: true, clients: clients.size, categories: order.length });
  }

  if (req.method === 'POST') {
    let body = {};
    try {
      for await (const c of req) body += c;
      if (body) body = JSON.parse(body);
    } catch { body = {}; }

    if (p === '/api/task/complete') {
      // 语义：当前分类的当前用例【通过】-> passed+1，指针推进到下一条；
      //       分类全部通过时自动切到下一个未完成分类。
      const gi = body.id ? order.findIndex((c) => c.id === body.id) : activeIndex;
      if (gi === -1) return sendJson(res, { ok: false, error: 'category not found' }, 404);
      const cat = order[gi];
      const g = categories[gi];
      const rt = runtime[cat.id];
      const wasDone = rt.passed >= g.cases.length;
      if (!wasDone) {
        rt.passed += 1;
        rt.ptr = Math.min(rt.passed, g.cases.length - 1);   // 顺序执行：指向下一条
        saveRuntime();
      }
      let switchedTo = null;
      if (rt.passed >= g.cases.length) {
        const next = order.findIndex((c) => runtime[c.id].passed < categories[order.indexOf(c)].cases.length);
        if (next !== -1 && next !== activeIndex) { activeIndex = next; switchedTo = order[next].id; }
      }
      broadcast(switchedTo ? 'category-done-switch' : 'case-passed');
      return sendJson(res, { ok: true, justCompleted: !wasDone && rt.passed >= g.cases.length, switchedTo, state: getState() });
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
}).listen(PORT, () => {
  console.log(`[tc-backend] 测试用例数据源已启动: http://localhost:${PORT}`);
});
