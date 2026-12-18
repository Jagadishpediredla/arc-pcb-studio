#!/usr/bin/env node
/**
 * sync-from-arc-ide.mjs — One-Command Update Mechanism for ARC Circuit Standalone
 *
 * Syncs the latest 3D rendering, PCB placement engine, FastRoute autorouter,
 * schematic engine, pure-Rust ERC/DRC, and shared frontend modules from `arc-ide`
 * into `./vendor/arc-ide` WITHOUT modifying `arc-ide`, then automatically re-applies
 * ARC Circuit's standalone UI & PCB-grid patches.
 *
 * Usage:
 *   npm run sync:arc-ide                          # Sync from sibling ../arc-ide
 *   npm run sync:arc-ide -- --source C:\work\arc-ide
 *   npm run sync:arc-ide -- --from-git            # Shallow-clone latest master from GitHub
 *   npm run sync:arc-ide -- --dry-run             # Preview without writing
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const VENDOR_ROOT = path.resolve(STUDIO_ROOT, 'vendor/arc-ide');

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const getArgValue = (name) => {
  const idx = argv.indexOf(name);
  return idx >= 0 && argv[idx + 1] ? argv[idx + 1] : null;
};

const DRY_RUN = hasFlag('--dry-run');
const FROM_GIT = hasFlag('--from-git');
const GIT_URL =
  getArgValue('--git-url') ||
  process.env.ARC_IDE_GIT_URL ||
  'https://github.com/Jagadishpediredla/ard-ide.git';
const GIT_BRANCH = getArgValue('--branch') || 'master';

let tempCloneDir = null;
let sourceDir =
  getArgValue('--source') ||
  process.env.ARC_IDE_PATH ||
  path.resolve(STUDIO_ROOT, '../arc-ide');

function runCmd(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    ...opts,
  });
}

function readGitHead(dir) {
  try {
    const sha = runCmd('git', ['-C', dir, 'rev-parse', '--short', 'HEAD'], { capture: true }).trim();
    const msg = runCmd('git', ['-C', dir, 'log', '-1', '--pretty=%s'], { capture: true }).trim();
    return { sha, msg };
  } catch {
    return { sha: 'unknown', msg: '' };
  }
}

try {
  if (FROM_GIT) {
    tempCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-ide-sync-'));
    console.log(`Cloning latest ${GIT_BRANCH} from ${GIT_URL} (shallow blobless)...`);
    runCmd('git', [
      'clone',
      '--depth',
      '1',
      '--filter=blob:none',
      '--single-branch',
      '--branch',
      GIT_BRANCH,
      GIT_URL,
      tempCloneDir,
    ]);
    sourceDir = tempCloneDir;
  }

  sourceDir = path.resolve(sourceDir);
  if (!fs.existsSync(sourceDir)) {
    console.error(`ERROR: arc-ide source directory not found: ${sourceDir}`);
    console.error('Pass --source <path>, set ARC_IDE_PATH, or run with --from-git.');
    process.exit(1);
  }

  const head = readGitHead(sourceDir);
  console.log(`\n=== ARC Circuit <- arc-ide Sync ===`);
  console.log(`Source: ${sourceDir}`);
  console.log(`Commit: ${head.sha} ${head.msg}`);

  // 1. Run vendoring + standalone path rewrite
  const vendorArgs = [path.join(__dirname, 'vendor-standalone.mjs'), '--rewrite'];
  if (DRY_RUN) vendorArgs.push('--dry-run');
  runCmd(process.execPath, vendorArgs, {
    cwd: STUDIO_ROOT,
    env: { ...process.env, ARC_IDE_PATH: sourceDir },
  });

  if (!DRY_RUN) {
    // 2. Apply deterministic ARC Circuit standalone studio patches
    runCmd(process.execPath, [path.join(__dirname, 'apply-studio-patches.mjs')], {
      cwd: STUDIO_ROOT,
    });

    // 3. Write sync manifest so we always know the exact synced arc-ide commit
    const manifest = {
      syncedAt: new Date().toISOString(),
      sourceCommit: head.sha,
      sourceSummary: head.msg,
      sourceMode: FROM_GIT ? `git:${GIT_BRANCH}` : 'local',
    };
    fs.writeFileSync(
      path.join(VENDOR_ROOT, '.sync-manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
      'utf8'
    );
    console.log(`\nSync complete! Manifest saved to vendor/arc-ide/.sync-manifest.json`);
  }
} finally {
  if (tempCloneDir && fs.existsSync(tempCloneDir)) {
    fs.rmSync(tempCloneDir, { recursive: true, force: true });
  }
}
