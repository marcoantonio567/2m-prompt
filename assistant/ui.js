const $ = (id) => document.getElementById(id);
const act = (name, ...args) => window.assistant.do(name, ...args);
const LABEL = { parada: 'Assistente parado', iniciando: 'Iniciando…', pronta: 'Sessão ativa', trabalhando: 'Controlando o computador' };

let state = 'parada', stopping = false, interruptedAt = 0, mic = false, micNote = '', hearing = false, speak = true, approval = null;

// ------------------------------------------------------------ registro
function add(kind, text) {
  const intro = document.querySelector('.intro');
  if (intro) intro.remove();
  const el = document.createElement('div');
  el.className = kind;
  el.textContent = text;
  const log = $('log');
  log.append(el);
  while (log.children.length > 200) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
  return el;
}

// ------------------------------------------------------------ voz do assistente (vozes instaladas no Windows)
let talking = 0, quiet = null, round = 0, limit = 0, watchdog = null;
function setTalking(n) {
  talking = Math.max(0, n);
  clearTimeout(quiet);
  if (talking) act('speaking', true);
  else quiet = setTimeout(() => act('speaking', false), 700); // espera o eco sumir antes de voltar a ouvir
}
function say(text) {
  if (!speak || state === 'parada') return;
  const u = new SpeechSynthesisUtterance(text);
  const voices = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('pt'));
  u.voice = voices.find(v => v.localService) || voices[0] || null;
  u.lang = 'pt-BR'; u.rate = 1.15;
  const mine = round; // avisos de falas já caladas não contam
  let ended = false;
  const end = () => { if (!ended && mine === round) { ended = true; setTalking(talking - 1); } };
  u.onend = end; u.onerror = end;
  setTalking(talking + 1);
  speechSynthesis.speak(u);
  // se o Windows não avisar que a fala acabou, o microfone não pode ficar ignorado para sempre
  limit = Math.max(limit, Date.now()) + 4000 + text.length * 120;
  clearTimeout(watchdog);
  watchdog = setTimeout(hush, limit - Date.now());
}
function hush() { round++; limit = 0; clearTimeout(watchdog); speechSynthesis.cancel(); setTalking(0); }
speechSynthesis.getVoices(); // o Chromium só carrega a lista depois do primeiro pedido

// ------------------------------------------------------------ estado
function render() {
  document.body.dataset.state = state;
  $('status').textContent = approval ? 'Aguardando sua confirmação' : state === 'pronta' ? (mic ? micNote || (hearing ? 'Ouvindo você…' : 'Ouvindo: pode falar') : 'Sessão ativa, microfone desligado') : LABEL[state];
  document.body.classList.toggle('mic', mic);
  $('btn-mic').classList.toggle('on', mic);
  $('btn-mic').setAttribute('aria-pressed', mic);
  $('btn-int').disabled = state !== 'trabalhando' || stopping;
  $('mini-int').disabled = stopping;
  $('btn-int').textContent = $('mini-int').textContent = stopping ? 'Parando…' : '■ Interromper';
  $('btn-speak').classList.toggle('off', !speak);
  $('btn-speak').setAttribute('aria-pressed', speak);
  $('orb').title = `${$('status').textContent} (arraste para mover)`;
}
function showApproval(a) {
  if (a?.id === approval?.id) return;
  approval = a;
  $('approval').hidden = !a;
  if (!a) return;
  $('ap-title').textContent = a.title;
  $('ap-detail').textContent = a.detail;
  // evita aceitar sem querer um clique que já estava a caminho
  $('ap-yes').disabled = true;
  setTimeout(() => { if (approval === a) $('ap-yes').disabled = false; }, 700);
  say('Preciso da sua confirmação.');
}
function setOpen(open) { document.body.classList.toggle('open', open); $('panel').hidden = !open; $('log').scrollTop = $('log').scrollHeight; }

window.assistant.onEvent((ev) => {
  if (ev.type === 'status') { state = ev.state; stopping = ev.stopping; mic = ev.mic; micNote = ev.micNote; showApproval(ev.approval); render(); }
  else if (ev.type === 'open') setOpen(ev.open);
  else if (ev.type === 'log') add(ev.kind, ev.text);
  else if (ev.type === 'reply') { add('resposta', ev.text); say(ev.text); }
  else if (ev.type === 'partial') $('partial').textContent = ev.text;
  else if (ev.type === 'level') $('vu').firstElementChild.style.width = ev.v + '%';
  else if (ev.type === 'hearing') { hearing = ev.on; render(); }
  else if (ev.type === 'hush') hush();
  else if (ev.type === 'stopped') { hush(); add('aviso', ev.reason || 'Sessão encerrada.'); }
  else if (ev.type === 'micError') {
    const el = add('erro', ev.text + ' ');
    if (ev.code === 'privacidade' || ev.code === 'microfone') {
      const b = document.createElement('button');
      b.textContent = 'Abrir configurações do Windows';
      b.onclick = () => act('speechSettings', ev.code);
      el.append(b);
    }
  }
});

// ------------------------------------------------------------ botões
$('btn-start').onclick = () => act('start');
// o ✕ aparece onde estava o Interromper: o segundo clique de um clique duplo não pode encerrar a sessão
$('btn-stop').onclick = $('mini-stop').onclick = () => { if (Date.now() - interruptedAt > 800) act('stop'); };
for (const b of [$('btn-int'), $('mini-int')]) {
  const go = () => { interruptedAt = Date.now(); act('interrupt'); };
  // já no apertar: uma ação do assistente pode levar o mouse embora antes de o usuário soltar o botão
  b.addEventListener('pointerdown', (e) => { if (e.button === 0) go(); });
  b.addEventListener('click', (e) => { if (e.detail === 0) go(); }); // teclado
}
$('btn-mic').onclick = () => act('mic', !mic);
$('btn-min').onclick = () => act('open', false);
$('btn-speak').onclick = () => { speak = !speak; if (!speak) hush(); act('speak', speak); render(); };
$('ap-yes').onclick = () => approval && act('approve', approval.id, true);
$('ap-no').onclick = () => approval && act('approve', approval.id, false);
$('text').addEventListener('pointerdown', () => act('focus'));
$('text').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  act('text', e.target.value);
  e.target.value = '';
  e.target.blur();
});

// arrastar pelo botão ou pelo cabeçalho; sem movimento, é clique
function draggable(el, onClick) {
  let from = null, moved = false;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || (e.target !== el && e.target.closest('button'))) return;
    from = { x: e.screenX, y: e.screenY }; moved = false;
    el.setPointerCapture(e.pointerId); act('dragStart');
  });
  el.addEventListener('pointermove', (e) => {
    if (!from) return;
    if (!moved && Math.hypot(e.screenX - from.x, e.screenY - from.y) < 5) return;
    moved = true; act('dragMove');
  });
  const end = () => { if (from && moved) act('dragEnd'); from = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  if (onClick) el.addEventListener('click', () => { if (!moved) onClick(); moved = false; });
}
draggable($('orb'), () => act('open', true));
draggable($('head'));
document.addEventListener('contextmenu', (e) => { e.preventDefault(); act('menu'); });

act('ready').then((r) => { state = r.state; speak = r.cfg.speak; setOpen(r.open); render(); });
