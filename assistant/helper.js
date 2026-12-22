// Compila o helper.cs (uma vez por versão) e conversa com ele por JSON, uma mensagem por linha.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const SRC = path.join(__dirname, 'helper.cs');

function build(outDir) {
  const version = crypto.createHash('sha1').update(fs.readFileSync(SRC)).digest('hex').slice(0, 12);
  const exe = path.join(outDir, `helper-${version}.exe`);
  if (fs.existsSync(exe)) return Promise.resolve(exe);
  fs.mkdirSync(outDir, { recursive: true });
  const windir = process.env.WINDIR || 'C:\\Windows';
  const fw = path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const md = path.join(windir, 'System32', 'WinMetadata');
  const refs = [
    ...['Media', 'Foundation', 'Globalization'].map(n => path.join(md, `Windows.${n}.winmd`)),
    ...['System.Runtime.InteropServices.WindowsRuntime', 'System.Runtime', 'System.Threading.Tasks',
      'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions'].map(n => path.join(fw, n + '.dll')),
    ...['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'].map(n => path.join(fw, 'WPF', n + '.dll')),
  ];
  const tmp = path.join(outDir, `helper-${version}.${process.pid}.tmp.exe`);
  const args = ['/nologo', '/codepage:65001', '/utf8output', '/target:exe', '/platform:x64', '/optimize+', `/out:${tmp}`, ...refs.map(r => `/r:${r}`), SRC];
  return new Promise((resolve, reject) => {
    execFile(path.join(fw, 'csc.exe'), args, { windowsHide: true, encoding: 'utf8', timeout: 60000 }, (err, out) => {
      if (err) return reject(new Error('Não consegui preparar o auxiliar do Windows: ' + (out || err.message).slice(0, 1500)));
      try { fs.renameSync(tmp, exe); } catch (e) { if (!fs.existsSync(exe)) return reject(e); }
      resolve(exe);
    });
  });
}

const start = (exe, mode, on) => connect(spawn(exe, [mode], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }), on);
// reconhecimento de fala local: um processo à parte, que abre o helper no modo mic
const startLocalSpeech = (exe, modelDir, on) => connect(spawn(process.execPath, [path.join(__dirname, 'speech-local.js'), modelDir, exe, 'mic'],
  { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }), on);

// voz natural das respostas: outro processo à parte
const startLocalVoice = (modelDir, on) => connect(spawn(process.execPath, [path.join(__dirname, 'voice-local.js'), modelDir],
  { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }), on);

function connect(p, { onEvent = () => {}, onExit = () => {} } = {}) {
  const pending = new Map();
  let rid = 0, buf = '', dead = false;
  const end = () => {
    if (dead) return;
    dead = true;
    for (const x of pending.values()) x.reject(new Error('O auxiliar do Windows foi encerrado.'));
    pending.clear();
    onExit();
  };
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.ev) { onEvent(m); continue; }
      const w = pending.get(m.id);
      if (w) { pending.delete(m.id); m.ok ? w.resolve(m) : w.reject(new Error(m.error)); }
    }
  });
  p.stdin.on('error', () => {});
  p.on('error', end);
  p.on('close', end);
  return {
    call: (op, args = {}) => new Promise((resolve, reject) => {
      if (dead) return reject(new Error('O auxiliar do Windows não está rodando.'));
      const id = ++rid;
      pending.set(id, { resolve, reject });
      p.stdin.write(JSON.stringify({ ...args, id, op }) + '\n');
    }),
    // termina a operação em curso (para não deixar tecla ou botão pressionado) e sai
    close: () => { p.stdin.end(); },
    kill: () => { try { p.kill(); } catch {} },
  };
}

module.exports = { build, start, startLocalSpeech, startLocalVoice };
