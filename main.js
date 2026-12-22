const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fsSync = require('fs');
const fs = require('fs/promises');

const DEFAULT_WINDOW_SIZE = { width: 1360, height: 820 };
const MIN_WINDOW_SIZE = { width: 640, height: 400 };
const MAX_WINDOW_DIMENSION = 10000;

const RECENT_FILES_LIMIT = 10;
const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
let mainWindow = null;
let closeApproved = false;
// Pending while waiting for the renderer to acknowledge a close request; fires only if it never answers.
let closeAckTimer = null;
let closeDialogOpen = false;
const CLOSE_ACK_TIMEOUT_MS = 5000;
const pendingOpenPaths = [];
let rendererReady = false;
const trustedFilePaths = new Set();
const knownMtimes = new Map();

async function rememberMtime(filePath) {
  try {
    knownMtimes.set(filePath, (await fs.stat(filePath)).mtimeMs);
  } catch {
    knownMtimes.delete(filePath);
  }
}

// Returns 'unchanged' | 'modified' | 'deleted'; reports each external change once.
async function detectExternalChange(normalizedPath) {
  if (!knownMtimes.has(normalizedPath)) return 'unchanged';
  try {
    const { mtimeMs } = await fs.stat(normalizedPath);
    if (mtimeMs === knownMtimes.get(normalizedPath)) return 'unchanged';
    knownMtimes.set(normalizedPath, mtimeMs);
    return 'modified';
  } catch {
    knownMtimes.delete(normalizedPath);
    return 'deleted';
  }
}

function getRecoveryPath() {
  return path.join(app.getPath('userData'), 'recovery.json');
}

async function clearRecovery() {
  await fs.rm(getRecoveryPath(), { force: true }).catch(() => {});
}

function getAssociatedFile(args) {
  return args
    .slice(1)
    .map((arg) => (typeof arg === 'string' ? arg.replace(/^"|"$/g, '') : ''))
    .find((arg) => arg && path.extname(arg).toLowerCase() === '.json');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const initialPath = getAssociatedFile(process.argv);
  if (initialPath) pendingOpenPaths.push(initialPath);
}

function getRecentFilesPath() {
  return path.join(app.getPath('userData'), 'recent-files.json');
}

async function loadRecentFiles() {
  try {
    const raw = await fs.readFile(getRecentFilesPath(), 'utf-8');
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((filePath) => typeof filePath === 'string') : [];
  } catch {
    return [];
  }
}

async function saveRecentFiles(list) {
  try {
    await fs.writeFile(getRecentFilesPath(), JSON.stringify(list, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to save recent files list', err);
  }
}

async function addRecentFile(filePath) {
  let list = await loadRecentFiles();
  list = list.filter((p) => p !== filePath);
  list.unshift(filePath);
  list = list.slice(0, RECENT_FILES_LIMIT);
  await saveRecentFiles(list);
  return list;
}

function send(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...args);
  }
}

function dispatchPendingOpenPaths() {
  if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) return;
  while (pendingOpenPaths.length > 0) {
    send('menu:open-path', pendingOpenPaths.shift());
  }
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function isValidDimension(value, min) {
  return Number.isInteger(value) && value >= min && value <= MAX_WINDOW_DIMENSION;
}

function loadWindowSize() {
  try {
    const { width, height } = JSON.parse(fsSync.readFileSync(getWindowStatePath(), 'utf-8'));
    if (isValidDimension(width, MIN_WINDOW_SIZE.width) && isValidDimension(height, MIN_WINDOW_SIZE.height)) {
      return { width, height };
    }
  } catch {
    // Missing or unreadable state falls back to the default size.
  }
  return DEFAULT_WINDOW_SIZE;
}

function saveWindowSize() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { width, height } = mainWindow.getNormalBounds();
  try {
    fsSync.writeFileSync(getWindowStatePath(), JSON.stringify({ width, height }), 'utf-8');
  } catch (err) {
    console.error('Failed to save window size', err);
  }
}

function clearCloseAckTimer() {
  clearTimeout(closeAckTimer);
  closeAckTimer = null;
}

function forceCloseWindow() {
  clearCloseAckTimer();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeApproved = true;
  mainWindow.destroy();
}

