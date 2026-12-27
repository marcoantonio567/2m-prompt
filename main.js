// 2M Prompt — processo principal (Electron)
// Guarda os dados, abre terminais (node-pty) e lança o Claude Code / Codex.
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { spawn, execFile, execFileSync } = require('child_process');
const crypto = require('crypto');

let win = null;
if (process.env.PD_DATA_DIR) app.setPath('userData', process.env.PD_DATA_DIR);
const DATA_FILE = () => path.join(app.getPath('userData'), '2m-prompt-data.json');

// o app se chamava "Prompt Deck": se ainda não há dados com o nome novo, traz os antigos
function migrateOldData() {
  try {
    if (process.env.PD_DATA_DIR || fs.existsSync(DATA_FILE())) return;
    const old = path.join(app.getPath('appData'), 'Prompt Deck', 'prompt-deck-data.json');
    if (!fs.existsSync(old)) return;
    fs.mkdirSync(path.dirname(DATA_FILE()), { recursive: true });
    fs.copyFileSync(old, DATA_FILE());
  } catch {}
}

// ---------------------------------------------------------------- dados
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE(), 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e.code !== 'ENOENT') {
      // arquivo corrompido: guarda uma cópia antes de recomeçar
      try { fs.copyFileSync(DATA_FILE(), DATA_FILE() + '.corrompido-' + Date.now()); } catch {}
    }
    return null;
  }
}

function saveState(state) {
  const file = DATA_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  // mantém um backup da versão anterior
  if (fs.existsSync(file)) { try { fs.copyFileSync(file, file + '.bak'); } catch {} }
  fs.renameSync(tmp, file);
  return true;
}

// ---------------------------------------------------------------- binários
function which(name) {
  try {
    const out = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true });
    const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    // prefere .exe; depois .cmd
    return lines.find(l => l.toLowerCase().endsWith('.exe')) || lines[0] || null;
  } catch { return null; }
}

const detected = {};
function detectBins() {
  detected.claude = which('claude');
  detected.codex = which('codex');
  detected.pwsh = which('pwsh');
  detected.wt = which('wt');
  detected.git = which('git');
  detected.ssh = which('ssh') || (fs.existsSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'))
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : null);
  return detected;
}

// modelos do Codex e os esforços que cada um aceita: o próprio Codex guarda a lista em cache
ipcMain.handle('codex:models', () => {
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    const { models } = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8'));
    return models.filter(m => m.slug && m.visibility === 'list')
      .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
      .map(m => ({ id: m.slug, label: m.display_name || m.slug, efforts: (m.supported_reasoning_levels || []).map(l => l.effort).filter(Boolean) }));
  } catch { return []; }
});

function cleanEnv() {
  const env = { ...process.env };
  // variáveis que não devem vazar para as sessões filhas
  // se o app foi aberto de dentro de uma sessão do Claude Code, não herda o ambiente dela
  const fromClaude = !!(env.CLAUDECODE || env.CLAUDE_CODE_SESSION_ID);
  for (const k of Object.keys(env)) {
    if (/^CLAUDE_CODE_/.test(k) || ['CLAUDECODE', 'CLAUDE_PID', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE'].includes(k)) delete env[k];
  }
  if (fromClaude) { delete env.NO_COLOR; delete env.GIT_TERMINAL_PROMPT; }
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = '2MPrompt';
  return env;
}

// Monta o comando final. Se for .cmd/.bat precisa passar pelo cmd.exe.
function buildCommand(bin, args) {
  if (/\.(cmd|bat)$/i.test(bin)) return { file: 'cmd.exe', args: ['/d', '/s', '/c', bin, ...args] };
  return { file: bin, args };
}

// ---------------------------------------------------------------- PTY
// Os terminais rodam no pty-host.js, um processo separado. Fechar ou reiniciar o app
// não derruba as sessões: quando o app abre de novo, ele se reconecta e as abas voltam.
const HOST_FILE = path.join(__dirname, 'pty-host.js');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fileHash = (f) => { try { return crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 12); } catch { return ''; } };
const PIPE = () => '\\\\.\\pipe\\2m-prompt-pty-' + crypto.createHash('sha1')
  .update(app.getPath('userData').toLowerCase() + '|' + os.userInfo().username).digest('hex').slice(0, 12);

let host = null;            // { sock, pending, rid }
let hostStarting = null;
const liveIds = new Set();  // sessões vivas (para o aviso ao fechar)

function toWin(ch, ...a) { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); }

function connectPipe() {
  return new Promise((resolve, reject) => {
    const sock = net.connect(PIPE());
    sock.once('connect', () => { sock.removeAllListeners('error'); resolve(sock); });
    sock.once('error', reject);
  });
}

function attachHost(sock) {
  const h = { sock, pending: new Map(), rid: 0 };
  sock.setEncoding('utf8');
  let acc = '';
  sock.on('data', (chunk) => {
    acc += chunk;
    let i;
    while ((i = acc.indexOf('\n')) >= 0) {
      const line = acc.slice(0, i); acc = acc.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.rid != null) {
        const p = h.pending.get(m.rid);
        if (p) { h.pending.delete(m.rid); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); }
      } else if (m.ev === 'data') {
        if (fila) fila.aoDados(m.id, m.d);
        if (!filaTeste(m.id)) toWin('pty:data', m.id, m.d, m.off); // saída dos testes da fila vai só para o log
      }
      else if (m.ev === 'exit') { liveIds.delete(m.id); if (fila) fila.aoSair(m.id, m.code); toWin('pty:exit', m.id, m.code); }
    }
  });
  const lost = () => {
    if (host !== h) return;
    host = null;
    for (const p of h.pending.values()) p.reject(new Error('O processo dos terminais foi encerrado.'));
    h.pending.clear();
    for (const id of liveIds) { if (fila) fila.aoSair(id, -1); toWin('pty:exit', id, -1); }
    liveIds.clear();
  };
  sock.on('close', lost);
  sock.on('error', lost);
  return h;
}

function hostReq(cmd, payload = {}) {
  if (!host) return Promise.reject(new Error('Processo dos terminais não está conectado.'));
  const rid = ++host.rid;
  return new Promise((resolve, reject) => {
    host.pending.set(rid, { resolve, reject });
    host.sock.write(JSON.stringify({ rid, cmd, ...payload }) + '\n');
  });
}
function hostSend(cmd, payload = {}) { if (host) host.sock.write(JSON.stringify({ cmd, ...payload }) + '\n'); }

