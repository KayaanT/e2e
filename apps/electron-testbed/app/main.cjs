const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('node:path');

const state = { signIns: [], settingsOpened: 0, menuCounts: 0 };
globalThis.testbedState = state;

function greeting() {
  const flag = process.argv.find((argument) => argument.startsWith('--greeting='));
  return flag === undefined ? 'Welcome' : flag.slice('--greeting='.length);
}

function createWindow(page, options) {
  const window = new BrowserWindow({
    width: 640,
    height: 720,
    show: process.env.E2E_ELECTRON_HIDDEN !== '1',
    ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void window.loadFile(path.join(__dirname, page));
  return window;
}

function openSettings() {
  state.settingsOpened += 1;
  createWindow('settings.html', { width: 420, height: 360, title: 'Settings' });
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    {
      label: 'Testbed',
      submenu: [
        { label: 'Count', accelerator: 'CmdOrCtrl+Shift+K', click: () => (state.menuCounts += 1) },
        { label: 'Open Settings…', click: openSettings },
        { label: 'Unavailable', enabled: false },
        { label: 'Hidden', visible: false, click: () => (state.menuCounts += 100) },
        { type: 'separator' },
        { label: 'Remember Me', type: 'checkbox', checked: false },
        { label: 'Advanced', submenu: [{ label: 'Count Twice', accelerator: 'Alt+CmdOrCtrl+K', click: () => (state.menuCounts += 2) }] },
      ],
    },
    { role: 'windowMenu' },
  ]);
}

ipcMain.handle('testbed:greeting', () => greeting());
ipcMain.handle('testbed:sign-in', (_event, { username, password, plan, remember }) => {
  if (password.length === 0) return { ok: false, message: 'Password is required' };
  state.signIns.push({ username, plan, remember });
  return {
    ok: true,
    message: `Signed in as ${username} on ${plan}${remember ? ', remembered' : ''} (main process saw ${password.length} characters)`,
  };
});
ipcMain.handle('testbed:open-settings', () => openSettings());
ipcMain.handle('testbed:user-data', () => app.getPath('userData'));

globalThis.testbedOpen = (page) => BrowserWindow.getAllWindows()[0].loadFile(path.join(__dirname, page));

app.on('will-quit', () => {
  require('node:fs').writeFileSync(path.join(app.getPath('userData'), 'quit-handled'), '1');
});

void app.whenReady().then(() => {
  Menu.setApplicationMenu(buildMenu());
  createWindow('index.html', { title: 'Sign In' });
});

app.on('window-all-closed', () => app.quit());
