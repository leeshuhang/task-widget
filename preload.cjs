/** 预加载脚本：向页面安全暴露配置、点击穿透开关与锁定状态订阅 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshWidget', {
  /** 获取 config.json 解析后的完整配置（含默认值合并） */
  getConfig: () => ipcRenderer.invoke('get-config'),
  /** 卡片以外的透明区域是否点击穿透（锁定状态下被主进程忽略） */
  setClickThrough: (through) => ipcRenderer.send('set-click-through', !!through),
  /** 订阅锁定状态变化：locked=true 时整窗穿透，页面应显示"已锁定"视觉 */
  onLockChanged: (cb) => ipcRenderer.on('lock-changed', (_e, locked) => cb(locked)),
  /** 请求隐藏悬浮窗（窗口收起，进程保留；托盘/菜单可重新显示） */
  hideWindow: () => ipcRenderer.send('hide-window'),
});
