// End-to-end tests: drive the real Electron app through open, save and close flows.
// Run with `npm run test:e2e`. Screenshots of failures land in e2e/artifacts/.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { launchApp, makeWorkDir, readJson, sleep } = require('./harness');

/** Launches a fresh app with its own profile and sample files; screenshots on failure. */
async function withApp(name, body) {
  const work = makeWorkDir();
  const files = { a: path.join(work, 'a.json'), b: path.join(work, 'b.json') };
  fs.writeFileSync(files.a, JSON.stringify({ name: 'demo', port: 8080 }, null, 2));
  fs.writeFileSync(files.b, JSON.stringify({ enabled: false }, null, 2));
  const profile = path.join(work, 'profile');
  const app = await launchApp(profile);
  try {
    await body(app, { files, profile });
  } catch (error) {
    await app.screenshot(name);
    throw error;
  } finally {
    await app.close();
    // Windows can hold file locks briefly after the app exits.
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function openFile(app, filePath, expectedTabs) {
  await app.answer('open', filePath);
  await app.page.click('#btn-open');
  await app.waitForTabs(expectedTabs);
}

/** Opens both sample files and leaves an unsaved edit in each tab; a.json ends up active. */
async function makeTwoUnsavedTabs(app, files) {
  await openFile(app, files.a, ['a.json']);
  await openFile(app, files.b, ['a.json', 'b.json']);
  await app.setRawJson({ enabled: true, edited: 'b' });
  await app.page.click('.tab:nth-child(1)');
  await app.page.waitForSelector('.tab.active:nth-child(1)');
  await app.setRawJson({ name: 'demo', port: 8080, edited: 'a' });
  await app.waitForTabs(['* a.json', '* b.json']);
}

test('open, edit and save a file', { timeout: 30000 }, async () => {
  await withApp('open-edit-save', async (app, { files }) => {
    await openFile(app, files.a, ['a.json']); // opens in the blank starting tab
    assert.match(await app.page.innerText('#tree-container'), /port/);

    await app.setRawJson({ name: 'demo', port: 9090 });
    await app.waitForTabs(['* a.json']); // edit marks the tab unsaved

    await app.page.keyboard.press('Control+s');
    await app.waitForTabs(['a.json']); // save clears the unsaved marker
    assert.equal(readJson(files.a).port, 9090, 'Ctrl+S writes the file');
  });
});

test('reloads a file changed by another program', { timeout: 30000 }, async () => {
  await withApp('external-change', async (app, { files }) => {
    await openFile(app, files.a, ['a.json']);
    fs.writeFileSync(files.a, JSON.stringify({ name: 'external' }, null, 2));
    await app.clearDialogLog();
    await app.answer('box', { response: 0 }); // Reload
    await app.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await app.page.waitForFunction(() => document.querySelector('#raw-editor').value.includes('external'), null, { timeout: 5000 });

    const prompts = (await app.dialogLog()).filter((entry) => entry.type === 'box');
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].message, /modified outside the editor/);
  });
});

test('new document and Save As', { timeout: 30000 }, async () => {
  await withApp('save-as', async (app, { files }) => {
    const target = path.join(path.dirname(files.a), 'created.json');
    await app.setRawJson({ created: true });
    await app.answer('save', target);
    await app.page.keyboard.press('Control+Shift+S');
    await app.waitForTabs(['created.json']);
    assert.equal(readJson(target).created, true);
  });
});

test('closing with unsaved changes: Cancel keeps the window open', { timeout: 30000 }, async () => {
  await withApp('close-cancel', async (app, { files }) => {
    await makeTwoUnsavedTabs(app, files);
    await app.clearDialogLog();
    await app.answer('box', { response: 2 }); // Cancel
    await app.closeWindow();
    await sleep(800);

    const prompts = (await app.dialogLog()).filter((entry) => entry.type === 'box');
    assert.equal(await app.windowCount(), 1, 'window stays open');
    assert.equal(prompts.length, 1, 'cancel stops after the first prompt');
    assert.match(prompts[0].message, /"a\.json"/, 'prompt names the file');
    assert.equal(readJson(files.a).edited, undefined, 'nothing saved');
  });
});