// Inicia o pty-host.js totalmente separado do app. Pelo Start-Process (PowerShell) ele não herda
// nada aberto do app (portas, arquivos) e sobrevive quando o app fecha ou reinicia.
function spawnHost(viaShell) {
  const args = [HOST_FILE, PIPE(), fileHash(HOST_FILE)];
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  if (!viaShell) {
    spawn(process.execPath, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: __dirname, env }).unref();
    return;
  }
  const q = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const script = `Start-Process -FilePath ${q(process.execPath)} -ArgumentList ${q(args.map(a => `"${a}"`).join(' '))} -WindowStyle Hidden -WorkingDirectory ${q(__dirname)}`;
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  try {
    spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { stdio: 'ignore', windowsHide: true, env }).unref(); // sem "detached": o PowerShell precisa de console (oculto)
  } catch { spawnHost(false); }
}

async function startHost(allowUpgrade = true) {
  let sock = null;
  try { sock = await connectPipe(); }
  catch {
    spawnHost(true);
    for (let i = 0; i < 80 && !sock; i++) { await sleep(100); try { sock = await connectPipe(); } catch {} }
    if (!sock) { // plano B: inicia direto
      spawnHost(false);
      for (let i = 0; i < 60 && !sock; i++) { await sleep(100); try { sock = await connectPipe(); } catch {} }
    }
    if (!sock) throw new Error('Não consegui iniciar o processo dos terminais.');
  }
  host = attachHost(sock);
  const hello = await hostReq('hello');
  // o pty-host.js mudou e não há nada rodando: troca pela versão nova
  if (allowUpgrade && hello.version !== fileHash(HOST_FILE) && hello.alive === 0) {
    await hostReq('shutdown').catch(() => {});
    host = null;
    await sleep(500);
    return startHost(false);
  }
  return host;
}
async function ensureHost() {
  if (host) return host;
  if (!hostStarting) hostStarting = startHost().finally(() => { hostStarting = null; });
  return hostStarting;
}

ipcMain.handle('pty:create', async (_e, opts) => {
  const { cwd, bin, args = [], cols = 120, rows = 30, meta = {} } = opts;
  if (!bin) throw new Error('Executável não encontrado. Configure o caminho em ⚙ Configurações.');
  if (cwd && !fs.existsSync(cwd)) throw new Error('A pasta do projeto não existe: ' + cwd);
  const cmd = buildCommand(bin, args);
  await ensureHost();
  const r = await hostReq('create', { file: cmd.file, args: cmd.args, cwd: cwd || os.homedir(), env: cleanEnv(), cols, rows, meta });
  liveIds.add(r.id);
  return r;
});
ipcMain.handle('pty:list', async () => {
  await ensureHost();
  const list = await hostReq('list');
  for (const s of list) if (s.alive) liveIds.add(s.id);
  return list;
});
ipcMain.on('pty:write', (_e, id, data) => hostSend('write', { id, data }));
ipcMain.on('pty:resize', (_e, id, cols, rows) => hostSend('resize', { id, cols, rows }));
ipcMain.on('pty:meta', (_e, id, meta) => hostSend('meta', { id, meta }));
ipcMain.on('pty:kill', (_e, id) => { liveIds.delete(id); hostSend('kill', { id }); });

// ---------------------------------------------------------------- reiniciar / atualização do código do app
// arquivos que só valem depois de reiniciar o app (mcp-server.js e launcher.js já valem na próxima sessão)
const CODE_FILES = ['main.js', 'preload.js', 'pty-host.js', 'renderer/index.html', 'renderer/asking.js', 'renderer/models.js', 'renderer/app.js', 'renderer/styles.css',
  'renderer/fila.js', 'fila/estados.js', 'fila/store.js', 'fila/bloqueios.js', 'fila/worktree.js', 'fila/orquestrador.js', 'fila/integracao.js'];
const codeHashes = {};
for (const f of CODE_FILES) codeHashes[f] = fileHash(path.join(__dirname, f));
const changedCode = () => CODE_FILES.filter(f => fileHash(path.join(__dirname, f)) !== codeHashes[f]);

function watchCode() {
  let t;
  try {
    fs.watch(__dirname, { recursive: true }, (_ev, name) => {
      if (!name || !CODE_FILES.includes(String(name).replace(/\\/g, '/'))) return;
      clearTimeout(t);
      t = setTimeout(() => toWin('app:codeChanged', changedCode()), 1000);
    });
  } catch {}
}
ipcMain.handle('app:codeStatus', () => changedCode());
ipcMain.handle('app:selfInfo', () => ({ path: __dirname }));

