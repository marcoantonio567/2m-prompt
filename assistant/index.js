// Assistente do computador: botão flutuante por cima de qualquer programa.
// Aqui ficam a janela e a ligação com o app; a conversa e as ações ficam em session.js.
const { app, BrowserWindow, ipcMain, globalShortcut, screen, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { Session } = require('./session');
const { Messages, fromEvent, place } = require('./messages');
const { createCursor } = require('./cursor');
const { Voice } = require('./voice');
const helper = require('./helper');

const STOP_KEY = 'Control+Alt+P';
const SIZES = { botao: [72, 72], ativo: [124, 72], trabalhando: [232, 72], painel: [372, 500] };

let deps = null, overlay = null, session = null, cfg = null, open = false, drag = null, passing = false;
const CFG_FILE = () => path.join(app.getPath('userData'), 'assistente.json');
function loadCfg() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CFG_FILE(), 'utf8')); } catch {}
  cfg = { enabled: true, model: 'sonnet', speak: true, ...c };
}
function saveCfg() {
  fs.mkdirSync(path.dirname(CFG_FILE()), { recursive: true });
  fs.writeFileSync(CFG_FILE(), JSON.stringify(cfg, null, 2), 'utf8');
}
const send = (ev) => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send('assistant:event', ev); };

// ---------------------------------------------------------------- janela
// cfg.x / cfg.y guardam o canto inferior direito: é ele que fica parado quando o painel abre e fecha
function layout() {
  if (!overlay || overlay.isDestroyed()) return;
  const [w, h] = open ? SIZES.painel : SIZES[session && session.state] || (session && session.active ? SIZES.ativo : SIZES.botao);
  const area = (cfg.x != null ? screen.getDisplayNearestPoint({ x: cfg.x - 20, y: cfg.y - 20 }) : screen.getPrimaryDisplay()).workArea;
  const right = cfg.x ?? area.x + area.width - 16, bottom = cfg.y ?? area.y + area.height - 16;
  overlay.setBounds({
    x: Math.round(Math.max(area.x, Math.min(right - w, area.x + area.width - w))),
    y: Math.round(Math.max(area.y, Math.min(bottom - h, area.y + area.height - h))),
    width: w, height: h,
  });
  placeMessages();
}
function setOpen(v) { open = v; if (open) messages.clear(); layout(); send({ type: 'open', open }); }
function setFocusable(v) {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.setFocusable(v);
  overlay.setSkipTaskbar(true);
  if (v) overlay.focus();
}

