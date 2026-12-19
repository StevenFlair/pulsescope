'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { SerialPort } = require('serialport');

let mainWindow = null;
let activePort = null;

const ROOT_DIR = path.join(__dirname, '..');

// ============================================================================
// 用户配置持久化（保存在系统 AppData 目录）
// ============================================================================
function settingsFilePath() {
  return path.join(app.getPath('userData'), 'lightcar-settings.json');
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFilePath(), 'utf8'));
  } catch {
    return { lastPortPath: '', autoConnect: true, windowBounds: { width: 1440, height: 900 } };
  }
}

function writeSettings(patch) {
  const next = { ...readSettings(), ...patch };
  try {
    fs.mkdirSync(path.dirname(settingsFilePath()), { recursive: true });
    fs.writeFileSync(settingsFilePath(), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // 写入配置失败不影响主程序运行
  }
  return next;
}

// ============================================================================
// 窗口创建与 Windows 标题栏质感融合（直接加载 ../web/index.html，无需同步）
// ============================================================================
function overlayColors(theme) {
  return theme === 'light'
    ? { color: '#00000000', symbolColor: '#1d1d1f', height: 53 }
    : { color: '#00000000', symbolColor: '#c7c9d1', height: 53 };
}

function createWindow() {
  const settings = readSettings();
  const bounds = settings.windowBounds || { width: 1440, height: 900 };

  mainWindow = new BrowserWindow({
    width: bounds.width || 1440,
    height: bounds.height || 900,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#0b0c10',
    show: false,
    autoHideMenuBar: true,
    icon: path.join(ROOT_DIR, 'assets', 'icon.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors('dark'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.loadFile(path.join(ROOT_DIR, 'web', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (process.env.LIGHTCAR_SMOKE_TEST !== '1') {
      mainWindow?.show();
    }
  });

  if (process.env.LIGHTCAR_SMOKE_TEST === '1') {
    const outFile = path.join(ROOT_DIR, '.smoke-result.json');
    const watchdog = setTimeout(() => {
      fs.writeFileSync(outFile, JSON.stringify({ ok: false, error: 'timeout' }));
      app.exit(2);
    }, 8000);
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const ports = await SerialPort.list();
        const check = await mainWindow.webContents.executeJavaScript(`(async () => {
          await new Promise(r => setTimeout(r, 350));
          if (typeof window.LightCarStudio?.loadDemo === 'function') {
            window.LightCarStudio.loadDemo();
          }
          await new Promise(r => setTimeout(r, 150));
          return {
            title: document.title,
            isDesktop: Boolean(window.LightCarDesktop?.isDesktop),
            studioVersion: window.LightCarStudio?.version || null,
            portBarVisible: !document.getElementById('desktopSerialBar')?.hidden,
            hasConnectBtn: Boolean(document.getElementById('connect'))
          };
        })()`);
        if (process.env.LIGHTCAR_CAPTURE_PATH) {
          const img = await mainWindow.webContents.capturePage();
          fs.writeFileSync(process.env.LIGHTCAR_CAPTURE_PATH, img.toPNG());
        }
        clearTimeout(watchdog);
        fs.writeFileSync(outFile, JSON.stringify({ ok: true, ...check, portsCount: ports.length, ports: ports.map(p => p.path) }));
        app.exit(0);
      } catch (err) {
        clearTimeout(watchdog);
        fs.writeFileSync(outFile, JSON.stringify({ ok: false, error: String(err) }));
        app.exit(1);
      }
    });
  }

  mainWindow.on('close', () => {
    if (mainWindow && !mainWindow.isMaximized()) {
      writeSettings({ windowBounds: mainWindow.getBounds() });
    }
    void closeActivePort();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ============================================================================
// 串口服务（支持列举设备、自动匹配 CH9102 与直连免弹窗）
// ============================================================================
async function closeActivePort() {
  const port = activePort;
  activePort = null;
  if (!port) return;
  await new Promise(resolve => {
    if (!port.isOpen) {
      resolve();
      return;
    }
    port.close(() => resolve());
  });
}

function registerIpcHandlers() {
  ipcMain.handle('serial:list', async () => {
    const ports = await SerialPort.list();
    const score = p => (/ch9102|ch340|wch|cp210|ftdi/i.test(`${p.friendlyName || ''} ${p.manufacturer || ''}`) ? 0 : 1);
    return ports
      .map(p => ({
        path: p.path,
        friendlyName: p.friendlyName || '',
        manufacturer: p.manufacturer || '',
        vendorId: p.vendorId || '',
        productId: p.productId || '',
      }))
      .sort((a, b) => score(a) - score(b) || a.path.localeCompare(b.path, undefined, { numeric: true }));
  });

  ipcMain.handle('serial:open', async (_event, { path: portPath, baudRate = 115200 }) => {
    if (!portPath) throw new Error('未指定串口路径');
    await closeActivePort();

    const ports = await SerialPort.list().catch(() => []);
    const matched = ports.find(p => p.path === portPath);
    const usbId = matched?.vendorId && matched?.productId
      ? `USB ${String(matched.vendorId).toUpperCase()}:${String(matched.productId).toUpperCase()}`
      : portPath;

    const port = new SerialPort({
      path: portPath,
      baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      autoOpen: false,
    });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        port.close(() => {});
        reject(new Error('打开串口超时（设备可能未响应或为虚拟蓝牙串口）'));
      }, 2800);
      port.open(err => {
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      });
    });

    // 与 SerialWeb / Web Serial 一致：释放 CH9102 自动下载电路控制线，防止板端复位卡住
    await new Promise(resolve => {
      port.set({ dtr: false, rts: false }, () => resolve());
    });

    activePort = port;

    port.on('data', chunk => {
      if (activePort === port && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('serial:data', new Uint8Array(chunk));
      }
    });

    port.on('close', () => {
      if (activePort === port) {
        activePort = null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('serial:closed');
        }
      }
    });

    port.on('error', err => {
      if (activePort === port && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('serial:error', err?.message || '未知串口错误');
      }
    });

    return { path: portPath, usbId };
  });

  ipcMain.handle('serial:write', async (_event, data) => {
    if (!activePort || !activePort.isOpen) throw new Error('串口未打开');
    const buf = Buffer.from(data);
    await new Promise((resolve, reject) => {
      activePort.write(buf, err => {
        if (err) reject(err);
        else activePort.drain(drainErr => (drainErr ? reject(drainErr) : resolve()));
      });
    });
    return true;
  });

  ipcMain.handle('serial:close', async () => {
    await closeActivePort();
    return true;
  });

  ipcMain.handle('prefs:get', () => readSettings());
  ipcMain.handle('prefs:set', (_event, patch) => writeSettings(patch));

  ipcMain.on('window:theme-overlay', (_event, theme) => {
    if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.setTitleBarOverlay === 'function') {
      mainWindow.setTitleBarOverlay(overlayColors(theme));
    }
  });
}

// ============================================================================
// 应用生命周期
// ============================================================================
if (process.env.LIGHTCAR_SMOKE_TEST !== '1' && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    void closeActivePort().finally(() => {
      if (process.platform !== 'darwin') app.quit();
    });
  });
}