// Agentes do Claude Code rodando em segundo plano, pelo histórico em ~/.claude/projects/<pasta>/.
// Cada subagente tem subagents/agent-<id>.meta.json, que ganha "finished": true quando ele acaba.
// detect: descobre a conversa pelo histórico gravado por último (a sessão acabou de parar de escrever);
// senão usa a conversa já conhecida (sid).
const STALE_AGENT_MS = 30 * 60 * 1000; // sem escrever nada há tanto tempo: agente órfão (sessão fechada no meio)
ipcMain.handle('claude:bgAgents', (_e, cwd, sid, detect) => {
  const dir = path.join(os.homedir(), '.claude', 'projects', String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-'));
  const now = Date.now();
  try {
    if (detect || !sid) {
      let best = null, bt = 0;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        const t = fs.statSync(path.join(dir, f)).mtimeMs;
        if (t > bt) { bt = t; best = f.slice(0, -6); }
      }
      if (best && (!sid || now - bt < 20000)) sid = best;
    }
  } catch { return { sid: sid || null, running: [] }; }
  if (!sid) return { sid: null, running: [] };
  const running = [];
  const sub = path.join(dir, sid, 'subagents');
  let files = [];
  try { files = fs.readdirSync(sub); } catch {}
  for (const f of files) {
    const m = /^agent-(.+)\.meta\.json$/.exec(f);
    if (!m) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(sub, f), 'utf8'));
      if (meta.finished === true) continue;
      let t = 0;
      for (const x of [f, `agent-${m[1]}.jsonl`]) { try { t = Math.max(t, fs.statSync(path.join(sub, x)).mtimeMs); } catch {} }
      if (now - t > STALE_AGENT_MS) continue;
      running.push({ id: m[1], description: meta.description || '' });
    } catch {}
  }
  return { sid, running };
});
// uma sessão terminou: pisca o ícone na barra de tarefas (se a janela não estiver em foco)
ipcMain.on('app:attention', () => { if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true); });
ipcMain.on('app:show', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

// scripts do package.json (projetos Node.js)
ipcMain.handle('node:scripts', (_e, dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8').replace(/^\uFEFF/, '')).scripts || {}; }
  catch { return null; }
});
ipcMain.handle('project:detectType', (_e, dir) => {
  try {
    if (fs.existsSync(path.join(dir, 'manage.py'))) return 'django';
    for (const sub of fs.readdirSync(dir, { withFileTypes: true })) if (sub.isDirectory() && fs.existsSync(path.join(dir, sub.name, 'manage.py'))) return 'django';
    if (fs.existsSync(path.join(dir, 'package.json'))) return 'node';
  } catch {}
  return 'outro';
});

let restarting = false;
function restartApp() {
  restarting = true;
  app.relaunch();
  app.exit(0); // sai sem o aviso de fechar: os terminais continuam no pty-host
}
ipcMain.handle('app:restart', restartApp);

// ---------------------------------------------------------------- janela externa (Windows Terminal)
// Escreve o comando num arquivo JSON e usa um launcher em Node para chamar o CLI
// com os argumentos intactos (aspas, quebras de linha, ; & | etc.).
ipcMain.handle('external:run', (_e, { cwd, bin, args = [], title = '2M Prompt' }) => {
  if (!bin) throw new Error('Executável não encontrado.');
  const dir = path.join(os.tmpdir(), '2m-prompt');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const jobFile = path.join(dir, `job-${stamp}.json`);
  const cmdFile = path.join(dir, `run-${stamp}.cmd`);
  const cmd = buildCommand(bin, args);
  fs.writeFileSync(jobFile, JSON.stringify({ file: cmd.file, args: cmd.args, cwd }), 'utf8');
  const esc = s => s.replace(/%/g, '%%');
  const launcher = path.join(__dirname, 'launcher.js');
  fs.writeFileSync(cmdFile, [
    '@echo off',
    'chcp 65001 >nul',
    `cd /d "${esc(cwd)}"`,
    'set ELECTRON_RUN_AS_NODE=1',
    `"${esc(process.execPath)}" "${esc(launcher)}" "${esc(jobFile)}"`,
    'set ELECTRON_RUN_AS_NODE=',
    `del "${esc(cmdFile)}" >nul 2>&1`,
  ].join('\r\n'), 'utf8');

  const wt = detected.wt || which('wt');
  if (wt) {
    spawn(wt, ['-w', '0', 'nt', '-d', cwd, '--title', title.replace(/;/g, ','), 'cmd.exe', '/c', cmdFile],
      { detached: true, stdio: 'ignore', env: cleanEnv() }).unref();
  } else {
    spawn('cmd.exe', ['/c', 'start', '""', 'cmd.exe', '/c', `"${cmdFile}"`],
      { detached: true, stdio: 'ignore', windowsVerbatimArguments: true, env: cleanEnv() }).unref();
  }
  return true;
});

// ---------------------------------------------------------------- Django
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__', 'site-packages', 'static', 'media', 'staticfiles', 'dist', 'build']);

function listDirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return []; }
}

// venvs (pastas com pyvenv.cfg + Scripts\python.exe) direto dentro de `dir`
function findVenvs(dir) {
  const out = [];
  for (const name of listDirs(dir)) {
    const full = path.join(dir, name);
    if (fs.existsSync(path.join(full, 'pyvenv.cfg')) && fs.existsSync(path.join(full, 'Scripts', 'python.exe'))) {
      out.push({ path: full, name, hasDjango: fs.existsSync(path.join(full, 'Lib', 'site-packages', 'django')) });
    }
  }
  return out;
}

// procura manage.py na raiz e até 2 níveis abaixo (pulando venvs e afins)
function findManageDirs(root, maxDepth = 2) {
  const found = [];
  const walk = (dir, depth) => {
    if (fs.existsSync(path.join(dir, 'manage.py'))) found.push(dir);
    if (depth >= maxDepth) return;
    for (const name of listDirs(dir)) {
      if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
      const full = path.join(dir, name);
      if (fs.existsSync(path.join(full, 'pyvenv.cfg'))) continue;
      walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

function detectDjango(root) {
  if (!root || !fs.existsSync(root)) return { manageDirs: [], venvs: [] };
  const manageDirs = findManageDirs(root);
  const seen = new Set();
  const venvs = [];
  for (const dir of [manageDirs[0], root].filter(Boolean)) {
    for (const v of findVenvs(dir)) if (!seen.has(v.path)) { seen.add(v.path); venvs.push(v); }
  }
  // prefere o venv que tem Django instalado
  venvs.sort((a, b) => Number(b.hasDjango) - Number(a.hasDjango));
  return { manageDirs, venvs };
}

function canConnect(host, port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host });
    sock.setTimeout(400);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(false));
  });
}
function canListen(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}
// ocupada = algo responde em 127.0.0.1 ou ::1 (ex.: Vite/Node), ou não dá para abrir a porta
// (inclui as faixas que o Windows/Hyper-V reserva)
async function portBusy(port) {
  if (await canConnect('127.0.0.1', port)) return true;
  if (await canConnect('::1', port)) return true;
  if (!(await canListen(port, '127.0.0.1'))) return true;
  return false;
}

async function findFreePort(start, skip = []) {
  const avoid = new Set(skip.map(Number));
  for (let p = Math.max(1024, start); p <= 65535 && p < start + 300; p++) {
    if (avoid.has(p)) continue;
    if (!(await portBusy(p))) return p;
  }
  return null;
}

// quem está escutando na porta (processo e PID), via netstat + tasklist
async function whoUsesPort(port) {
  const run = (file, args) => new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, encoding: 'utf8', timeout: 5000 }, (err, out) => resolve(err ? '' : out));
  });
  const out = await run('netstat', ['-ano']);
  let pid = null;
  for (const line of out.split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    // TCP  127.0.0.1:8000  0.0.0.0:0  LISTENING  1234   (o estado muda de nome conforme o idioma)
    if (c[0] !== 'TCP' || c.length < 5) continue;
    if (!c[1].endsWith(':' + port)) continue;
    if (!/^(0\.0\.0\.0:0|\[::\]:0)$/.test(c[2])) continue;
    pid = c[c.length - 1];
    break;
  }
  if (!pid || pid === '0') return null;
  const tl = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
  const m = tl.match(/^"([^"]+)"/m);
  return { pid: Number(pid), name: m ? m[1] : null };
}

ipcMain.handle('django:detect', (_e, root) => detectDjango(root));
ipcMain.handle('net:portBusy', (_e, port) => portBusy(Number(port)));
// só conecta (não tenta abrir a porta): seguro para usar enquanto o servidor está subindo
ipcMain.handle('net:portOpen', async (_e, port) => (await canConnect('127.0.0.1', Number(port))) || (await canConnect('::1', Number(port))));
ipcMain.handle('net:findFree', (_e, start, skip) => findFreePort(Number(start), skip || []));
ipcMain.handle('net:whoUses', (_e, port) => whoUsesPort(Number(port)));
// IPv4 da rede local (para abrir o site no celular quando o runserver está em 0.0.0.0)
ipcMain.handle('net:lanIps', () => {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|Loopback/i.test(name)) continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
  }
  return out;
});
ipcMain.handle('shell:openExternal', (_e, url) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); });

