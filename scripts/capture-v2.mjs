import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const outDir = path.resolve('.review', 'v2');
await fs.mkdir(outDir, { recursive: true });
const userDataDir = path.join(process.env.TEMP || outDir, `hg_v2_${Date.now()}`);

const proc = spawn(
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ['--headless=new', '--remote-debugging-port=9447', `--user-data-dir=${userDataDir}`, '--no-sandbox', 'about:blank'],
  { stdio: 'ignore' }
);

try {
  let wsUrl = '';
  for (let i = 0; i < 30; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:9447/json/list')).json();
      wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl || '';
      if (wsUrl) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m.result);
      pending.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id;
      pending.set(i, resolve);
      ws.send(JSON.stringify({ id: i, method, params }));
    });

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: 'http://127.0.0.1:3001/admin.html' });
  await new Promise((r) => setTimeout(r, 900));
  await send('Runtime.evaluate', {
    expression: `document.getElementById('passcode-input').value = 'rohit2005'; document.querySelector('#login-form button[type="submit"]').click();`,
  });
  await new Promise((r) => setTimeout(r, 1500));
  await fs.writeFile(path.join(outDir, 'admin-members.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  await send('Runtime.evaluate', { expression: `document.querySelector('[data-tab="plans"]').click();` });
  await new Promise((r) => setTimeout(r, 500));
  await fs.writeFile(path.join(outDir, 'admin-settings.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  await send('Page.navigate', { url: 'http://127.0.0.1:3001/transformations.html' });
  await new Promise((r) => setTimeout(r, 900));
  await fs.writeFile(path.join(outDir, 'transformations.png'), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));

  ws.close();
  console.log('Captured v2 screenshots!');
} finally {
  proc.kill();
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}