test('closing asks about every unsaved tab and waits for a slow answer', { timeout: 30000 }, async () => {
  await withApp('close-slow-answer', async (app, { files, profile }) => {
    await makeTwoUnsavedTabs(app, files);
    await app.clearDialogLog();
    await app.answer('box', { response: 0, delay: 6000 }); // a.json: Save, answered after 6 s
    await app.answer('box', { response: 1 }); // b.json: Don't Save

    const started = Date.now();
    await app.closeWindow();
    await sleep(1000);
    await app.closeWindow(); // second click while the prompt is open
    await sleep(4500);

    assert.equal(await app.windowCount(), 1, 'window still open 5.5 s after close (old code force-closed at 5 s)');
    assert.equal((await app.dialogLog()).filter((entry) => entry.type === 'box').length, 1,
      'second close click is ignored while the prompt is open');

    const exitedAt = await app.waitForExit(15000);
    assert.ok(exitedAt, 'app closes once every tab is answered');
    assert.ok(exitedAt - started >= 6000, 'app did not close before the slow answer');
    assert.equal(readJson(files.a).edited, 'a', 'Save writes a.json');
    assert.equal(readJson(files.b).edited, undefined, "Don't Save leaves b.json alone");
    assert.equal(fs.existsSync(path.join(profile, 'recovery.json')), false, 'clean close removes recovery data');
  });
});

test("closing with Don't Save for every tab", { timeout: 30000 }, async () => {
  await withApp('close-dont-save', async (app, { files }) => {
    await makeTwoUnsavedTabs(app, files);
    await app.answer('box', { response: 1 });
    await app.answer('box', { response: 1 });
    await app.closeWindow();

    assert.ok(await app.waitForExit(8000), 'app closes');
    assert.equal(readJson(files.a).edited, undefined);
    assert.equal(readJson(files.b).edited, undefined);
  });
});

test('update notice: Restart now asks about unsaved tabs before installing', { timeout: 30000 }, async () => {
  await withApp('update-restart', async (app, { files }) => {
    // The updater only runs in installed builds, so fake a finished download and record install requests.
    await app.app.evaluate(({ ipcMain, BrowserWindow }) => {
      globalThis.__installRequests = 0;
      ipcMain.on('update:install', () => { globalThis.__installRequests += 1; });
      BrowserWindow.getAllWindows()[0].webContents.send('update:ready', '9.9.9');
    });
    await app.page.waitForSelector('#update-notice:not([hidden])', { timeout: 5000 });
    assert.match(await app.page.innerText('#update-text'), /9\.9\.9/);
    const installRequests = () => app.app.evaluate(() => globalThis.__installRequests);

    await makeTwoUnsavedTabs(app, files);
    await app.answer('box', { response: 2 }); // Cancel
    await app.page.click('#btn-install-update');
    await sleep(500);
    assert.equal(await installRequests(), 0, 'Cancel stops the restart');

    await app.answer('box', { response: 0 }); // a.json: Save
    await app.answer('box', { response: 1 }); // b.json: Don't Save
    await app.page.click('#btn-install-update');
    const deadline = Date.now() + 5000;
    while ((await installRequests()) === 0 && Date.now() < deadline) await sleep(100);
    assert.equal(await installRequests(), 1, 'install starts once every tab is answered');
    assert.equal(readJson(files.a).edited, 'a', 'Save writes a.json first');
    assert.equal(readJson(files.b).edited, undefined, "Don't Save leaves b.json alone");
  });
});

test('a frozen window is still force-closed after about 5 s', { timeout: 30000 }, async () => {
  await withApp('close-frozen', async (app) => {
    await app.setRawJson({ unsaved: true });
    // Block the renderer so it cannot answer the close request.
    await app.page.evaluate(() => setTimeout(() => {
      const until = Date.now() + 20000;
      while (Date.now() < until);
    }, 0));
    await sleep(200);

    const started = Date.now();
    await app.closeWindow();
    const exitedAt = await app.waitForExit(15000);
    assert.ok(exitedAt, 'app exits');
    const seconds = (exitedAt - started) / 1000;
    assert.ok(seconds >= 4.5 && seconds < 8, `closed after ${seconds.toFixed(1)} s`);
  });
});