// ---------------------------------------------------------------- Git
// Tudo via spawn com argumentos separados (sem shell); listas de arquivos vão por stdin.
function git(cwd, args, { input = null, timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    const bin = detected.git || 'git';
    let out = '', err = '', done = false;
    const env = { ...cleanEnv(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
    let p;
    try { p = spawn(bin, args, { cwd, env, windowsHide: true }); }
    catch (e) { return resolve({ code: -1, stdout: '', stderr: e.message }); }
    const timer = setTimeout(() => { if (!done) { try { p.kill(); } catch {} err += '\n(tempo esgotado)'; } }, timeout);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { done = true; clearTimeout(timer); resolve({ code: -1, stdout: out, stderr: e.code === 'ENOENT' ? 'Git não encontrado no PATH.' : e.message }); });
    p.on('close', code => { done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); });
    if (input != null) p.stdin.end(input); else p.stdin.end();
  });
}
const gitOut = (r) => (r.stdout + (r.stderr ? (r.stdout ? '\n' : '') + r.stderr : '')).trim();

async function gitTop(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const r = await git(cwd, ['rev-parse', '--show-toplevel']);
  return r.code === 0 ? path.normalize(r.stdout.trim()) : null;
}

// coisas que quase nunca deveriam ir para o repositório
const SUSPICIOUS = /(^|\/)(\.?venv|env|virtualenv|__pycache__|node_modules|\.idea|staticfiles|media)(\/|$)|(^|\/)\.env(\.|$)|\.(sqlite3|db|pyc|log)$|(^|\/)db\.sqlite3/i;

