#!/usr/bin/env node
/**
 * Builds the Windows installer and uploads it to a draft GitHub release.
 *
 *   npm run release            check, create the draft, build, upload, verify
 *   npm run release -- --check only verify the existing draft against dist/
 *
 * Needs GH_TOKEN (fine-grained token, Contents: Read and write on the repo).
 *
 * Why the draft is created first: electron-builder uploads files in parallel, and when no
 * release exists yet each upload creates its own, splitting the files across duplicate drafts.
 * With the draft already there, every upload goes into it.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const { owner, repo } = pkg.build.publish.find((target) => target.provider === 'github');
const version = pkg.version;
const tag = `v${version}`;
const installerName = pkg.build.nsis.artifactName.replace('${version}', version).replace('${ext}', 'exe');
const expectedAssets = [installerName, `${installerName}.blockmap`, 'latest.yml'];
const checkOnly = process.argv.includes('--check');

class ReleaseError extends Error {}

// Throws instead of calling process.exit(): exiting while a fetch connection is still
// closing crashes Node on Windows.
function fail(message) {
  throw new ReleaseError(message);
}

function step(message) {
  console.log(`• ${message}`);
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

async function github(method, urlPath, body) {
  const response = await fetch(`https://api.github.com/repos/${owner}/${repo}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'release-script',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) fail(`GitHub ${method} ${urlPath} failed: ${response.status} ${await response.text()}`);
  return response.status === 204 ? null : response.json();
}

async function releasesForTag() {
  const releases = await github('GET', '/releases?per_page=100');
  return releases.filter((release) => release.tag_name === tag);
}

function checkToken() {
  if (!process.env.GH_TOKEN) {
    fail('GH_TOKEN is not set. Set it in this terminal first, for example in PowerShell:\n'
      + "  $env:GH_TOKEN = [Environment]::GetEnvironmentVariable('GH_TOKEN', 'User')");
  }
}

function checkGitState() {
  if (git('status', '--porcelain')) fail('There are uncommitted changes. Commit them before releasing.');
  let unpushed;
  try {
    unpushed = Number(git('rev-list', '--count', '@{u}..HEAD'));
  } catch {
    fail('The current branch has no upstream on GitHub. Push it first: git push -u origin main');
  }
  if (unpushed > 0) fail(`${unpushed} commit(s) are not pushed yet. Run git push first.`);
}

async function findOrCreateDraft() {
  const existing = await releasesForTag();
  const published = existing.filter((release) => !release.draft);
  if (published.length > 0) {
    fail(`${tag} is already published. Raise "version" in package.json before releasing again.`);
  }
  if (existing.length > 1) {
    fail(`There are ${existing.length} drafts for ${tag}. Delete the extra ones on GitHub, then run this again.`);
  }
  if (existing.length === 1) {
    step(`Using the existing draft for ${tag}`);
    return existing[0];
  }
  step(`Creating draft release ${tag}`);
  return github('POST', '/releases', {
    tag_name: tag,
    name: version,
    target_commitish: git('rev-parse', 'HEAD'),
    draft: true,
  });
}

function build() {
  step('Building and uploading with electron-builder');
  fs.rmSync(DIST, { recursive: true, force: true });
  const cli = require.resolve('electron-builder/cli.js', { paths: [ROOT] });
  const result = spawnSync(process.execPath, [cli, '--win', '--publish', 'always'], { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) fail(`electron-builder exited with code ${result.status}.`);
}

async function verify() {
  step('Checking the release on GitHub');
  const releases = await releasesForTag();
  if (releases.length !== 1) fail(`Expected one release for ${tag}, found ${releases.length}. Check the Releases page.`);
  const [release] = releases;
  // A fresh build must land in a draft; --check may also look at an already published release.
  if (!release.draft && !checkOnly) fail(`${tag} was published while uploading; check it on GitHub.`);
  const kind = release.draft ? 'Draft' : 'Published release';

  const problems = [];
  for (const name of expectedAssets) {
    const asset = release.assets.find((item) => item.name === name);
    const localPath = path.join(DIST, name);
    if (!asset) {
      problems.push(`${name} is missing from the release`);
    } else if (asset.state !== 'uploaded') {
      problems.push(`${name} did not finish uploading (state: ${asset.state})`);
    } else if (!fs.existsSync(localPath)) {
      problems.push(`${name} is not in dist/, so it cannot be compared`);
    } else if (fs.statSync(localPath).size !== asset.size) {
      problems.push(`${name} size differs: GitHub ${asset.size}, local ${fs.statSync(localPath).size}`);
    }
  }
  const extra = release.assets.map((asset) => asset.name).filter((name) => !expectedAssets.includes(name));
  if (extra.length) problems.push(`unexpected files in the release: ${extra.join(', ')}`);

  const latest = fs.existsSync(path.join(DIST, 'latest.yml')) ? fs.readFileSync(path.join(DIST, 'latest.yml'), 'utf8') : '';
  if (!latest.includes(`version: ${version}`)) problems.push(`latest.yml does not say version ${version}`);
  if (!latest.includes(`path: ${installerName}`)) problems.push(`latest.yml does not point to ${installerName}`);

  if (problems.length) fail(`${kind} ${tag} is not ready:\n  - ${problems.join('\n  - ')}`);

  console.log(`\n✔ ${kind} ${tag} has all ${expectedAssets.length} files and they match dist/:`);
  for (const name of expectedAssets) console.log(`    ${name}`);
  if (release.draft) {
    console.log('\nNext: open the Releases page, edit the draft, add notes and click "Publish release":');
    console.log(`  https://github.com/${owner}/${repo}/releases`);
  }
}

(async () => {
  console.log(`Release ${tag} → github.com/${owner}/${repo}${checkOnly ? ' (check only)' : ''}\n`);
  checkToken();
  if (!checkOnly) {
    checkGitState();
    await findOrCreateDraft();
    build();
  }
  await verify();
})().catch((error) => {
  console.error(`\n✖ ${error instanceof ReleaseError ? error.message : error.stack}`);
  process.exitCode = 1;
});
