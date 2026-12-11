// pty-host.js: guarda os terminais do 2M Prompt num processo separado.
// O app conversa com ele por um "named pipe". Assim dá para fechar ou reiniciar o app
// (por exemplo, para atualizar o código dele) sem derrubar Claude, Codex, runserver ou SSH.
//
// Roda com o próprio Electron em modo Node: electron.exe pty-host.js <pipe> <versão>
// Protocolo: uma mensagem JSON por linha.
//   pedido:  { rid, cmd, ... }   resposta: { rid, ok, result } ou { rid, ok: false, error }
//   eventos: { ev: 'data', id, d, off } (off = posição do trecho no histórico) e { ev: 'exit', id, code }
const net = require('net');
const os = require('os');
const pty = require('@lydell/node-pty');

const PIPE = process.argv[2];
const VERSION = process.argv[3] || '';
const MAX_BUF = 512 * 1024;      // histórico guardado por sessão (caracteres)
const IDLE_MS = 30 * 1000;       // sem app conectado e sem sessão viva: encerra depois disso

const sessions = new Map();      // id -> { id, p, pid, meta, buf, total, alive, code, startedAt }
const clients = new Set();
let nextId = 1;

function send(c, msg) { try { c.write(JSON.stringify(msg) + '\n'); } catch {} }
function broadcast(msg) { const line = JSON.stringify(msg) + '\n'; for (const c of clients) { try { c.write(line); } catch {} } }

function create({ file, args = [], cwd, env, cols = 120, rows = 30, meta = {} }) {
  const p = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: cwd || os.homedir(), env: env || process.env, useConpty: true });
  const s = { id: nextId++, p, pid: p.pid, meta, buf: '', total: 0, alive: true, code: null, startedAt: Date.now() };
  sessions.set(s.id, s);
  p.onData((d) => {
    const off = s.total;
    s.total += d.length;
    s.buf += d;
    if (s.buf.length > MAX_BUF) {
      // corta numa quebra de linha para não começar o histórico no meio de uma sequência de cor
      let cut = s.buf.length - Math.floor(MAX_BUF * 0.8);
      const nl = s.buf.indexOf('\n', cut);
      if (nl >= 0 && nl - cut < 4096) cut = nl + 1;
      s.buf = s.buf.slice(cut);
    }
    broadcast({ ev: 'data', id: s.id, d, off });
  });
  p.onExit(({ exitCode }) => {
    s.alive = false; s.code = exitCode;
    broadcast({ ev: 'exit', id: s.id, code: exitCode });
    checkIdle();
  });
  return { id: s.id, pid: s.pid };
}

function list() {
  return [...sessions.values()].map(s => ({
    id: s.id, pid: s.pid, meta: s.meta, alive: s.alive, code: s.code, startedAt: s.startedAt,
    buf: s.buf, end: s.total,
  }));
}

function handle(c, m) {
  const reply = (result) => send(c, { rid: m.rid, ok: true, result });
  const s = m.id != null ? sessions.get(m.id) : null;
  switch (m.cmd) {
    case 'hello': return reply({ version: VERSION, pid: process.pid, alive: [...sessions.values()].filter(x => x.alive).length });
    case 'create': return reply(create(m));
    case 'list': return reply(list());
    case 'write': if (s && s.alive) s.p.write(m.data); return m.rid != null ? reply(true) : null;
    case 'resize': if (s && s.alive && m.cols > 0 && m.rows > 0) { try { s.p.resize(m.cols, m.rows); } catch {} } return m.rid != null ? reply(true) : null;
    case 'meta': if (s) s.meta = { ...s.meta, ...m.meta }; return m.rid != null ? reply(true) : null;
    case 'kill': // encerra (se estiver rodando) e esquece a sessão
      if (s) { if (s.alive) { try { s.p.kill(); } catch {} } sessions.delete(s.id); }
      checkIdle();
      return m.rid != null ? reply(true) : null;
    case 'shutdown':
      for (const x of sessions.values()) if (x.alive) { try { x.p.kill(); } catch {} }
      reply(true);
      setTimeout(() => process.exit(0), 300);
      return;
    default: return send(c, { rid: m.rid, ok: false, error: 'comando desconhecido: ' + m.cmd });
  }
}

let idleTimer = null;
function checkIdle() {
  clearTimeout(idleTimer);
  const anyAlive = [...sessions.values()].some(s => s.alive);
  if (clients.size === 0 && !anyAlive) idleTimer = setTimeout(() => process.exit(0), IDLE_MS);
}

const server = net.createServer((c) => {
  clients.add(c);
  clearTimeout(idleTimer);
  c.setEncoding('utf8');
  let acc = '';
  c.on('data', (chunk) => {
    acc += chunk;
    let i;
    while ((i = acc.indexOf('\n')) >= 0) {
      const line = acc.slice(0, i); acc = acc.slice(i + 1);
      if (!line.trim()) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      try { handle(c, m); } catch (e) { send(c, { rid: m.rid, ok: false, error: e.message }); }
    }
  });
  const gone = () => { clients.delete(c); checkIdle(); };
  c.on('close', gone);
  c.on('error', gone);
});
server.on('error', (e) => { console.error(e.message); process.exit(1); });
server.listen(PIPE, () => checkIdle());

process.on('uncaughtException', (e) => { try { console.error(e); } catch {} });