async function gitStatus(cwd) {
  const top = await gitTop(cwd);
  if (!top) return { isRepo: false };
  // -uall lista cada arquivo novo (assim __pycache__, .env etc. aparecem e podem ser desmarcados);
  // se forem milhares (pasta sem .gitignore), volta a agrupar por pasta
  let st = await git(top, ['status', '--porcelain=v1', '-b', '-z', '-uall']);
  if (st.code === 0 && st.stdout.split('\0').length > 3000) st = await git(top, ['status', '--porcelain=v1', '-b', '-z']);
  if (st.code !== 0) return { isRepo: true, top, error: gitOut(st) };
  const parts = st.stdout.split('\0');
  const head = parts.shift() || '';
  const info = { isRepo: true, top, branch: '', upstream: '', ahead: 0, behind: 0, noCommits: false, files: [] };
  // "## main...origin/main [ahead 1, behind 2]" | "## No commits yet on main" | "## HEAD (no branch)"
  let m;
  if ((m = head.match(/^## (?:No commits yet on|Initial commit on) (.+)$/))) { info.branch = m[1]; info.noCommits = true; }
  else if ((m = head.match(/^## (.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/))) {
    info.branch = m[1]; info.upstream = m[2] || '';
    const a = /ahead (\d+)/.exec(m[3] || ''); const b = /behind (\d+)/.exec(m[3] || '');
    info.ahead = a ? +a[1] : 0; info.behind = b ? +b[1] : 0;
  }
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const x = e[0], y = e[1], file = e.slice(3);
    const f = { x, y, path: file };
    if (x === 'R' || x === 'C') f.orig = parts[++i];
    f.suspicious = SUSPICIOUS.test(file);
    info.files.push(f);
  }
  const rem = await git(top, ['remote']);
  info.remotes = rem.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return info;
}

function tmpFile(prefix, content) {
  const dir = path.join(os.tmpdir(), '2m-prompt');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.txt`);
  fs.writeFileSync(f, content, 'utf8');
  return f;
}

async function gitCommit(cwd, { message, paths, all }) {
  const top = await gitTop(cwd);
  if (!top) return { ok: false, log: 'Não é um repositório Git.' };
  if (!message || !message.trim()) return { ok: false, log: 'Escreva a mensagem do commit.' };
  const log = [];
  const spec = (paths || []).join('\0');
  const add = all
    ? await git(top, ['add', '-A'])
    : await git(top, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: spec });
  if (add.code !== 0) return { ok: false, log: '$ git add\n' + gitOut(add) };
  const msgFile = tmpFile('commit-msg', message.trim() + '\n');
  try {
    const args = ['commit', '-F', msgFile];
    const c = all ? await git(top, args) : await git(top, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: spec });
    log.push('$ git commit\n' + gitOut(c));
    return { ok: c.code === 0, log: log.join('\n\n') };
  } finally { try { fs.unlinkSync(msgFile); } catch {} }
}

async function gitPush(cwd) {
  const st = await gitStatus(cwd);
  if (!st.isRepo) return { ok: false, log: 'Não é um repositório Git.' };
  if (st.noCommits) return { ok: false, log: 'Ainda não há nenhum commit para enviar.' };
  let args;
  if (st.upstream) args = ['push'];
  else {
    const remote = st.remotes.includes('origin') ? 'origin' : st.remotes[0];
    if (!remote) return { ok: false, needRemote: true, log: 'Este repositório não tem remote. Informe a URL do repositório (ex.: GitHub) para adicionar como "origin".' };
    args = ['push', '-u', remote, 'HEAD'];
  }
  const r = await git(st.top, args, { timeout: 300000 });
  return { ok: r.code === 0, log: `$ git ${args.join(' ')}\n` + gitOut(r) };
}

// sugere uma mensagem de commit pedindo ao Claude Code em modo não interativo
async function suggestCommitMessage(cwd, { paths, claudeBin }) {
  const top = await gitTop(cwd);
  if (!top) return { ok: false, log: 'Não é um repositório Git.' };
  const bin = claudeBin || detected.claude;
  if (!bin) return { ok: false, log: 'Claude Code não encontrado.' };
  const hasHead = (await git(top, ['rev-parse', '--verify', 'HEAD'])).code === 0;
  const base = hasHead ? ['HEAD'] : ['--cached'];
  // poucos arquivos: diff só deles; muitos: diff de tudo (evita linha de comando gigante)
  const few = paths && paths.length && paths.join(' ').length < 20000;
  const pathArgs = few ? ['--', ...paths] : [];
  const stat = await git(top, ['diff', ...base, '--stat', ...pathArgs]);
  const diff = await git(top, ['diff', ...base, ...pathArgs]);
  const st = await gitStatus(top);
  const untracked = st.files.filter(f => f.x === '?' && paths.includes(f.path)).map(f => f.path);
  let body = stat.stdout + '\n' + diff.stdout;
  if (body.length > 40000) body = body.slice(0, 40000) + '\n…(diff cortado)';
  if (untracked.length) {
    body += '\n\nArquivos novos (não rastreados):\n' + untracked.join('\n');
    // mostra o começo de alguns arquivos novos, para a mensagem fazer sentido
    for (const rel of untracked.filter(r => !r.endsWith('/')).slice(0, 8)) {
      try {
        const txt = fs.readFileSync(path.join(top, rel), 'utf8');
        if (!/\u0000/.test(txt)) body += `\n\n--- ${rel} (novo) ---\n` + txt.slice(0, 2500);
      } catch {}
    }
  }
  const instruction = 'Escreva uma mensagem de commit em português do Brasil para as alterações abaixo (recebidas pela entrada padrão). '
    + 'Formato: uma linha de resumo no imperativo com até 72 caracteres; se fizer sentido, uma linha em branco e depois de 1 a 5 tópicos curtos com "- ". '
    + 'Responda SOMENTE com a mensagem, sem aspas, sem crases e sem comentários.';
  return new Promise((resolve) => {
    const cmd = /\.(cmd|bat)$/i.test(bin) ? { file: 'cmd.exe', args: ['/d', '/s', '/c', bin] } : { file: bin, args: [] };
    const p = spawn(cmd.file, [...cmd.args, '-p', instruction, '--model', 'haiku'], { cwd: top, env: cleanEnv(), windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch {} }, 120000);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    p.on('error', e => { clearTimeout(timer); resolve({ ok: false, log: e.message }); });
    p.on('close', code => {
      clearTimeout(timer);
      const msg = out.trim().replace(/^```\w*\n?|\n?```$/g, '').trim();
      resolve(code === 0 && msg ? { ok: true, message: msg } : { ok: false, log: (err || out || `código ${code}`).trim() });
    });
    p.stdin.end(body);
  });
}

ipcMain.handle('git:status', (_e, cwd) => gitStatus(cwd));
ipcMain.handle('git:fetch', async (_e, cwd) => { const top = await gitTop(cwd); if (!top) return { ok: false }; const r = await git(top, ['fetch', '--quiet'], { timeout: 20000 }); return { ok: r.code === 0, log: gitOut(r) }; });
ipcMain.handle('git:commit', (_e, cwd, opts) => gitCommit(cwd, opts));
ipcMain.handle('git:push', (_e, cwd) => gitPush(cwd));
ipcMain.handle('git:pull', async (_e, cwd) => {
  const top = await gitTop(cwd);
  if (!top) return { ok: false, log: 'Não é um repositório Git.' };
  const r = await git(top, ['pull', '--no-rebase', '--no-edit'], { timeout: 300000 });
  return { ok: r.code === 0, log: '$ git pull\n' + gitOut(r) };
});
ipcMain.handle('git:init', async (_e, cwd) => { const r = await git(cwd, ['init', '-b', 'main']); return { ok: r.code === 0, log: gitOut(r) }; });
ipcMain.handle('git:addRemote', async (_e, cwd, url) => {
  const top = await gitTop(cwd);
  if (!top) return { ok: false, log: 'Não é um repositório Git.' };
  const r = await git(top, ['remote', 'add', 'origin', url.trim()]);
  return { ok: r.code === 0, log: gitOut(r) };
});
ipcMain.handle('git:diff', async (_e, cwd, file) => {
  const top = await gitTop(cwd);
  if (!top) return '';
  const hasHead = (await git(top, ['rev-parse', '--verify', 'HEAD'])).code === 0;
  const r = await git(top, ['diff', ...(hasHead ? ['HEAD'] : ['--cached']), '--', file]);
  return r.stdout.length > 60000 ? r.stdout.slice(0, 60000) + '\n…(cortado)' : r.stdout;
});
ipcMain.handle('git:suggest', (_e, cwd, opts) => suggestCommitMessage(cwd, opts));
// acrescenta padrões ao .gitignore da raiz do repositório (sem repetir os que já existem)
ipcMain.handle('git:ignore', async (_e, cwd, patterns) => {
  const top = await gitTop(cwd);
  if (!top) return { ok: false, log: 'Não é um repositório Git.' };
  const file = path.join(top, '.gitignore');
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(cur.split(/\r?\n/).map(l => l.trim()));
  const add = [...new Set(patterns)].filter(p => p && !have.has(p));
  if (!add.length) return { ok: true, added: [] };
  const sep = cur && !cur.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(file, cur + sep + (cur ? '\n' : '') + '# adicionado pelo 2M Prompt\n' + add.join('\n') + '\n', 'utf8');
  return { ok: true, added: add };
});

// ---------------------------------------------------------------- IA: caixa de entrada do MCP
const INBOX = () => path.join(app.getPath('userData'), 'inbox');

function drainInbox() {
  const dir = INBOX();
  const items = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort(); } catch { return items; }
  for (const f of files) {
    const full = path.join(dir, f);
    try {
      items.push(JSON.parse(fs.readFileSync(full, 'utf8').replace(/^﻿/, '')));
      fs.unlinkSync(full);
    } catch { try { fs.renameSync(full, full + '.erro'); } catch {} }
  }
  return items;
}
ipcMain.handle('inbox:drain', () => drainInbox());

function watchInbox() {
  fs.mkdirSync(INBOX(), { recursive: true });
  let t;
  try {
    fs.watch(INBOX(), () => {
      clearTimeout(t);
      t = setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('inbox:changed'); }, 300);
    });
  } catch {}
}

// ---------------------------------------------------------------- IA: servidor MCP do app
// roda o mcp-server.js com o próprio Electron em modo Node (não depende de ter Node instalado)
function mcpSpec() {
  const env = { ELECTRON_RUN_AS_NODE: '1' };
  if (process.env.PD_DATA_DIR) env.PD_DATA_DIR = process.env.PD_DATA_DIR;
  return { command: process.execPath, args: [path.join(__dirname, 'mcp-server.js')], env };
}
// arquivo usado nas sessões do Claude abertas pelo app (--mcp-config)
function writeMcpConfig() {
  const file = path.join(app.getPath('userData'), 'mcp-2m-prompt.json');
  const spec = mcpSpec();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { '2m-prompt': { type: 'stdio', ...spec } } }, null, 2), 'utf8');
  return file;
}
ipcMain.handle('mcp:sessionInfo', () => ({ configFile: writeMcpConfig(), spec: mcpSpec() }));

function runCli(bin, args, timeout = 30000) {
  return new Promise((resolve) => {
    const cmd = /\.(cmd|bat)$/i.test(bin) ? { file: 'cmd.exe', args: ['/d', '/s', '/c', bin, ...args] } : { file: bin, args };
    execFile(cmd.file, cmd.args, { windowsHide: true, encoding: 'utf8', timeout, env: cleanEnv() },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, out: ((stdout || '') + (stderr || '')).trim() }));
  });
}

// conexão "global": vale para qualquer sessão do Claude Code / Codex, mesmo fora do app
ipcMain.handle('mcp:status', async (_e, bins) => {
  const r = {};
  if (bins.claude) r.claude = (await runCli(bins.claude, ['mcp', 'get', '2m-prompt'])).code === 0;
  if (bins.codex) r.codex = (await runCli(bins.codex, ['mcp', 'get', '2m-prompt'])).code === 0;
  return r;
});
ipcMain.handle('mcp:connect', async (_e, which, bin) => {
  const spec = mcpSpec();
  if (which === 'claude') {
    await runCli(bin, ['mcp', 'remove', '-s', 'user', '2m-prompt']);
    return runCli(bin, ['mcp', 'add-json', '-s', 'user', '2m-prompt', JSON.stringify({ type: 'stdio', ...spec })]);
  }
  await runCli(bin, ['mcp', 'remove', '2m-prompt']);
  const envArgs = Object.entries(spec.env).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  return runCli(bin, ['mcp', 'add', '2m-prompt', ...envArgs, '--', spec.command, ...spec.args]);
});
ipcMain.handle('mcp:disconnect', async (_e, which, bin) => (
  which === 'claude' ? runCli(bin, ['mcp', 'remove', '-s', 'user', '2m-prompt']) : runCli(bin, ['mcp', 'remove', '2m-prompt'])
));

// ---------------------------------------------------------------- IA: gerador de prompts
let genProc = null;
ipcMain.handle('ai:cancel', () => { if (genProc) { try { genProc.kill(); } catch {} genProc = null; } return true; });
ipcMain.handle('ai:generate', (_e, { cwd, pedido, quantidade, model, claudeBin, existentes = [] }) => new Promise((resolve) => {
  const bin = claudeBin || detected.claude;
  if (!bin) return resolve({ ok: false, log: 'Claude Code não encontrado.' });
  if (!cwd || !fs.existsSync(cwd)) return resolve({ ok: false, log: 'A pasta do projeto não existe.' });
  const n = Math.max(1, Math.min(12, Number(quantidade) || 5));
  const instruction = [
    'Você escreve prompts para o usuário usar depois no Claude Code ou no Codex, trabalhando NESTE projeto (a pasta atual).',
    `Pedido do usuário: """${pedido}"""`,
    'Se ajudar, dê uma olhada rápida no código (Read/Glob/Grep, sem exagerar) para os prompts citarem apps, models, arquivos e convenções reais deste projeto.',
    `Escreva exatamente ${n} prompt(s). Cada um deve ser autocontido e pronto para colar: diga o que fazer, onde, e como saber que ficou pronto.`,
    'Se um prompt depende de outro ser feito antes, diga isso no campo "nota".',
    existentes.length ? `Não repita estes prompts que o usuário já tem: ${existentes.map(t => `"${t}"`).join('; ')}.` : '',
    'Escreva em português do Brasil.',
    'Responda SOMENTE com um JSON válido, sem texto antes ou depois e sem crases, no formato:',
    '[{"titulo": "título curto", "prompt": "texto completo do prompt", "nota": "quando usar / dependências (ou vazio)"}]',
  ].filter(Boolean).join('\n');
  const args = ['-p', instruction, '--output-format', 'json', '--allowedTools', 'Read', 'Glob', 'Grep'];
  if (model) args.push('--model', model);
  const cmd = /\.(cmd|bat)$/i.test(bin) ? { file: 'cmd.exe', args: ['/d', '/s', '/c', bin, ...args] } : { file: bin, args };
  const p = spawn(cmd.file, cmd.args, { cwd, env: cleanEnv(), windowsHide: true });
  genProc = p;
  let out = '', err = '';
  const timer = setTimeout(() => { try { p.kill(); } catch {} }, 8 * 60 * 1000);
  p.stdout.on('data', d => { out += d; });
  p.stderr.on('data', d => { err += d; });
  p.stdin.end();
  p.on('error', e => { clearTimeout(timer); genProc = null; resolve({ ok: false, log: e.message }); });
  p.on('close', (code) => {
    clearTimeout(timer);
    const cancelled = genProc !== p;
    genProc = null;
    if (cancelled) return resolve({ ok: false, cancelled: true, log: 'Cancelado.' });
    let text = out;
    try { const j = JSON.parse(out); if (j.is_error) return resolve({ ok: false, log: j.result || 'Erro do Claude.' }); text = j.result ?? out; } catch {}
    const a = text.indexOf('['), b = text.lastIndexOf(']');
    try {
      const list = JSON.parse(text.slice(a, b + 1));
      const prompts = list.map(x => ({ titulo: String(x.titulo || '').trim(), prompt: String(x.prompt || '').trim(), nota: String(x.nota || '').trim() })).filter(x => x.prompt);
      if (!prompts.length) throw new Error('vazio');
      resolve({ ok: true, prompts });
    } catch {
      resolve({ ok: false, log: (code !== 0 ? `código ${code}\n` : '') + (err || text || 'Resposta vazia').slice(0, 2000) });
    }
  });
}));

// ---------------------------------------------------------------- fila de tarefas paralelas (fila/)
// Cada tarefa roda numa worktree Git própria; testes sem interface em paralelo, testes de interface
// um por vez (bloqueio da área de trabalho). Nada de commit, merge, push ou instalação automática.
// Se a fila não carregar, o resto do app continua funcionando.
let fila = null;
let filaErro = null;
function filaTeste(id) { try { return !!fila && fila.ehTeste(id); } catch { return false; } }

// argumentos que o agente da tarefa não pode usar (além das regras no texto do prompt)
const FILA_PROIBIDOS = ['commit', 'push', 'merge', 'rebase', 'reset', 'checkout', 'switch', 'restore', 'clean', 'stash', 'worktree', 'branch -D', 'branch -d', 'tag']
  .map(g => `Bash(git ${g}:*)`)
  .concat(['npm install', 'npm i', 'npm ci', 'npm uninstall', 'pnpm install', 'pnpm add', 'yarn add', 'yarn install', 'pip install', 'pip uninstall', 'python -m pip', 'winget install', 'choco install']
    .map(c => `Bash(${c}:*)`));

function parseArgsMain(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(str || ''))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// agente do quadro que só lê: sem as ferramentas de edição (Claude) ou com o sandbox só leitura (Codex)
const FILA_SO_LEITURA_CLAUDE = ['Edit', 'Write', 'NotebookEdit'];
function codexSoLeitura(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-s' || a === '--sandbox') { i++; continue; }
    if (/^--sandbox=/.test(a) || ['--full-auto', '--dangerously-bypass-approvals-and-sandbox', '--yolo'].includes(a)) continue;
    out.push(a);
  }
  return [...out, '--sandbox', 'read-only'];
}

// Fluxo automático do quadro: o agente diz como a etapa terminou escrevendo o código dela seguido do
// resultado (ver acharMarcas em fila/estados.js). O texto nunca traz o código junto de ":OK", então o eco
// do pedido no terminal não é confundido com a resposta.
function filaTextoEtapa(etapa) {
  if (!etapa?.codigo) return [];
  return [
    '',
    'Resultado desta etapa (o 2M Prompt lê isto para decidir se o cartão segue no fluxo):',
    `- quando terminar, escreva numa linha só o código ${etapa.codigo}, dois-pontos e o resultado:`,
    '  OK se a etapa foi cumprida e verificada;',
    '  FALHOU e o motivo, se não deu certo (testes falhando, critério não cumprido, erro, faltou algo);',
    '  DUVIDA e a pergunta, se você precisa de uma decisão da pessoa para seguir.',
    '- formato: CODIGO:FALHOU o login ainda aceita senha vazia',
    '- escreva o código só no fim, uma vez; sem ele o fluxo para e espera a pessoa.',
    etapa.proximo
      ? `- com OK, o cartão passa automaticamente para: ${etapa.proximo}${etapa.testes ? ' (depois de os testes do projeto passarem)' : ''}.`
      : '- esta é a última etapa do fluxo: depois dela, uma pessoa revisa e aprova.',
  ];
}

function filaComandoAgente(t, proj, { pasta, branch, baseTxt, continuar, papel = null, anteriores = [], etapa = null }) {
  const Models = require('./renderer/models.js');
  const settings = (loadState() || {}).settings || {};
  const kind = t.agente === 'codex' ? 'codex' : 'claude';
  const bin = (settings[kind + 'Path'] || '').trim() || detected[kind] || which(kind);
  if (!bin) throw new Error(`Não encontrei o ${kind === 'codex' ? 'Codex' : 'Claude Code'}. Informe o caminho em ⚙ Configurações.`);
  let args = Models.applyChoice(kind, parseArgsMain(proj.args?.[kind] || ''), { model: t.modelo, effort: t.esforco });
  const soLeitura = papel && papel.podeEditar === false;
  if (kind === 'claude') args = [...args, '--disallowedTools', ...FILA_PROIBIDOS, ...(soLeitura ? FILA_SO_LEITURA_CLAUDE : [])];
  else if (soLeitura) args = codexSoLeitura(args);
  let colarDepois = null;
  if (continuar) {
    args = kind === 'claude' ? [...args, '--continue'] : [...args, 'resume', '--last'];
  } else {
    const texto = [
      `[2M Prompt · tarefa #${t.numero}] Você está numa worktree Git isolada, criada só para esta tarefa.`,
      `Pasta: ${pasta}`,
      `Branch: ${branch} (a partir de ${baseTxt})`,
      'Regras desta tarefa:',
      '- trabalhe só dentro desta pasta;',
      '- não faça commit, merge, rebase, push, reset, checkout, stash nem apague branches: uma pessoa revisa e integra;',
      '- não instale dependências (npm, pip etc.); se faltar algo, pare e explique o que precisa;',
      '- não faça nada com efeito fora desta máquina (deploy, SSH, e-mails, APIs de produção) sem perguntar antes;',
      soLeitura
        ? '- você NÃO pode criar, alterar nem apagar arquivos: só ler, rodar comandos de verificação e relatar o que encontrou;'
        : null,
      '- ao terminar, resuma o que ' + (soLeitura ? 'encontrou' : 'mudou e como testar') + '.',
      ...(papel ? [
        '',
        `Seu papel nesta tarefa: ${papel.nome}.`,
        ...(papel.instrucoes ? ['Como você deve trabalhar:', papel.instrucoes] : []),
      ] : []),
      ...(anteriores.length ? ['', `Antes de você, já trabalharam nesta pasta: ${anteriores.join(' → ')}. Veja o que já mudou com "git status" e "git diff".`] : []),
      '',
      'Tarefa:',
      t.prompt,
      ...filaTextoEtapa(etapa),
    ].filter(x => x != null).join('\n');
    if (texto.length > 24000) colarDepois = texto;
    else args = kind === 'claude' ? [texto, ...args] : [...args, texto];
  }
  const cmd = buildCommand(bin, args);
  return { file: cmd.file, args: cmd.args, env: cleanEnv(), colarDepois };
}

async function filaAmbienteTeste({ pasta, top, execucao, dirExec }) {
  const tmp = path.join(dirExec, 'tmp');
  const dados = path.join(dirExec, 'dados');
  fs.mkdirSync(dados, { recursive: true });
  const porta = await findFreePort(8100 + Math.floor(Math.random() * 800));
  return {
    ...cleanEnv(),
    TEMP: tmp, TMP: tmp,
    PD_DATA_DIR: dados,               // se o teste abrir o próprio 2M Prompt, ele usa dados separados
    ...(porta ? { PORT: String(porta) } : {}),
    FILA_WORKTREE: pasta, FILA_REPO_PRINCIPAL: top || '', FILA_EXECUCAO: execucao.id, FILA_TESTE: execucao.nome,
    FILA_AMBIENTE: execucao.ambiente || 'local',
  };
}

function filaMatarArvore(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }, () => resolve());
  });
}

