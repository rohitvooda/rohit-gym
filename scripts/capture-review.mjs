import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = process.argv[2] || path.join(rootDir, '.review', 'round-1');
const baseUrl = process.argv[3] || 'http://127.0.0.1:3001';

const CHROME_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

async function findBrowser() {
  for (const p of CHROME_PATHS) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // continue
    }
  }
  throw new Error('Neither Chrome nor Edge found');
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

async function waitForDevTools(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await getJson(`http://127.0.0.1:${port}/json/list`);
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Timed out waiting for Chrome DevTools endpoint');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
  }
  async open() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'JS eval error');
    }
    return res.result?.value;
  }
  close() {
    this.ws.close();
  }
}

async function captureSet(cdp, label, width, height, mobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await cdp.send('Page.navigate', { url: baseUrl });
  await new Promise((r) => setTimeout(r, 1200));

  // Wait for loader curtain to dismiss (up to 12s)
  for (let i = 0; i < 48; i++) {
    const ready = await cdp.eval(`!document.body.classList.contains('is-loading') && Boolean(window.__HARSHA_DEBUG__)`);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 650));

  const stops = [
    { name: '01-door', sel: '#stop-door' },
    { name: '02-steel', sel: '#stop-steel' },
    { name: '03-rack-prog1', sel: '.rack-beat[data-program="0"]' },
    { name: '03-rack-prog2', sel: '.rack-beat[data-program="1"]' },
    { name: '03-rack-timings', sel: '.rack-beat[data-program="3"]' },
    { name: '04-fire', sel: '#stop-fire' },
    { name: '05-lift', sel: '#stop-lift' },
  ];

  const stats = await cdp.eval(`window.__HARSHA_DEBUG__?.getSceneStats?.()`);
  console.log(`[${label}] stats:`, JSON.stringify(stats));

  for (const s of stops) {
    const p = await cdp.eval(`window.__HARSHA_DEBUG__.jumpToSelector('${s.sel}')`);
    await new Promise((r) => setTimeout(r, 420));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(outDir, `${label}-${s.name}.png`);
    await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
    console.log(`saved ${file} (p=${Number(p).toFixed(2)})`);
  }
}

async function captureAdmin(cdp) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Page.navigate', { url: `${baseUrl}/admin.html` });
  await new Promise((r) => setTimeout(r, 900));
  await cdp.eval(`
    (() => {
      const inp = document.getElementById('passcode-input');
      const btn = document.querySelector('#login-form button[type="submit"]');
      if (inp && btn) {
        inp.value = 'rohit5am';
        btn.click();
      }
    })();
  `);
  for (let i = 0; i < 20; i++) {
    const ok = await cdp.eval(`document.getElementById('dashboard-view')?.hidden === false`);
    if (ok) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 700));
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(outDir, `admin-dashboard.png`);
  await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
  console.log(`saved ${file}`);
}

async function main() {
  await fs.mkdir(outDir, { recursive: true });
  const browserPath = await findBrowser();
  const port = 9445;
  const userDataDir = path.join(process.env.TEMP || outDir, `hg_review_${Date.now()}`);
  await fs.mkdir(userDataDir, { recursive: true });

  const proc = spawn(
    browserPath,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${userDataDir}`,
      '--use-gl=angle',
      '--use-angle=swiftshader-webgl',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  proc.stderr.on('data', (d) => {
    const s = String(d).trim();
    if (s) console.error('[browser]', s.slice(0, 240));
  });

  try {
    const wsUrl = await waitForDevTools(port);
    const cdp = new CDP(wsUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await captureSet(cdp, 'desktop', 1440, 900, false);
    await captureSet(cdp, 'mobile', 390, 844, true);
    await captureAdmin(cdp);

    cdp.close();
  } finally {
    proc.kill();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
