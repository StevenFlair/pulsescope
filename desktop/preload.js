'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 暴露给前端渲染进程的桌面原生能力桥接 (window.LightCarDesktop)
 *
 * 扩展方法：
 * 1. 在 desktop/main.js 中新增 ipcMain.handle('namespace:action', ...)
 * 2. 在本文件中补充对应方法转发，前端即可通过 LightCarDesktop.xxx() 调用
 */
contextBridge.exposeInMainWorld('LightCarDesktop', {
  isDesktop: true,

  // 串口设备管理与通信
  listPorts: () => ipcRenderer.invoke('serial:list'),
  openPort: (portPath, baudRate = 115200) => ipcRenderer.invoke('serial:open', { path: portPath, baudRate }),
  writePort: data => ipcRenderer.invoke('serial:write', data),
  closePort: () => ipcRenderer.invoke('serial:close'),

  // 串口异步事件订阅（返回取消订阅函数）
  onData: callback => {
    const listener = (_event, chunk) => callback(chunk);
    ipcRenderer.on('serial:data', listener);
    return () => ipcRenderer.removeListener('serial:data', listener);
  },
  onClosed: callback => {
    const listener = () => callback();
    ipcRenderer.on('serial:closed', listener);
    return () => ipcRenderer.removeListener('serial:closed', listener);
  },
  onError: callback => {
    const listener = (_event, msg) => callback(msg);
    ipcRenderer.on('serial:error', listener);
    return () => ipcRenderer.removeListener('serial:error', listener);
  },

  // 持久化配置（自动记忆串口号、自动直连开关等）
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  setPrefs: patch => ipcRenderer.invoke('prefs:set', patch),

  // 窗口外观同步
  setThemeOverlay: theme => ipcRenderer.send('window:theme-overlay', theme),
});