function filaPastaWorktrees() {
  if (process.env.PD_DATA_DIR) return path.join(app.getPath('userData'), 'wt');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, '2M Prompt', 'wt');
}

function filaCarregar() {
  if (fila || filaErro) return fila;
  try {
    const { criarOrquestrador } = require('./fila/orquestrador');
    const o = criarOrquestrador({
      dirFila: path.join(app.getPath('userData'), 'fila'),
      pastaWorktrees: filaPastaWorktrees(),
      lerApp: () => loadState() || { projects: [], settings: {} },
      pty: {
        criar: async (o2) => {
          await ensureHost();
          const r = await hostReq('create', { cols: 120, rows: 30, ...o2, env: o2.env || cleanEnv() });
          liveIds.add(r.id);
          return r;
        },
        escrever: (id, data) => hostSend('write', { id, data }),
        matar: (id) => { liveIds.delete(id); hostSend('kill', { id }); },
        listar: async () => { await ensureHost(); return hostReq('list'); },
      },
      comandoAgente: filaComandoAgente,
      ambienteTeste: filaAmbienteTeste,
      matarArvore: filaMatarArvore,
      gitBin: detected.git || 'git',
      aoMudar: () => toWin('fila:mudou'),
      aoSessao: (info) => toWin('fila:sessao', info),
    });
    fila = o;
  } catch (e) {
    filaErro = e;
    console.error('fila:', e);
  }
  return fila;
}
ipcMain.handle('fila:iniciar', async () => {
  const f = filaCarregar();
  if (!f) throw new Error('A fila não carregou: ' + (filaErro?.message || 'erro desconhecido'));
  return f.iniciar();
});
ipcMain.handle('fila:cmd', async (_e, nome, ...args) => {
  const f = filaCarregar();
  if (!f) throw new Error('A fila não carregou: ' + (filaErro?.message || 'erro desconhecido'));
  return f.comando(String(nome), ...args);
});