// End-to-end tests set this so their windows open off-screen and never take focus.
const OFFSCREEN_TEST_WINDOW = process.env.JSON_EDITOR_E2E === '1'
  ? { x: -32000, y: -32000, show: false, skipTaskbar: true }
  : {};

function createWindow() {
  closeApproved = false;
  clearCloseAckTimer();
  closeDialogOpen = false;
  mainWindow = new BrowserWindow({
    ...loadWindowSize(),
    ...OFFSCREEN_TEST_WINDOW,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#f5f7fa',
      symbolColor: '#4b5563',
      height: 36,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (OFFSCREEN_TEST_WINDOW.show === false) mainWindow.once('ready-to-show', () => mainWindow.showInactive());
  mainWindow.on('close', (event) => {
    saveWindowSize();
    if (closeApproved) return;
    event.preventDefault();
    // The user is already being asked about unsaved changes.
    if (closeDialogOpen) return;
    // A second close while the renderer has not answered the first one means it is hung.
    if (closeAckTimer || mainWindow.webContents.isDestroyed()) {
      forceCloseWindow();
      return;
    }
    send('app:request-close');
    closeAckTimer = setTimeout(forceCloseWindow, CLOSE_ACK_TIMEOUT_MS);
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    clearCloseAckTimer();
    closeDialogOpen = false;
    rendererReady = false;
  });
  mainWindow.webContents.on('did-finish-load', () => {
    rendererReady = true;
    dispatchPendingOpenPaths();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault();
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function normalizeFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath || filePath.includes('\0')) {
    throw new Error('Invalid file path');
  }
  return path.resolve(filePath);
}

async function assertReadableFile(filePath) {
  const normalizedPath = normalizeFilePath(filePath);
  const info = await fs.stat(normalizedPath);
  if (!info.isFile()) throw new Error('The selected path is not a file');
  if (info.size > MAX_DOCUMENT_BYTES) throw new Error('JSON file is larger than 25 MB');
  return normalizedPath;
}

async function writeFileAtomically(filePath, content) {
  if (typeof content !== 'string') throw new Error('File content must be text');
  if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) throw new Error('JSON file is larger than 25 MB');
  const normalizedPath = normalizeFilePath(filePath);
  const temporaryPath = `${normalizedPath}.${process.pid}.tmp`;
  await fs.writeFile(temporaryPath, content, 'utf-8');
  try {
    await fs.rename(temporaryPath, normalizedPath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  trustedFilePaths.add(normalizedPath);
  await rememberMtime(normalizedPath);
  return normalizedPath;
}

ipcMain.on('app:close-ack', () => {
  clearCloseAckTimer();
});

ipcMain.handle('app:close-confirmation', async (_evt, documentName) => {
  clearCloseAckTimer();
  closeDialogOpen = true;
  try {
    const name = typeof documentName === 'string' && documentName ? `"${documentName}"` : 'your changes';
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'Unsaved changes',
      message: `Do you want to save changes to ${name} before closing?`,
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    return result.response;
  } finally {
    closeDialogOpen = false;
  }
});

ipcMain.on('app:approve-close', () => {
  clearCloseAckTimer();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  closeApproved = true;
  clearRecovery().finally(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });
});

// --- Auto update (GitHub Releases, see "publish" in package.json) ---

const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
let downloadedUpdateVersion = null;

function setupAutoUpdates() {
  // Only installed builds can update; `npm start` and the e2e tests never check.
  if (!app.isPackaged || process.env.JSON_EDITOR_E2E === '1') return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  // A downloaded update installs silently the next time the app closes.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    downloadedUpdateVersion = info.version;
    send('update:ready', info.version);
  });
  autoUpdater.on('error', (err) => console.error('Update check failed', err));

  // The renderer has already asked about unsaved changes before sending this.
  ipcMain.on('update:install', () => {
    if (!downloadedUpdateVersion) return;
    closeApproved = true;
    clearRecovery().finally(() => autoUpdater.quitAndInstall(true, true));
  });

  const check = () => autoUpdater.checkForUpdates().catch((err) => console.error('Update check failed', err));
  check();
  setInterval(check, UPDATE_CHECK_INTERVAL_MS);
}

// Lets a renderer that loads after the download still show the notice.
ipcMain.handle('update:pending', () => downloadedUpdateVersion);

ipcMain.handle('window:setTheme', (_event, theme) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const dark = theme === 'dark';
  mainWindow.setTitleBarOverlay({
    color: dark ? '#202b34' : '#ffffff',
    symbolColor: dark ? '#e6edf3' : '#4b5563',
  });
});

