import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR_NAME = 'warhammer-40k-companion';
const DEFAULT_SOURCE = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_ENTRIES = [
  'plugin.json',
  'hooks.json',
  'package.json',
  'LICENSE',
  'README.md',
  'assets',
  'scripts',
  'sidecars',
  'tests'
];

const EXCLUDED_NAMES = new Set(['.git', '.DS_Store', 'node_modules', '.tmp']);

export function parseArgs(argv = process.argv.slice(2)) {
  let targetDir = null;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      const value = arg === '--target' ? argv[++i] : arg.slice('--target='.length);
      if (!value || (arg === '--target' && value.startsWith('-'))) {
        throw new Error('Missing directory path for --target');
      }
      targetDir = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { targetDir, help };
}

export function resolveTargetDir(targetOverride, home = homedir()) {
  if (typeof targetOverride === 'string' && targetOverride.trim()) {
    const raw = targetOverride.trim();
    return isAbsolute(raw) ? raw : resolve(raw);
  }
  return join(home, '.gemini', 'config', 'plugins', PLUGIN_DIR_NAME);
}

export function installPlugin({ sourceDir = DEFAULT_SOURCE, targetDir, platform = process.platform } = {}) {
  const destination = resolveTargetDir(targetDir);
  mkdirSync(destination, { recursive: true });

  for (const entry of PACKAGE_ENTRIES) {
    const srcPath = join(sourceDir, entry);
    if (!existsSync(srcPath)) continue;
    const destPath = join(destination, entry);
    cpSync(srcPath, destPath, {
      recursive: true,
      force: true,
      filter: (p) => {
        const name = p.split(/[\\/]/).pop();
        return !EXCLUDED_NAMES.has(name);
      }
    });
  }

  // Configure hook runner for Windows vs. POSIX
  const hooksPath = join(destination, 'hooks.json');
  if (platform === 'win32' && existsSync(hooksPath)) {
    const hooksText = readFileSync(hooksPath, 'utf8');
    const updated = hooksText.replaceAll('./scripts/run-hook.sh', 'node ./scripts/hook-bridge.mjs');
    if (updated !== hooksText) {
      writeFileSync(hooksPath, updated, 'utf8');
    }
  } else {
    for (const shFile of ['run-hook.sh', 'install.sh']) {
      const shPath = join(destination, 'scripts', shFile);
      if (existsSync(shPath)) {
        try {
          chmodSync(shPath, 0o755);
        } catch {}
      }
    }
  }

  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { targetDir, help } = parseArgs();
    if (help) {
      console.log('Usage: node scripts/install.mjs [--target <plugin-install-dir>]');
      process.exit(0);
    }
    const installed = installPlugin({ targetDir });
    console.log(`Installed Warhammer 40K: Companion to ${installed}`);
    console.log('Restart Antigravity (or toggle the plugin off/on in Plugins) and open "40K Companion" from the side pane "+" menu.');
  } catch (err) {
    console.error(`Install failed: ${err.message}`);
    process.exit(1);
  }
}
