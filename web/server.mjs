// STS2 网页遥控端 —— 本地静态服务 + 反代
// 作用：把 http://127.0.0.1:8080 的 Mod 接口同源暴露给浏览器，绕开 CORS 与 Origin 校验。
// 运行：node server.mjs   （默认 8787，被占用自动 +1）
//
// 可选环境变量：
//   HOST=0.0.0.0        监听地址，默认 127.0.0.1（外网访问时才需要改）
//   TOKEN=xxx           访问令牌；不设时自动读同目录 token.txt（外网启动.ps1 会在那里生成）
//   PORT=8787           起始端口
//   NO_OPEN=1           不自动打开浏览器
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, execFile, execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import { extractExeIcons, resolveGameExe } from './exe-icon.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const BACKEND = { host: '127.0.0.1', port: 8080 };
const BASE_PORT = Number(process.env.PORT || 8787);
const LISTEN_HOST = process.env.HOST || '127.0.0.1';

// 令牌优先取环境变量，其次取 token.txt：对外监听时只要曾经设置过令牌，重启（哪怕是不带参数的启动脚本）也必须继续生效，不能退回“无密码”状态
function readTokenFile() {
  try {
    return fs.readFileSync(path.join(__dirname, 'token.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}
const TOKEN = (process.env.TOKEN || readTokenFile()).trim();

// 兜底：对外监听却没有任何令牌，等于把游戏控制权挂到公网，直接拒绝启动
if (!TOKEN && LISTEN_HOST !== '127.0.0.1' && LISTEN_HOST !== '::1') {
  console.error('拒绝启动：监听地址是 ' + LISTEN_HOST + ' 但没有设置 TOKEN。');
  console.error('请先运行 外网启动.ps1（会生成 token.txt），或显式设置 TOKEN 环境变量。');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};
const GZIP_EXT = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt']);
const gzipCache = new Map();
function acceptsGzip(req) {
  return /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
}

/* ---------- 访问令牌 ---------- */
function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

// 返回 true 表示已放行（可能已经写响应）
function gate(req, res, url) {
  if (!TOKEN) return true;

  const fromQuery = url.searchParams.get('t');
  const fromCookie = parseCookies(req).sts2_token;
  if (fromQuery === TOKEN) {
    // 令牌正确：种 cookie 并把 ?t= 从地址栏去掉，避免留在历史记录里。
    // 用相对地址 ./ 跳回，这样挂在子路径反代下也能回到原位置
    url.searchParams.delete('t');
    res.writeHead(302, {
      'set-cookie': `sts2_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`,
      location: './',
    });
    res.end();
    return false;
  }
  if (fromCookie === TOKEN) return true;

  res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!DOCTYPE html><meta charset="utf-8"><title>需要访问令牌</title>
<body style="background:#14161a;color:#e6e9ef;font:14px/1.6 -apple-system,'Segoe UI','Microsoft YaHei';padding:48px">
<h2>需要访问令牌</h2>
<p style="color:#8d97a8">这个遥控台对外开放时启用了令牌保护。请用带令牌的地址打开，例如：</p>
<pre style="background:#1c2027;border:1px solid #2f3642;padding:12px;border-radius:8px;color:#d8a13a">http://你的地址:${PORT_NOW}/?t=你的令牌</pre>
<p style="color:#8d97a8">打开成功后会把令牌存进 cookie，之后直接访问根地址即可。</p>
</body>`);
  return false;
}

let PORT_NOW = BASE_PORT;

/* ---------- 地址探测：可选地询问本机 5000 端口的上报服务，拿它记录的权威公网 IPv6 ---------- */
function detectAddrs() {
  const v4 = [];
  let v6 = '';
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) v4.push(a.address);
      else if (a.family === 'IPv6' && !a.internal && !a.address.startsWith('fe80') && !a.address.startsWith('fd')) {
        if (!v6) v6 = a.address;
      }
    }
  }
  return { v4, v6 };
}

// 可选：本机 5000 端口的地址上报服务 /api/findme?format=json 返回已上报的公网 IPv6，
// 比自己枚举网卡更可靠；没有该服务时自动退回枚举结果
function askIpv6Reporter() {
  return new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port: 5000, path: '/api/findme?format=json', timeout: 1200, agent: false }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try { resolve(JSON.parse(d).ipv6 || ''); } catch { resolve(''); }
      });
    });
    r.on('error', () => resolve(''));
    r.on('timeout', () => { r.destroy(); resolve(''); });
  });
}

function proxy(req, res, urlPath) {
  const target = urlPath.replace(/^\/api/, '') || '/';
  const body = [];
  req.on('data', (c) => body.push(c));
  req.on('end', () => {
    const payload = Buffer.concat(body);
    const headers = {
      'content-type': req.headers['content-type'] || 'application/json',
      accept: req.headers.accept || '*/*',
      host: `${BACKEND.host}:${BACKEND.port}`,
    };
    if (req.headers['if-none-match']) headers['if-none-match'] = req.headers['if-none-match'];
    if (payload.length) headers['content-length'] = String(payload.length);

    const up = http.request(
      { host: BACKEND.host, port: BACKEND.port, path: target, method: req.method, headers, agent: false },
      (upRes) => {
        const outHeaders = {
          'content-type': upRes.headers['content-type'] || 'application/json; charset=utf-8',
        };
        if (upRes.headers['cache-control']) outHeaders['cache-control'] = upRes.headers['cache-control'];
        else outHeaders['cache-control'] = 'no-store';
        if (upRes.headers['etag']) outHeaders['etag'] = upRes.headers['etag'];
        if (upRes.headers['x-sts2-cache']) outHeaders['x-sts2-cache'] = upRes.headers['x-sts2-cache'];
        if (upRes.headers['allow']) outHeaders['allow'] = upRes.headers['allow'];
        const ct = String(upRes.headers['content-type'] || '');
        const canGzip = req.method !== 'HEAD'
          && acceptsGzip(req)
          && upRes.statusCode === 200
          && !upRes.headers['content-encoding']
          && /\b(json|javascript|text|xml|svg)\b/i.test(ct)
          && !/event-stream/i.test(ct);
        if (canGzip) {
          outHeaders['content-encoding'] = 'gzip';
          outHeaders['vary'] = 'Accept-Encoding';
        }
        res.writeHead(upRes.statusCode || 502, outHeaders);
        res.flushHeaders();
        if (canGzip) upRes.pipe(zlib.createGzip()).pipe(res);
        else upRes.pipe(res);
      }
    );
    up.on('error', (e) => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: { message: `后端不可达：${e.message}` } }));
    });
    res.on('close', () => {
      if (!res.writableEnded) up.destroy();
    });
    if (payload.length) up.write(payload);
    up.end();
  });
}

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  const query = (rel.split('?')[1] || '');
  rel = decodeURIComponent(rel.split('?')[0]);
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  fs.stat(file, (statErr, st) => {
    fs.readFile(file, (err, data) => {
      if (err || statErr) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('404');
        return;
      }
      const headers = { 'content-type': MIME[ext] || 'application/octet-stream' };
      if (ext === '.html') headers['cache-control'] = 'no-cache';
      else if (/(?:^|&)v=/.test(query)) headers['cache-control'] = 'public, max-age=31536000, immutable';
      else if (ext === '.woff2' || ['.png', '.webp', '.jpg', '.jpeg', '.svg', '.ico'].includes(ext)) headers['cache-control'] = 'public, max-age=86400';
      else headers['cache-control'] = 'no-cache';
      let out = data;
      if (acceptsGzip(req) && GZIP_EXT.has(ext) && data.length > 512) {
        const key = `${file}:${st.mtimeMs}`;
        let gz = gzipCache.get(key);
        if (!gz) {
          gz = zlib.gzipSync(data, { level: 6 });
          if (gzipCache.size > 80) gzipCache.clear();
          gzipCache.set(key, gz);
        }
        out = gz;
        headers['content-encoding'] = 'gzip';
        headers['vary'] = 'Accept-Encoding';
      }
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : out);
    });
  });
}

function checkBackend() {
  return new Promise((resolve) => {
    const r = http.get({ host: BACKEND.host, port: BACKEND.port, path: '/health', timeout: 2500, agent: false }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          resolve({ up: true, info: j.data || j });
        } catch {
          resolve({ up: false });
        }
      });
    });
    r.on('error', () => resolve({ up: false }));
    r.on('timeout', () => { r.destroy(); resolve({ up: false }); });
  });
}

function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

const GAME_LAUNCH_URL = process.env.STS2_GAME_URL || 'steam://rungameid/2868840';

/* ---------- 网页图标：按需从本机游戏 exe 提取，不随公开仓库分发游戏素材 ---------- */
let gameExeResolved = { path: '', checkedAt: 0 };
const GAME_EXE_RETRY_MS = 60_000;
function findGameExe() {
  if (gameExeResolved.path) {
    try {
      if (fs.statSync(gameExeResolved.path).isFile()) return gameExeResolved.path;
    } catch { /* 路径失效时重新探测 */ }
    gameExeResolved = { path: '', checkedAt: 0 };
  }
  const now = Date.now();
  if (now - gameExeResolved.checkedAt < GAME_EXE_RETRY_MS) return '';
  gameExeResolved.checkedAt = now;
  const found = resolveGameExe(__dirname);
  if (found) gameExeResolved.path = found;
  return found;
}

let gameIconCache = { exePath: '', mtimeMs: 0, ico: null, png: null };
function getGameIconBuffer(kind) {
  const exePath = findGameExe();
  if (!exePath) return null;
  let stat;
  try { stat = fs.statSync(exePath); } catch { return null; }
  if (gameIconCache.exePath !== exePath || gameIconCache.mtimeMs !== stat.mtimeMs) {
    try {
      const { ico, png256 } = extractExeIcons(exePath);
      gameIconCache = { exePath, mtimeMs: stat.mtimeMs, ico, png: png256 };
    } catch (e) {
      console.warn('[favicon] 从游戏 exe 提取图标失败：', e.message);
      gameIconCache = { exePath, mtimeMs: stat.mtimeMs, ico: null, png: null };
    }
  }
  return kind === 'png' ? gameIconCache.png : gameIconCache.ico;
}

function serveGameIcon(req, res, kind) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }).end('405');
    return;
  }
  const fileName = kind === 'png' ? 'apple-touch-icon.png' : 'favicon.ico';
  let buf = getGameIconBuffer(kind);
  if (!buf) {
    // 找不到 exe 时回退本地生成好的静态图标（node tools/make_favicon.mjs）
    try { buf = fs.readFileSync(path.join(PUBLIC, fileName)); } catch { buf = null; }
  }
  if (!buf) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? undefined : '404');
    return;
  }
  res.writeHead(200, {
    'content-type': kind === 'png' ? 'image/png' : 'image/x-icon',
    'content-length': String(buf.length),
    'cache-control': 'public, max-age=86400',
  });
  res.end(req.method === 'HEAD' ? undefined : buf);
}

/* 直接调用 steam.exe -applaunch <appid>，避免走 steam:// URL 协议弹起 Steam 主窗口/启动中提示。
   找不到 Steam 或 URL 不是默认 rungameid 形式时，退回原来的 URL 协议启动。 */
function steamAppIdFromUrl(raw) {
  const m = /^steam:\/\/rungameid\/(\d+)/i.exec(String(raw || '').trim());
  return m ? m[1] : '';
}

function findSteamExe() {
  if (process.platform !== 'win32') return '';
  if (process.env.STS2_STEAM_EXE && fs.existsSync(process.env.STS2_STEAM_EXE)) return process.env.STS2_STEAM_EXE;
  const candidates = [];
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamExe'], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000,
    });
    const m = /SteamExe\s+REG_\w+\s+(.+)/i.exec(out);
    if (m) candidates.push(m[1].trim().replace(/\//g, '\\'));
  } catch { /* 注册表读取失败时走默认路径 */ }
  candidates.push(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Steam', 'steam.exe'));
  candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Steam', 'steam.exe'));
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

function isSteamRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq steam.exe', '/NH'], {
      encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000,
    });
    return /steam\.exe/i.test(out);
  } catch {
    return false;
  }
}

function requestOriginAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

let modInstallRunning = false;

/* 网页端一键安装 / 更新 Mod：调用 scripts/install-mod.ps1，读取 config.json 或环境变量里的 Mod 来源 */
function handleModInstall(req, res, url) {
  req.resume();
  if (url.pathname !== '/api/mod/install') return sendJson(res, 404, { ok: false, error: { message: '未知接口' } });
  if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: { message: '只支持 POST' } });
  if (!requestOriginAllowed(req)) return sendJson(res, 403, { ok: false, error: { message: '拒绝跨站请求' } });
  if (modInstallRunning) return sendJson(res, 409, { ok: false, error: { message: '已有安装任务正在进行，请稍候。' } });

  modInstallRunning = true;
  checkBackend().then((backend) => {
    if (backend.up) {
      modInstallRunning = false;
      sendJson(res, 409, { ok: false, error: { message: '游戏正在运行，请先关闭游戏再安装或更新 Mod。' } });
      return;
    }
    const script = path.join(__dirname, 'scripts', 'install-mod.ps1');
    if (!fs.existsSync(script)) {
      modInstallRunning = false;
      sendJson(res, 500, { ok: false, error: { message: '缺少 scripts/install-mod.ps1' } });
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Json'],
      { cwd: __dirname, env: process.env, timeout: 15 * 60 * 1000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        modInstallRunning = false;
        let parsed = null;
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const j = JSON.parse(lines[i]);
            if (j && typeof j === 'object') { parsed = j; break; }
          } catch { /* 继续向前找 JSON 行 */ }
        }
        if (parsed && parsed.ok) {
          sendJson(res, 200, { ok: true, data: parsed });
          return;
        }
        const detail = (parsed && parsed.error)
          || String(stderr || '').trim()
          || String(stdout || '').trim()
          || (err && err.message)
          || '安装失败';
        sendJson(res, 500, { ok: false, error: { message: detail } });
      }
    );
  }).catch((e) => {
    modInstallRunning = false;
    sendJson(res, 500, { ok: false, error: { message: `安装失败：${e.message}` } });
  });
}

async function handleGameControl(req, res, url) {
  const cmd = url.pathname.slice('/api/game/'.length);
  req.resume();
  if (cmd === 'status' && req.method === 'GET') {
    const backend = await checkBackend();
    sendJson(res, 200, {
      ok: true,
      data: backend.up
        ? { running: true, api_ready: true, status: 'running', pid: backend.info?.process_id, mod_version: backend.info?.mod_version, game_version: backend.info?.game_version }
        : { running: false, api_ready: false, status: 'stopped' },
    });
    return;
  }
  if (cmd === 'launch' && req.method === 'POST') {
    const backend = await checkBackend();
    if (backend.up) {
      sendJson(res, 200, { ok: true, data: { status: 'already_running', running: true, api_ready: true } });
      return;
    }
    const appId = steamAppIdFromUrl(GAME_LAUNCH_URL);
    const steamExe = appId ? findSteamExe() : '';
    if (steamExe) {
      // 优先走 launch-game.ps1：通过 WMI 在系统服务侧启动 Steam，避免游戏继承豆包/网关的 Job Object；
      // 若现有 Steam 处在 Job 中（例如曾由豆包内的 GSS 启动），脚本会先优雅退出空闲 Steam 再重新拉起。
      const launcher = path.join(__dirname, 'scripts', 'launch-game.ps1');
      if (fs.existsSync(launcher)) {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-SteamExe', steamExe, '-AppId', appId, '-Json'],
          { cwd: __dirname, timeout: 60 * 1000, maxBuffer: 1024 * 1024, windowsHide: true },
          (err, stdout, stderr) => {
            let parsed = null;
            const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
            for (let i = lines.length - 1; i >= 0; i--) {
              try {
                const j = JSON.parse(lines[i]);
                if (j && typeof j === 'object') { parsed = j; break; }
              } catch { /* 继续向前找 JSON 行 */ }
            }
            if (parsed && parsed.ok) {
              if (parsed.status === 'already_running') {
                sendJson(res, 200, { ok: true, data: { status: 'already_running', running: true, api_ready: false, pid: parsed.pid } });
              } else {
                sendJson(res, 200, {
                  ok: true,
                  data: {
                    status: parsed.status || 'launched',
                    steam_was_in_job: parsed.steam_was_in_job === true,
                    steam_restarted: parsed.steam_restarted === true,
                  },
                });
              }
              return;
            }
            const detail = (parsed && parsed.error)
              || String(stderr || '').trim()
              || String(stdout || '').trim()
              || (err && err.message)
              || '启动游戏失败';
            sendJson(res, 500, { ok: false, error: { message: detail } });
          }
        );
        return;
      }
      // 旧版兜底：没有 launch-game.ps1 时仍直接调用 steam.exe -applaunch
      const args = isSteamRunning() ? ['-applaunch', appId] : ['-silent', '-applaunch', appId];
      execFile(steamExe, args, { windowsHide: true }, (err) => {
        if (err) {
          sendJson(res, 500, { ok: false, error: { message: `启动游戏失败：${err.message}` } });
        } else {
          sendJson(res, 200, { ok: true, data: { status: 'launched' } });
        }
      });
      return;
    }
    const command = process.platform === 'win32'
      ? `start "" "${GAME_LAUNCH_URL}"`
      : `xdg-open "${GAME_LAUNCH_URL}"`;
    exec(command, { shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh' }, (err) => {
      if (err) {
        sendJson(res, 500, { ok: false, error: { message: `启动游戏失败：${err.message}` } });
      } else {
        sendJson(res, 200, { ok: true, data: { status: 'launched' } });
      }
    });
    return;
  }
  if (cmd === 'close' && req.method === 'POST') {
    const backend = await checkBackend();
    if (!backend.up) {
      sendJson(res, 200, { ok: true, data: { status: 'not_running', forced: false } });
      return;
    }
    const headers = { host: `${BACKEND.host}:${BACKEND.port}`, accept: 'application/json' };
    const up = http.request(
      { host: BACKEND.host, port: BACKEND.port, path: '/game/close', method: 'POST', headers, agent: false },
      (upRes) => {
        const chunks = [];
        upRes.on('data', (c) => chunks.push(c));
        upRes.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          res.writeHead(upRes.statusCode || 502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(text);
        });
      }
    );
    up.on('error', (e) => sendJson(res, 502, { ok: false, error: { message: `后端不可达：${e.message}` } }));
    up.end();
    return;
  }
  sendJson(res, 404, { ok: false, error: { message: '未知的游戏控制接口' } });
}

function start(port, attempt = 0) {
  PORT_NOW = port;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://placeholder');
    if (!gate(req, res, url)) return;
    if (url.pathname === '/favicon.ico') return serveGameIcon(req, res, 'ico');
    if (url.pathname === '/apple-touch-icon.png') return serveGameIcon(req, res, 'png');
    if (url.pathname.startsWith('/api/game/')) return handleGameControl(req, res, url);
    if (url.pathname === '/api/mod/install') return handleModInstall(req, res, url);
    const urlPath = url.pathname + (url.searchParams.toString() ? '?' + url.searchParams : '');
    if (url.pathname.startsWith('/api')) return proxy(req, res, urlPath);
    return serveStatic(req, res, url.pathname + url.search);
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && attempt < 10) return start(port + 1, attempt + 1);
    console.error('启动失败：', e.message);
    process.exit(1);
  });
  server.listen(port, LISTEN_HOST, async () => {
    const shown = LISTEN_HOST === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
    const url = `http://${shown}:${port}/`;
    const backend = await checkBackend();
    console.log('');
    console.log('  STS2 网页遥控端');
    console.log('  ---------------------------------------------');
    console.log(`  本机      ${url}`);
    console.log(`  监听      ${LISTEN_HOST}${TOKEN ? '   令牌 已启用' : ''}`);
    if (TOKEN) console.log(`  带令牌    ${url}?t=${TOKEN}`);
    if (LISTEN_HOST !== '127.0.0.1') {
      const { v4, v6 } = detectAddrs();
      v4.forEach((ip) => console.log(`  局域网    http://${ip}:${port}/`));
      const ipv6 = (await askIpv6Reporter()) || v6;
      if (ipv6) console.log(`  公网IPv6  http://[${ipv6}]:${port}/`);
    }
    console.log(`  后端      http://${BACKEND.host}:${BACKEND.port}`);
    if (backend.up) {
      console.log(`  状态      已连接  Mod ${backend.info.mod_version || '?'} / 游戏 ${backend.info.game_version || '?'}`);
    } else {
      console.log('  状态      未连接 —— 请确认游戏已带 Mod 启动（http://127.0.0.1:8080/health）');
    }
    console.log('  ---------------------------------------------');
    console.log('  按 Ctrl+C 停止');
    console.log('');
    if (!process.env.NO_OPEN) {
      // 带令牌启动时直接开带令牌的地址，省得看到 401 页再手动拼参数
      const openUrl = TOKEN ? `${url}?t=${encodeURIComponent(TOKEN)}` : url;
      exec(`start "" "${openUrl}"`, { shell: 'cmd.exe' });
    }
  });
}

start(BASE_PORT);