if (gotSingleInstanceLock) {
  app.on('second-instance', (_event, commandLine) => {
    const filePath = getAssociatedFile(commandLine);
    if (filePath) pendingOpenPaths.push(filePath);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      dispatchPendingOpenPaths();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    setupAutoUpdates();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// --- IPC: file operations ---

ipcMain.handle('dialog:openFile', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'JSON Files', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return readFileForRenderer(result.filePaths[0]);
});

ipcMain.handle('file:openPath', async (_evt, filePath) => {
  return readFileForRenderer(filePath);
});

async function readFileForRenderer(filePath) {
  try {
    const normalizedPath = await assertReadableFile(filePath);
    const content = await fs.readFile(normalizedPath, 'utf-8');
    trustedFilePaths.add(normalizedPath);
    await rememberMtime(normalizedPath);
    await addRecentFile(normalizedPath);
    return { ok: true, filePath: normalizedPath, content };
  } catch (err) {
    return { ok: false, filePath, error: err.message };
  }
}

ipcMain.handle('dialog:saveFileAs', async (_evt, content) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    filters: [
      { name: 'JSON Files', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePath) return null;
  const normalizedPath = await writeFileAtomically(result.filePath, content);
  await addRecentFile(normalizedPath);
  return normalizedPath;
});

ipcMain.handle('file:save', async (_evt, filePath, content) => {
  try {
    const normalizedPath = normalizeFilePath(filePath);
    if (!trustedFilePaths.has(normalizedPath)) throw new Error('File was not opened by this application');
    await writeFileAtomically(normalizedPath, content);
    await addRecentFile(normalizedPath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Returns 'unchanged' | 'modified' | 'deleted'; reports each external change once.
ipcMain.handle('file:checkExternalChange', async (_evt, filePath) => {
  return detectExternalChange(normalizeFilePath(filePath));
});

ipcMain.handle('recovery:save', async (_evt, tabs) => {
  const valid = Array.isArray(tabs)
    ? tabs.filter((tab) => tab && typeof tab.content === 'string' && (tab.filePath === null || typeof tab.filePath === 'string'))
      .map((tab) => ({ filePath: tab.filePath, content: tab.content }))
    : [];
  if (valid.length === 0) return clearRecovery();
  const temporaryPath = `${getRecoveryPath()}.tmp`;
  try {
    await fs.writeFile(temporaryPath, JSON.stringify(valid), 'utf-8');
    await fs.rename(temporaryPath, getRecoveryPath());
  } catch (err) {
    console.error('Failed to save recovery data', err);
  }
});

ipcMain.handle('recovery:load', async () => {
  try {
    const list = JSON.parse(await fs.readFile(getRecoveryPath(), 'utf-8'));
    return Array.isArray(list)
      ? list.filter((tab) => tab && typeof tab.content === 'string' && (tab.filePath === null || typeof tab.filePath === 'string'))
      : [];
  } catch {
    return [];
  }
});

ipcMain.handle('dialog:openSchema', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: 'JSON Schema', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  try {
    const schemaPath = await assertReadableFile(result.filePaths[0]);
    return { ok: true, filePath: schemaPath, content: await fs.readFile(schemaPath, 'utf-8') };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('dialog:confirm', async (_evt, { title, message, yes, no } = {}) => {
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: String(title ?? ''),
    message: String(message ?? ''),
    buttons: [String(yes ?? 'OK'), String(no ?? 'Cancel')],
    defaultId: 0,
    cancelId: 1,
  });
  mainWindow.webContents.focus();
  return result.response === 0;
});

ipcMain.handle('recent:list', async () => loadRecentFiles());

ipcMain.handle('shell:showItemInFolder', async (_evt, filePath) => {
  const normalizedPath = normalizeFilePath(filePath);
  if (!trustedFilePaths.has(normalizedPath)) throw new Error('File was not opened by this application');
  shell.showItemInFolder(normalizedPath);
});