// ---------------------------------------------------------------- utilidades
ipcMain.handle('state:load', () => loadState());
ipcMain.handle('state:save', (_e, state) => saveState(state));
ipcMain.handle('bins:detect', () => detectBins());
ipcMain.handle('dialog:pickFolder', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: current || undefined });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:pickFile', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], defaultPath: current || undefined });
  return r.canceled ? null : r.filePaths[0];
});
// vários arquivos ou pastas de uma vez (para inserir o caminho no prompt)
ipcMain.handle('dialog:pickPaths', async (_e, kind, current) => {
  const r = await dialog.showOpenDialog(win, {
    title: kind === 'folder' ? 'Escolha a(s) pasta(s)' : 'Escolha o(s) arquivo(s)',
    properties: [kind === 'folder' ? 'openDirectory' : 'openFile', 'multiSelections'],
    defaultPath: current || undefined,
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('shell:openFolder', (_e, p) => shell.openPath(p));
ipcMain.handle('clipboard:read', () => clipboard.readText());

// ---------------------------------------------------------------- senhas (criptografadas com a conta do Windows / DPAPI)
ipcMain.handle('secret:encrypt', (_e, text) => {
  if (!text) return '';
  if (!safeStorage.isEncryptionAvailable()) throw new Error('A criptografia do Windows não está disponível.');
  return safeStorage.encryptString(String(text)).toString('base64');
});
function decryptSecret(b64) {
  if (!b64) return '';
  try { return safeStorage.decryptString(Buffer.from(b64, 'base64')); } catch { return null; }
}
ipcMain.handle('secret:decrypt', (_e, b64) => decryptSecret(b64));
// copia e limpa a área de transferência depois de 45 s (se ainda for a mesma senha)
function copySecret(t) {
  if (!t) return false;
  clipboard.writeText(t);
  setTimeout(() => { try { if (clipboard.readText() === t) clipboard.clear(); } catch {} }, 45000);
  return true;
}
ipcMain.handle('secret:copy', (_e, b64) => copySecret(decryptSecret(b64)));
ipcMain.handle('secret:copyPlain', (_e, t) => copySecret(String(t || '')));
ipcMain.handle('clipboard:write', (_e, t) => { clipboard.writeText(t); return true; });
// Print na área de transferência (Win+Shift+S, PrtSc): salva como PNG e devolve o caminho,
// que vai no texto do prompt — o Claude Code e o Codex anexam a imagem pelo caminho.
ipcMain.handle('clipboard:saveImage', () => {
  const img = clipboard.readImage();
  if (img.isEmpty()) return null;
  const dir = path.join(app.getPath('userData'), 'imagens');
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  let file = path.join(dir, `print_${stamp}.png`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `print_${stamp}_${i}.png`);
  fs.writeFileSync(file, img.toPNG());
  return file;
});
ipcMain.handle('fs:exists', (_e, p) => !!p && fs.existsSync(p));
ipcMain.handle('data:path', () => DATA_FILE());

ipcMain.handle('data:export', async (_e, state) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: `2m-prompt-backup-${new Date().toISOString().slice(0, 10)}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled) return false;
  fs.writeFileSync(r.filePath, JSON.stringify(state, null, 2), 'utf8');
  return r.filePath;
});
ipcMain.handle('data:import', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled) return null;
  return JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8').replace(/^\uFEFF/, ''));
});

ipcMain.handle('confirm', async (_e, { message, detail, ok = 'OK', cancel = 'Cancelar' }) => {
  const r = await dialog.showMessageBox(win, { type: 'question', buttons: [ok, cancel], defaultId: 0, cancelId: 1, message, detail });
  return r.response === 0;
});

// ---------------------------------------------------------------- janela
function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 900, minWidth: 1000, minHeight: 600,
    backgroundColor: '#14161a',
    title: '2M Prompt',
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.on('focus', () => win.flashFrame(false));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    // Ctrl+Shift+R: reinicia o app inteiro (as sessões continuam rodando)
    if (input.type === 'keyDown' && input.control && input.key.toLowerCase() === 'r' && input.shift) restartApp();
  });

  // ao fechar com sessões rodando: deixar em segundo plano ou encerrar
  let allowClose = false;
  win.on('close', (e) => {
    if (allowClose || restarting || liveIds.size === 0) return;
    e.preventDefault();
    const r = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Deixar rodando em segundo plano', 'Encerrar as sessões', 'Cancelar'], defaultId: 0, cancelId: 2,
      message: `Há ${liveIds.size} sessão(ões) rodando (Claude, Codex, servidores…).`,
      detail: 'Em segundo plano elas continuam trabalhando e voltam para as abas quando você abrir o 2M Prompt de novo.',
      noLink: true,
    });
    if (r === 2) return;
    killOnQuit = r === 1;
    allowClose = true; win.close();
  });
}
function showMain() {
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

app.setAppUserModelId('br.local.2mprompt');
// uma janela só: duas instâncias gravariam por cima do mesmo arquivo de dados.
// Abrir o atalho de novo traz a janela que já existe para a frente.
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
app.on('second-instance', showMain);
app.whenReady().then(() => {
  if (!firstInstance) return;
  migrateOldData();
  watchInbox(); watchCode(); detectBins(); createWindow();
});
let killOnQuit = false;
app.on('window-all-closed', async () => {
  if (killOnQuit && host) { try { await Promise.race([hostReq('shutdown'), sleep(1500)]); } catch {} }
  app.quit();
});
