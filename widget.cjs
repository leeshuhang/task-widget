/**
 * Electron 悬浮窗主进程：无边框 + 透明 + 置顶，直接悬挂在桌面右上角。
 *
 * 插件化说明：
 *   - 全部行为由同目录 config.json 驱动（窗口位置/尺寸/置顶级别、主题色、数据源地址与接口路径映射）。
 *   - dataSource.mode = "builtin"  时需先启动 server.mjs（参考后端），页面通过 file:// 加载、跨域访问服务。
 *   - dataSource.mode = "external" 时直接连接外部已实现 API.md 契约的服务，无需内置后端。
 *   - 页面固定加载 public/index.html，数据源完全由配置决定。
 */
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;

// Chromium 用户数据目录：
// - 开发模式：放在项目内工作区（受限环境兼容，避免写入系统 AppData 被拒）
// - 打包发布：放到系统标准 appData 目录（asar 是只读归档，写入会失败）
app.setPath('userData', app.isPackaged
  ? path.join(app.getPath('appData'), 'task-widget')
  : path.join(ROOT, '.electron-data'));
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-software-rasterizer-veneer');

// ---------------------------------------------------------------------------
// 配置加载：config.json 不存在或字段缺失时逐层回落到默认值
// ---------------------------------------------------------------------------
const DEFAULT_CONFIG = {
  window: {
    width: 460,
    height: 82,
    position: 'top-right',        // top-right | top-left | bottom-right | bottom-left | custom
    marginX: 16,
    marginY: 16,
    customX: null,
    customY: null,
    alwaysOnTop: 'screen-saver',  // off | normal | screen-saver
    skipTaskbar: true,
    clickThroughOutside: true,
    resizable: false,
  },
  theme: { cardWidth: 444, accent: '#6ee7ff', accent2: '#a78bfa', gold: '#ffd166' },
  dataSource: {
    mode: 'builtin',
    baseUrl: 'http://localhost:8787',
    paths: {
      state: '/api/state',
      events: '/api/events',
      complete: '/api/task/complete',
      switch: '/api/task/switch',
    },
  },
  behavior: { pollFallbackMs: 30000, pollRecoverMs: 5000, swapAnimMs: 180 },
};

function deepMerge(base, over) {
  if (over === null || over === undefined) return base;
  if (Array.isArray(base) || typeof base !== 'object') return over;
  const out = { ...base };
  for (const k of Object.keys(over)) {
    out[k] = typeof over[k] === 'object' && over[k] !== null && !Array.isArray(over[k])
      ? deepMerge(base[k] ?? {}, over[k])
      : over[k];
  }
  return out;
}

function loadConfig() {
  // 打包发布后 config.json 位于 resources 目录（可写、可配置）；
  // 开发模式下回落到包内 config.json。
  const candidates = [
    process.resourcesPath && path.join(process.resourcesPath, 'config.json'),
    path.join(ROOT, 'config.json'),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
      console.log(`[config] 已加载 ${file}`);
      return deepMerge(DEFAULT_CONFIG, raw);
    } catch { /* 尝试下一个 */ }
  }
  console.warn('[config] 未找到 config.json，使用默认配置');
  return DEFAULT_CONFIG;
}

const config = loadConfig();

function resolveWindowPosition(cfg) {
  const wa = screen.getPrimaryDisplay().workArea;
  const { width: W, height: H } = cfg.window;
  switch (cfg.window.position) {
    case 'top-left':     return { x: wa.x + cfg.window.marginX, y: wa.y + cfg.window.marginY };
    case 'bottom-right': return { x: wa.x + wa.width - W - cfg.window.marginX, y: wa.y + wa.height - H - cfg.window.marginY };
    case 'bottom-left':  return { x: wa.x + cfg.window.marginX, y: wa.y + wa.height - H - cfg.window.marginY };
    case 'custom':       return { x: cfg.window.customX ?? 0, y: cfg.window.customY ?? 0 };
    case 'top-right':
    default:             return { x: wa.x + wa.width - W - cfg.window.marginX, y: wa.y + cfg.window.marginY };
  }
}

let win = null;
let tray = null;
let hidden = false;                                  // 悬浮窗显示/隐藏
let locked = process.argv.includes('--lock');   // 锁定 = 整窗鼠标穿透（酷狗歌词模式），解锁入口在托盘

