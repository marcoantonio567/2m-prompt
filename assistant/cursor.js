// O cursor do assistente: uma seta desenhada por cima dos programas, que vai até cada ponto antes da ação.
// É só um desenho (não recebe cliques nem aparece nas capturas); quem clica de verdade é o helper.cs.
const path = require('path');
const { BrowserWindow, screen, systemPreferences } = require('electron');

const SIZE = 96, HOT = 36;   // janela quadrada; HOT: onde fica a ponta da seta (igual em cursor.css)
const LINGER = 1200;         // quanto tempo continua na tela depois que a tarefa acaba
const DRAG_MS = 680;         // duração do arrasto feito pelo helper.cs

const travelMs = (a, b) => Math.round(Math.min(480, 160 + Math.hypot(b.x - a.x, b.y - a.y) * 0.25));

// leva um ponto de from até to, chamando step a cada quadro; done = true se chegou, false se foi parado
function glide(from, to, ms, step, linear = false) {
  let end;
  const done = new Promise((resolve) => {
    const t0 = Date.now();
    end = (arrived) => { clearInterval(timer); resolve(arrived); };
    const tick = () => {
      const k = ms > 0 ? Math.min(1, (Date.now() - t0) / ms) : 1;
      const e = linear ? k : k < 0.5 ? 2 * k * k : 1 - ((2 - 2 * k) ** 2) / 2;
      step({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
      if (k === 1) end(true);
    };
    const timer = setInterval(tick, 12);
    tick();
  });
  return { done, stop: () => end(false) };
}

// home(): de onde o cursor sai na primeira vez (o botão flutuante), em coordenadas do Electron
function createCursor({ home }) {
  let win = null, ready = null, at = null, going = null, timer = null;

  function open() {
    if (win && !win.isDestroyed()) return;
    const w = win = new BrowserWindow({
      width: SIZE, height: SIZE, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false, focusable: false, title: 'Cursor do assistente',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setContentProtection(true);    // fora das capturas: a IA não confunde o desenho com a tela
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', e => e.preventDefault());
    w.webContents.on('render-process-gone', () => { if (!w.isDestroyed()) w.destroy(); });
    w.on('closed', () => { if (win === w) win = null; });
    ready = Promise.race([w.loadFile(path.join(__dirname, 'cursor.html')), new Promise(r => setTimeout(r, 1500))]).catch(() => {});
  }
  const put = (p) => {
    at = p;
    // largura e altura sempre juntas: só com a posição, o Windows muda o tamanho ao trocar de monitor
    if (win && !win.isDestroyed()) win.setBounds({ x: Math.round(p.x) - HOT, y: Math.round(p.y) - HOT, width: SIZE, height: SIZE });
  };
  const send = (ev) => { if (win && !win.isDestroyed()) win.webContents.send('assistant:event', ev); };
  const run = (to, ms, linear) => {
    if (going) going.stop();
    going = glide(at, to, systemPreferences.getAnimationSettings().prefersReducedMotion ? 0 : ms, put, linear);
    return going.done;
  };

  return {
    // p em pixels reais da tela. Se o desenho falhar, a ação segue sem ele.
    async move(p) {
      try {
        clearTimeout(timer);
        open(); await ready;
        const to = screen.screenToDipPoint(p);
        if (!at) at = home();
        put(at);
        send({ type: 'show' });
        if (!win.isVisible()) {
          win.showInactive();
          // os cliques, do usuário e do assistente, passam direto. Só depois de mostrar: antes, a janela voltaria a sair nas capturas
          win.setIgnoreMouseEvents(true);
        }
        win.moveTop();
        await run(to, travelMs(at, to));
      } catch (e) { console.error('cursor do assistente:', e.message); }
    },
    drag(p) { try { if (at) run(screen.screenToDipPoint(p), DRAG_MS, true); } catch {} },
    effect: (kind, detail = {}) => send({ type: 'effect', kind, ...detail }),
    // some aos poucos; da próxima vez sai de onde parou
    hide(wait = LINGER) {
      clearTimeout(timer);
      if (!wait && going) going.stop();
      timer = setTimeout(() => { send({ type: 'hide' }); timer = setTimeout(() => { if (win && !win.isDestroyed()) win.hide(); }, 250); }, wait);
    },
    owns: (hwnd) => !!win && !win.isDestroyed() && Number(win.getNativeWindowHandle().readBigUInt64LE()) === hwnd,
    dispose() { clearTimeout(timer); if (going) going.stop(); if (win && !win.isDestroyed()) win.destroy(); win = null; at = null; },
  };
}

module.exports = { createCursor, glide, travelMs };