function createOverlay() {
  if (overlay && !overlay.isDestroyed()) return;
  overlay = new BrowserWindow({
    width: 72, height: 72, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false,
    focusable: false, // clicar no painel não tira o foco do programa em uso
    title: 'Assistente do 2M Prompt',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setContentProtection(true); // fora das capturas: a IA vê o que está atrás do painel
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.webContents.on('will-navigate', e => e.preventDefault());
  overlay.webContents.on('render-process-gone', () => { if (session) session.stop('A interface do assistente parou.'); });
  overlay.on('blur', () => setFocusable(false));
  overlay.on('closed', () => { if (session) session.stop(); overlay = null; });
  overlay.loadFile(path.join(__dirname, 'index.html'));
  overlay.once('ready-to-show', () => { layout(); overlay.showInactive(); });
}

// ---------------------------------------------------------------- mensagens na tela (com o painel recolhido)
// Janela à parte, do tamanho exato das mensagens: o que está em volta continua clicável.
let msgWin = null, msgSize = null, msgTimer = null, msgHover = false;
const TICK = 250;
const messages = new Messages(() => {
  if (!messages.items.length) {
    clearInterval(msgTimer); msgTimer = null; msgHover = false; msgSize = null;
    if (msgWin) msgWin.hide();
  } else {
    if (!msgWin) createMessages();
    if (!msgTimer) msgTimer = setInterval(tickMessages, TICK);
  }
  sendMessages();
});
const sendMessages = () => { if (msgWin) msgWin.webContents.send('assistant:event', { items: messages.items.map(({ id, kind, text, more }) => ({ id, kind, text, more })) }); };
function createMessages() {
  const w = msgWin = new BrowserWindow({
    width: 320, height: 60, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, focusable: false, title: 'Mensagem do assistente',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setContentProtection(true); // fora das capturas, como o painel
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
  w.webContents.on('render-process-gone', closeMessages);
  w.on('closed', () => { if (msgWin === w) msgWin = null; });
  w.loadFile(path.join(__dirname, 'messages.html'));
}
function closeMessages() { const w = msgWin; messages.clear(); msgWin = null; if (w && !w.isDestroyed()) w.destroy(); }
function placeMessages() {
  if (!msgWin || !msgSize || !overlay || overlay.isDestroyed()) return;
  const btn = overlay.getBounds();
  const { maxH, ...b } = place(btn, msgSize, screen.getDisplayMatching(btn).workArea);
  if (msgSize.height > maxH && messages.items.length > 1) return messages.dropOldest(); // a página mede de novo
  msgWin.setBounds(b);
  if (!msgWin.isVisible()) { msgWin.showInactive(); msgWin.setIgnoreMouseEvents(passing); } // nesta ordem: ignorar o mouse antes de mostrar a faria sair nas capturas
}
function tickMessages() {
  if (msgHover && msgWin) {
    const p = screen.getCursorScreenPoint(), b = msgWin.getBounds();
    if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height) return;
    msgHover = false;
  }
  messages.tick(TICK);
}
function announce(ev) {
  if (ev.type === 'stopped') return closeMessages();
  if (ev.type === 'log' && ev.kind === 'usuario') return messages.clear(); // pedido novo: o que foi dito antes já passou
  const m = !open && fromEvent(ev);
  if (m) messages.add(m);
}
// a janela das mensagens só pode isto; confirmações continuam exclusivas do painel
const messageActions = {
  ready: () => sendMessages(),
  size: (w, h) => { if (messages.items.length && w > 0 && h > 0) { msgSize = { width: Math.ceil(w), height: Math.ceil(h) }; placeMessages(); } },
  hover: () => { msgHover = true; },
  dismiss: (id) => messages.dismiss(id),
  open: () => setOpen(true),
};

// ---------------------------------------------------------------- cursor do assistente
const cursor = createCursor({
  home: () => { const b = overlay.getBounds(); return { x: b.x + b.width - 36, y: b.y + b.height - 36 }; },
});
const handle = (w) => (w && !w.isDestroyed() ? Number(w.getNativeWindowHandle().readBigUInt64LE()) : 0);
// alguma janela do assistente está por cima de um destes pontos (em pixels reais)?
const covers = (points) => onWindows(points.map(p => screen.screenToDipPoint({ x: Math.round(p.x), y: Math.round(p.y) })));
const onWindows = (points) => [overlay, msgWin].some((w) => {
  if (!w || w.isDestroyed() || !w.isVisible()) return false;
  const b = w.getBounds();
  return points.some(p => p.x >= b.x - 2 && p.x <= b.x + b.width + 2 && p.y >= b.y - 2 && p.y <= b.y + b.height + 2);
});

function setEnabled(on) {
  if (on) createOverlay();
  else { if (session) session.stop(); if (overlay && !overlay.isDestroyed()) overlay.destroy(); overlay = null; open = false; cursor.dispose(); }
}

// ---------------------------------------------------------------- o que a ferramenta "abrir" aceita
function startMenuItem(name) {
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const want = norm(name), hits = [];
  const walk = (dir, depth) => {
    let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const f of list) {
      const full = path.join(dir, f.name);
      if (f.isDirectory()) { if (depth < 4) walk(full, depth + 1); }
      else if (/\.(lnk|url)$/i.test(f.name)) {
        const label = f.name.replace(/\.\w+$/, '');
        if (norm(label).includes(want) && !/uninstall|desinstalar/.test(norm(label))) hits.push({ full, label });
      }
    }
  };
  for (const root of [app.getPath('appData'), process.env.ProgramData]) if (root) walk(path.join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), 0);
  return hits.sort((a, b) => a.label.length - b.label.length)[0];
}
async function resolve(target) {
  if (!target) throw new Error('Informe o que abrir.');
  if (/^https?:\/\//i.test(target)) return { label: new URL(target).host, open: () => shell.openExternal(target) };
  const openPath = async (p) => { const err = await shell.openPath(p); if (err) throw new Error(err); };
  if (/^[a-z]:[\\/]/i.test(target)) { // só caminhos locais; \\servidor fica de fora
    if (!fs.existsSync(target)) throw new Error('Não encontrei: ' + target);
    const isDir = fs.statSync(target).isDirectory();
    return { label: path.basename(target) || target, file: isDir ? null : target, open: () => openPath(target) };
  }
  if (/[\\/:]/.test(target)) throw new Error('Use um endereço https://, um caminho local completo ou o nome de um programa.');
  const item = startMenuItem(target);
  if (!item) throw new Error(`Não achei “${target}” no Menu Iniciar. Tente a tecla win e digite o nome.`);
  return { label: item.label, open: () => openPath(item.full) };
}

// ---------------------------------------------------------------- voz das respostas
const voice = new Voice({
  open: (handlers) => helper.startLocalVoice(path.join(app.getPath('userData'), 'assistente-fala'), handlers),
  note: (text) => { const ev = { type: 'log', kind: 'aviso', text }; send(ev); announce(ev); },
});

// ---------------------------------------------------------------- sessão
function startSession() {
  if (session && session.active) return;
  session = new Session({
    env: deps.cleanEnv(), claudeBin: deps.claudeBin(), model: cfg.model,
    workDir: path.join(app.getPath('userData'), 'assistente'), // pasta vazia: nada fica liberado só por estar nela
    helperDir: path.join(app.getPath('userData'), 'assistente-bin'),
    voiceDir: path.join(app.getPath('userData'), 'assistente-voz'),
    overlay: {
      hwnd: () => handle(overlay),
      // só quando o ponto está mesmo atrás delas: fora disso, o clique do usuário em Interromper tem de funcionar sempre
      passThrough: (want, points = []) => {
        if (!want && overlay && !overlay.isDestroyed()) overlay.moveTop(); // clicar numa janela “sempre visível” a põe por cima do botão Interromper
        const on = want && covers(points);
        if (passing === on || !overlay || overlay.isDestroyed()) return;
        passing = on; overlay.setIgnoreMouseEvents(on); if (msgWin && msgWin.isVisible()) msgWin.setIgnoreMouseEvents(on);
      },
      userAt: () => { const p = screen.getCursorScreenPoint(); return onWindows([p]) ? `${p.x},${p.y}` : ''; },
      owns: (hwnd) => handle(msgWin) === hwnd || cursor.owns(hwnd),
    },
    cursor,
    resolve,
    emit: (ev) => {
      if (ev.type === 'status') {
        if (ev.approval && !open) setOpen(true);
        layout();
        if (ev.state !== 'trabalhando') cursor.hide(ev.state === 'parada' ? 0 : undefined);
      }
      if (ev.type === 'stopped') voice.stop();
      if (ev.type === 'stopped') { globalShortcut.unregister(STOP_KEY); if (ev.reason && !open) setOpen(true); }
      send(ev);
      announce(ev);
    },
  });
  if (!globalShortcut.register(STOP_KEY, () => session && session.stop())) send({ type: 'log', kind: 'aviso', text: 'O atalho Ctrl+Alt+P já está em uso por outro programa. Use os botões Interromper e Encerrar.' });
  if (cfg.speak) voice.start();
  session.start({ mic: true });
}

const actions = {
  ready: () => ({ open, cfg: { speak: cfg.speak }, state: session ? session.state : 'parada' }),
  start: () => startSession(),
  stop: () => session && session.stop(),
  interrupt: () => session && session.interrupt(),
  mic: (on) => session && session.setMic(!!on),
  text: (t) => { setFocusable(false); if (session) session.say(String(t).slice(0, 8000)); },
  approve: (id, ok) => session && session.answer(id, ok === true),
  speaking: (on) => { if (session) session.speaking = !!on; },
  // o som de uma frase, ou null para a janela usar a voz do Windows
  voice: (text) => (cfg.speak ? voice.say(String(text).slice(0, 500)) : null),
  voiceHush: () => voice.hush(),
  speak: (on) => { cfg.speak = !!on; saveCfg(); if (!cfg.speak) voice.stop(); else if (session && session.active) voice.start(); },
  open: (v) => setOpen(!!v),
  focus: () => setFocusable(true),
  speechSettings: (code) => shell.openExternal(code === 'microfone' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy-speech'),
  dragStart: () => { const p = screen.getCursorScreenPoint(), b = overlay.getBounds(); drag = { p, right: b.x + b.width, bottom: b.y + b.height }; },
  dragMove: () => {
    if (!drag) return;
    const p = screen.getCursorScreenPoint();
    cfg.x = drag.right + p.x - drag.p.x; cfg.y = drag.bottom + p.y - drag.p.y;
    layout();
  },
  dragEnd: () => { if (drag) { drag = null; saveCfg(); } },
  menu: () => Menu.buildFromTemplate([
    { label: 'Abrir o 2M Prompt', click: deps.showMain },
    { type: 'separator' },
    { label: 'Ocultar este botão (volta em ⚙ Configurações)', click: () => { cfg.enabled = false; saveCfg(); setEnabled(false); if (!deps.hasMain()) app.quit(); } },
    { label: 'Fechar o assistente e o 2M Prompt', click: () => { if (session) session.stop(); if (deps.hasMain()) { deps.closeMain(); } else app.quit(); } },
  ]).popup({ window: overlay }),
};

// ---------------------------------------------------------------- usado pelo main.js
// d: { cleanEnv(), claudeBin(), showMain(), hasMain(), closeMain(), isMain(webContents) }
function init(d) {
  deps = d;
  loadCfg();
  ipcMain.handle('assistant:do', (e, name, ...args) => {
    if (msgWin && e.sender === msgWin.webContents) return Object.hasOwn(messageActions, name) ? messageActions[name](...args) : null;
    // só a janela do assistente manda aqui: é por onde passam as confirmações
    if (!overlay || overlay.isDestroyed() || e.sender !== overlay.webContents || !Object.hasOwn(actions, name)) return null;
    return actions[name](...args);
  });
  ipcMain.handle('assistant:getConfig', () => ({ enabled: cfg.enabled, model: cfg.model }));
  ipcMain.handle('assistant:setConfig', (e, c) => {
    if (!deps.isMain(e.sender)) return;
    cfg.enabled = !!c.enabled; cfg.model = ['sonnet', 'opus', 'haiku', ''].includes(c.model) ? c.model : 'sonnet';
    saveCfg(); setEnabled(cfg.enabled);
  });
  screen.on('display-metrics-changed', layout);
  screen.on('display-removed', layout);
  setEnabled(cfg.enabled);
}
function dispose() { if (session) session.stop(); if (overlay && !overlay.isDestroyed()) overlay.destroy(); overlay = null; cursor.dispose(); }
const visible = () => !!overlay && !overlay.isDestroyed();

module.exports = { init, dispose, visible };
