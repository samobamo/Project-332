const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const sourceFiles = [
  'main.js',
  'preload.js',
  'renderer/app.js',
  'renderer/editor.js',
  'renderer/json-error.js',
  'renderer/json-highlight.js',
  'renderer/schema.js',
  'renderer/value-hints.js'
];

test('all JavaScript entry points pass syntax validation', () => {
  for (const sourceFile of sourceFiles) {
    execFileSync(process.execPath, ['--check', path.join(projectRoot, sourceFile)], {
      cwd: projectRoot,
      stdio: 'pipe'
    });
  }
});
