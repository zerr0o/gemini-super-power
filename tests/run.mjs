// Runs tests/*.test.js against the real app, in a hidden Electron window with its own empty data folder.
// Usage: npm test            all tests
//        npm test -- retry   only the tests whose file or name contains "retry"
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(testDir).filter(name => name.endsWith('.test.js'));

// No Electron plugin here: the app must not open its own window or touch real projects.
const server = await createServer({
  configFile: false,
  root: path.dirname(testDir),
  cacheDir: 'node_modules/.vite-tests',
  logLevel: 'error',
  plugins: [vue(), tailwindcss()],
  server: { port: 5299, hmr: false, watch: null },
});
await server.listen();

const dataDir = mkdtempSync(path.join(tmpdir(), 'gemini-super-power-tests-'));
const child = spawn(electron, [path.join(testDir, 'host.cjs')], {
  stdio: ['ignore', 'inherit', 'ignore'],
  env: {
    ...process.env,
    TEST_URL: server.resolvedUrls.local[0],
    TEST_FILES: files.join(','),
    TEST_FILTER: process.argv.slice(2).join(' '),
    TEST_DATA: dataDir,
  },
});
child.on('exit', async code => {
  await server.close();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(code ?? 1);
});
