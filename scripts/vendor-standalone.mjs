#!/usr/bin/env node
/**
 * ARC Circuit — Standalone Shipping Vendor Script
 *
 * During active development, `arc-pcb-studio` live-links `../arc-ide` so every
 * improvement in `arc-ide` flows in automatically. When shipping ARC Circuit as
 * a 100% self-contained standalone repository/installer, run:
 *
 *   npm run vendor:standalone           # Copy exact required files into ./vendor/arc-ide
 *   npm run vendor:standalone:rewrite   # Copy + switch Cargo/lib.rs/tsconfig/tailwind to ./vendor/arc-ide
 *   npm run vendor:standalone:restore   # Switch paths back to live ../arc-ide for dev
 *   node scripts/vendor-standalone.mjs --dry-run
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');
const ARC_IDE_ROOT = path.resolve(STUDIO_ROOT, process.env.ARC_IDE_PATH || '../arc-ide');
const VENDOR_ROOT = path.resolve(STUDIO_ROOT, 'vendor/arc-ide');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const REWRITE = args.has('--rewrite');
const RESTORE = args.has('--restore');

const RESOLVE_EXTS = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
];

const EXTRA_ASSET_DIRS = [
  'docs/pico_pcb',
  'docs/pico_schematic',
];

const RUST_COPY_ITEMS = [
  'src-tauri/src/ecad',
  'src-tauri/src/pcb',
  'src-tauri/src/artifact_commands.rs',
  'src-tauri/src/project_memory',
  'src-tauri/src/app_migrations.rs',
  'src-tauri/src/cdp_bridge.rs',
  'src-tauri/resources/ecad/pcbnew_worker.py',
  'src-tauri/resources/ecad/pcbnew_interop.py',
  'src-tauri/resources/ecad/pcbnew_layout_helpers.py',
  'src-tauri/resources/ecad/pcbnew_text_and_align.py',
  'src-tauri/resources/ecad/kicad_pcb_ast.py',
  'src-tauri/resources/ecad/pcb_script_sdk.py',
  'src-tauri/crates/fr-dsn',
  'src-tauri/crates/fr-engine',
  'src-tauri/crates/fr-geom',
  'src-tauri/crates/fr-io',
  'src-tauri/crates/fr-jcompat',
  'src-tauri/crates/fr-settings',
  'src-tauri/crates/kisi-board',
  'src-tauri/crates/kisi-sparse',
  'src-tauri/crates/kisi-pi',
];

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target' || entry.name === '.git' || entry.name === 'vendor') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function resolveFile(baseDir, spec) {
  const cleanSpec = spec.split('?')[0].split('#')[0];
  const candidate = path.resolve(baseDir, cleanSpec);
  for (const ext of RESOLVE_EXTS) {
    const p = candidate + ext;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

function extractSpecifiers(content, ext) {
  const specs = new Set();
  if (ext === '.css') {
    for (const m of content.matchAll(/@import\s+(?:url\()?['"]([^'"]+)['"]\)?/g)) {
      specs.add(m[1]);
    }
    return [...specs];
  }
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /(?:^|[;\r\n])\s*import\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) {
      if (m[1]) specs.add(m[1]);
    }
  }
  return [...specs];
}

function collectArcIdeFrontendClosure() {
  const arcSrcRoot = path.join(ARC_IDE_ROOT, 'src');
  const queue = [];
  const visited = new Set();

  // Seed from all studio src files
  for (const file of walkFiles(path.join(STUDIO_ROOT, 'src'))) {
    const ext = path.extname(file);
    if (!['.ts', '.tsx', '.js', '.jsx', '.css'].includes(ext)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const spec of extractSpecifiers(text, ext)) {
      if (spec.startsWith('@arc-ide/') || spec.startsWith('@arc-ide-direct/')) {
        const sub = spec.replace(/^@arc-ide(?:-direct)?\//, '');
        const resolved = resolveFile(arcSrcRoot, sub);
        if (resolved) queue.push(resolved);
      }
    }
  }

  // BFS transitive closure inside arc-ide/src
  while (queue.length > 0) {
    const file = queue.pop();
    if (visited.has(file) || !file.startsWith(arcSrcRoot)) continue;
    visited.add(file);

    const ext = path.extname(file);
    if (!['.ts', '.tsx', '.js', '.jsx', '.css'].includes(ext)) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const spec of extractSpecifiers(text, ext)) {
      if (spec.startsWith('.')) {
        const resolved = resolveFile(path.dirname(file), spec);
        if (resolved && resolved.startsWith(arcSrcRoot) && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }
  }

  return [...visited].sort();
}

function copyFileEnsureDir(src, dst) {
  if (DRY_RUN) return fs.statSync(src).size;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return fs.statSync(src).size;
}

function copyTree(src, dst) {
  let files = 0;
  let bytes = 0;
  if (!fs.existsSync(src)) return { files, bytes };
  const stat = fs.statSync(src);
  if (stat.isFile()) {
    bytes += copyFileEnsureDir(src, dst);
    return { files: 1, bytes };
  }
  for (const f of walkFiles(src)) {
    const rel = path.relative(src, f);
    bytes += copyFileEnsureDir(f, path.join(dst, rel));
    files++;
  }
  return { files, bytes };
}

function rewritePaths(toVendored) {
  const pairs = [
    {
      file: path.join(STUDIO_ROOT, 'src-tauri/Cargo.toml'),
      live: '../../arc-ide/src-tauri/crates/',
      vendored: '../vendor/arc-ide/src-tauri/crates/',
    },
    {
      file: path.join(STUDIO_ROOT, 'src-tauri/src/lib.rs'),
      live: '../../../arc-ide/src-tauri/src/',
      vendored: '../../vendor/arc-ide/src-tauri/src/',
    },
    {
      file: path.join(STUDIO_ROOT, 'tsconfig.json'),
      live: '../arc-ide/src/*',
      vendored: './vendor/arc-ide/src/*',
    },
    {
      file: path.join(STUDIO_ROOT, 'tailwind.config.js'),
      live: '../arc-ide/src/',
      vendored: './vendor/arc-ide/src/',
    },
  ];

  for (const { file, live, vendored } of pairs) {
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const after = toVendored
      ? before.split(live).join(vendored)
      : before.split(vendored).join(live);
    if (after !== before && !DRY_RUN) {
      fs.writeFileSync(file, after, 'utf8');
    }
    console.log(`  [${toVendored ? 'REWRITE' : 'RESTORE'}] ${path.relative(STUDIO_ROOT, file)}`);
  }
}

if (RESTORE) {
  console.log('Restoring ARC Circuit paths to live-linked ../arc-ide ...');
  rewritePaths(false);
  const marker = path.join(VENDOR_ROOT, '.standalone-rewritten');
  if (fs.existsSync(marker)) fs.rmSync(marker, { force: true });
  console.log('Done.');
  process.exit(0);
}

if (!fs.existsSync(ARC_IDE_ROOT)) {
  console.error(`ERROR: Could not locate sibling arc-ide at: ${ARC_IDE_ROOT}`);
  console.error('Set ARC_IDE_PATH=/path/to/arc-ide or clone arc-ide alongside arc-pcb-studio.');
  process.exit(1);
}

console.log(`ARC Circuit Standalone Vendor (${DRY_RUN ? 'DRY RUN' : 'COPY'})`);
console.log(`  Source: ${ARC_IDE_ROOT}`);
console.log(`  Target: ${VENDOR_ROOT}`);

if (!DRY_RUN && fs.existsSync(VENDOR_ROOT)) {
  fs.rmSync(VENDOR_ROOT, { recursive: true, force: true });
}

const frontendFiles = collectArcIdeFrontendClosure();
let totalBytes = 0;
let totalFiles = 0;

for (const absFile of frontendFiles) {
  const rel = path.relative(ARC_IDE_ROOT, absFile);
  totalBytes += copyFileEnsureDir(absFile, path.join(VENDOR_ROOT, rel));
  totalFiles++;
}

const pubStats = copyTree(path.join(ARC_IDE_ROOT, 'public'), path.join(VENDOR_ROOT, 'public'));
totalFiles += pubStats.files;
totalBytes += pubStats.bytes;

for (const relDocDir of EXTRA_ASSET_DIRS) {
  const st = copyTree(path.join(ARC_IDE_ROOT, relDocDir), path.join(VENDOR_ROOT, relDocDir));
  totalFiles += st.files;
  totalBytes += st.bytes;
}

let rustFiles = 0;
for (const relItem of RUST_COPY_ITEMS) {
  const st = copyTree(path.join(ARC_IDE_ROOT, relItem), path.join(VENDOR_ROOT, relItem));
  rustFiles += st.files;
  totalFiles += st.files;
  totalBytes += st.bytes;
}

// Also mirror Python PCB workers into src-tauri/resources/ecad so CARGO_MANIFEST_DIR & Tauri resources resolve them directly
const PY_WORKER_ITEMS = [
  'src-tauri/resources/ecad/pcbnew_worker.py',
  'src-tauri/resources/ecad/pcbnew_interop.py',
  'src-tauri/resources/ecad/pcbnew_layout_helpers.py',
  'src-tauri/resources/ecad/pcbnew_text_and_align.py',
  'src-tauri/resources/ecad/kicad_pcb_ast.py',
  'src-tauri/resources/ecad/pcb_script_sdk.py',
];
for (const relPy of PY_WORKER_ITEMS) {
  const srcPy = path.join(ARC_IDE_ROOT, relPy);
  const dstPy = path.join(STUDIO_ROOT, relPy);
  if (fs.existsSync(srcPy)) {
    copyFileEnsureDir(srcPy, dstPy);
  }
}

if (REWRITE) {
  console.log('Rewriting project paths to use ./vendor/arc-ide ...');
  rewritePaths(true);
  if (!DRY_RUN) {
    fs.mkdirSync(VENDOR_ROOT, { recursive: true });
    fs.writeFileSync(path.join(VENDOR_ROOT, '.standalone-rewritten'), '1\n', 'utf8');
  }
}

console.log(
  `Complete: ${frontendFiles.length} frontend files, ${pubStats.files} public assets, ${rustFiles} Rust files (${totalFiles} total, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB).`
);