/** 程序化生成托盘图标：青色圆环 + 白色对勾（24x24 BGRA） */
function buildTrayIcon() {
  const size = 24, buf = Buffer.alloc(size * size * 4);
  const c = size / 2 - 0.5;
  const segDist = (x, y, x1, y1, x2, y2) => {
    const px = x2 - x1, py = y2 - y1;
    const u = Math.max(0, Math.min(1, ((x - x1) * px + (y - y1) * py) / (px * px + py * py)));
    return Math.hypot(x - (x1 + u * px), y - (y1 + u * py));
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const d = Math.hypot(x - c, y - c);
      let R = 0, G = 0, B = 0, A = 0;
      if (d <= 10.5) {
        R = 40; G = 46; B = 76; A = 255;                    // 深色圆底
        if (d > 8.4) { R = 110; G = 231; B = 255; }         // 青色描边圆环
        if (segDist(x, y, 6.5, 12.5, 10.5, 16.5) < 1.5 ||
            segDist(x, y, 10.5, 16.5, 17.5, 8.5) < 1.5) {   // 白色对勾
          R = 255; G = 255; B = 255;
        }
      }
      buf[i] = B; buf[i + 1] = G; buf[i + 2] = R; buf[i + 3] = A;   // BGRA
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function createTray() {
  tray = new Tray(buildTrayIcon());
  tray.setToolTip('任务引导悬浮窗');
  updateTrayMenu();
  // 左键单击托盘图标 = 显示/隐藏悬浮窗（最常用操作）
  tray.on('click', toggleVisibility);
}

function updateTrayMenu() {
  tray.setToolTip(`任务引导悬浮窗（${hidden ? '已隐藏' : '显示中'}${locked ? ' · 已锁定' : ''}）`);
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: hidden ? '👁 显示悬浮窗' : '👁 隐藏悬浮窗',
      click: () => toggleVisibility(),
    },
    {
      label: locked ? '🔓 解锁（恢复点击交互）' : '🔒 锁定（鼠标穿透，不挡下层按钮）',
      click: () => toggleLock(),
    },
    { type: 'separator' },
    { label: '✕ 退出悬浮窗', click: () => app.quit() },
  ]));
}

function toggleVisibility() {
  hidden = !hidden;
  if (!win) return;
  if (hidden) win.hide();
  else win.show();
  updateTrayMenu();
}

function toggleLock() {
  locked = !locked;
  applyLock();
  updateTrayMenu();
}

function applyLock() {
  if (!win) return;
  if (locked) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
  win.webContents.send('lock-changed', locked);   // 让页面同步视觉状态
}

function createWindow() {
  const pos = resolveWindowPosition(config);
  win = new BrowserWindow({
    width: config.window.width,
    height: config.window.height,
    x: pos.x,
    y: pos.y,
    frame: false,                          // 无系统标题栏/边框
    transparent: true,                     // 玻璃卡片直接浮在桌面
    resizable: !!config.window.resizable,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: !!config.window.skipTaskbar,
    alwaysOnTop: config.window.alwaysOnTop !== 'off',
    webPreferences: {
      preload: path.join(ROOT, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (config.window.alwaysOnTop === 'screen-saver') win.setAlwaysOnTop(true, 'screen-saver');
  else if (config.window.alwaysOnTop === 'normal') win.setAlwaysOnTop(true);

  // 页面本地托管；数据源由 config.dataSource 决定（详见 API.md）
  win.loadFile(path.join(ROOT, 'public', 'index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('get-config', () => config);

// 渲染进程请求隐藏悬浮窗（右键菜单入口）
ipcMain.on('hide-window', (event) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w) return;
  hidden = true;
  w.hide();
  updateTrayMenu();
});

// 渲染进程根据鼠标是否悬停在卡片上动态切换点击穿透；
// 锁定状态下强制整窗穿透（页面请求被忽略），解锁入口在托盘。
ipcMain.on('set-click-through', (event, through) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w) return;
  if (locked) return;
  if (through && config.window.clickThroughOutside) w.setIgnoreMouseEvents(true, { forward: true });
  else w.setIgnoreMouseEvents(false);
});

app.whenReady().then(() => {
  createWindow();
  createTray();
  if (locked) applyLock();   // --lock 启动参数：初始即锁定
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!win) createWindow(); });
