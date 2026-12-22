// Launches the real app under Playwright and replaces Electron's native dialogs with scripted stubs.
const { _electron: electron } = require('playwright-core');
const electronPath = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_DIR = path.resolve(__dirname, '..');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Creates an empty temporary folder for sample files and app profiles. */
function makeWorkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'json-editor-e2e-'));
}

/**
 * Starts the app with its own user-data folder, so recent files, window size and
 * recovery data never touch the developer's real profile.
 */
async function launchApp(profileDir) {
  const app = await electron.launch({
    executablePath: electronPath,
    args: [`--user-data-dir=${profileDir}`, APP_DIR],
    env: { ...process.env, JSON_EDITOR_E2E: '1' }, // off-screen window, never takes focus
    timeout: 30000,
  });
  // On Windows, Playwright's app.process() is a launcher whose exit says nothing about the
  // real Electron app, so track the app's own main process instead.
  const launcherPid = app.process().pid;
  const mainPid = await app.evaluate(() => process.pid);
  const isRunning = () => {
    try {
      process.kill(mainPid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  };
  /** Resolves with the exit time, or null if the app is still running after `ms`. */
  const waitForExit = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (!isRunning()) return Date.now();
      await sleep(100);
    }
    return null;
  };
  const page = await app.firstWindow();
  // The starting tab exists once init() and the recovery check have run.
  await page.waitForSelector('.tab-label');
  // window.alert / window.confirm in the renderer are accepted automatically.
  page.on('dialog', (dialog) => dialog.accept());

  await app.evaluate(({ dialog }) => {
    globalThis.__dialogLog = [];
    globalThis.__dialogAnswers = { box: [], open: [], save: [] };
    dialog.showMessageBox = async (_window, options) => {
      const answer = globalThis.__dialogAnswers.box.shift() ?? { response: 2 };
      globalThis.__dialogLog.push({ type: 'box', message: options.message, at: Date.now() });
      await new Promise((resolve) => setTimeout(resolve, answer.delay || 0));
      return { response: answer.response };
    };
    dialog.showOpenDialog = async () => {
      const filePath = globalThis.__dialogAnswers.open.shift();
      globalThis.__dialogLog.push({ type: 'open', filePath });
      return filePath ? { canceled: false, filePaths: [filePath] } : { canceled: true, filePaths: [] };
    };
    dialog.showSaveDialog = async () => {
      const filePath = globalThis.__dialogAnswers.save.shift();
      globalThis.__dialogLog.push({ type: 'save', filePath });
      return filePath ? { canceled: false, filePath } : { canceled: true };
    };
  });

  return {
    app,
    page,
    waitForExit,
    /** Queues the answer for the next native dialog of `kind`: 'box' | 'open' | 'save'. */
    answer: (kind, value) => app.evaluate((_electron, [k, v]) => globalThis.__dialogAnswers[k].push(v), [kind, value]),
    dialogLog: () => app.evaluate(() => globalThis.__dialogLog),
    clearDialogLog: () => app.evaluate(() => { globalThis.__dialogLog = []; }),
    tabLabels: () => page.$$eval('.tab-label', (labels) => labels.map((label) => label.textContent)),
    /** Waits until the tab strip shows exactly `labels`. */
    waitForTabs: (labels, timeout = 5000) => page.waitForFunction(
      (expected) => JSON.stringify([...document.querySelectorAll('.tab-label')].map((label) => label.textContent)) === expected,
      JSON.stringify(labels),
      { timeout },
    ),
    windowCount: () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0),
    /** Clicks the window's close button equivalent. */
    closeWindow: () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close()).catch(() => {}),
    /** Replaces the raw editor text, as if typed, and waits for the tree to sync. */
    async setRawJson(value) {
      await page.click('#raw-editor');
      await page.fill('#raw-editor', JSON.stringify(value, null, 2));
      await sleep(200); // the tree re-renders 100 ms after typing stops
    },
    async screenshot(name) {
      fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
      await page.screenshot({ path: path.join(ARTIFACTS_DIR, `${name}.png`) }).catch(() => {});
    },
    /**
     * Force-stops the app and all its helper processes. A graceful close would raise the
     * unsaved-changes prompt, which the stub answers with Cancel, so the app would never exit.
     */
    async close() {
      for (const pid of [mainPid, launcherPid]) {
        try {
          if (process.platform === 'win32') {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
          } else {
            process.kill(pid, 'SIGKILL');
          }
        } catch {
          // Already gone.
        }
      }
      await waitForExit(5000);
    },
  };
}

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

module.exports = { launchApp, makeWorkDir, readJson, sleep };
