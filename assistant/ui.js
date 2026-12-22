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

// ------------------------------------------------------------ voz do assistente
// Cada frase é pedida à voz natural (gerada no computador); se ela não puder, fala a voz instalada no Windows.
let quiet = null, round = 0, line = [], playing = false, audio = null, source = null;
function setTalking(on) {
  clearTimeout(quiet);
  if (on) act('speaking', true);
  else quiet = setTimeout(() => act('speaking', false), 700); // espera o eco sumir antes de voltar a ouvir
}
function say(text) {
  if (!speak || state === 'parada') return;
  const reply = { windows: false };
  for (const part of voiceText.dividir(text)) line.push({ text: part, reply, sound: act('voice', part).catch(() => null) });
  playLine();
}
async function playLine() {
  if (playing || !line.length) return;
  playing = true;
  const mine = round; // muda quando a fala é calada: o que sobrou desta volta não conta mais
  while (line.length) {
    const { text, reply, sound } = line.shift();
    const s = reply.windows ? null : await sound;
    if (mine !== round) return;
    setTalking(true); // só agora: enquanto a frase é gerada, o microfone continua valendo
    if (!s || !await playSound(s)) { if (mine !== round) return; reply.windows = true; await windowsSay(text); } // a resposta não troca de voz duas vezes
    if (mine !== round) return;
  }
  playing = false;
  setTalking(false);
  if (audio) audio.suspend();
}
// devolve false se o som não pôde ser tocado
async function playSound({ rate, pcm }) {
  try {
    const mine = round, n = pcm.byteLength >> 1, view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    audio = audio || new AudioContext();
    await within(audio.resume(), 2000);
    if (mine !== round) return true;
    if (audio.state !== 'running') return false;
    const buf = audio.createBuffer(1, n, rate), ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
    const src = source = audio.createBufferSource();
    src.buffer = buf; src.connect(audio.destination);
    await within(new Promise((done) => { src.onended = done; src.start(); }), n / rate * 1000 + 2000);
    if (source === src) source = null; // uma fala já calada não apaga a seguinte
    return true;
  } catch { return false; }
}
async function windowsSay(text) {
  const u = new SpeechSynthesisUtterance(text);
  const voices = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('pt'));
  u.voice = voices.find(v => v.localService) || voices[0] || null;
  u.lang = 'pt-BR'; u.rate = 1.15;
  const mine = round;
  const ended = await within(new Promise((done) => { u.onend = u.onerror = () => done(true); speechSynthesis.speak(u); }), 4000 + text.length * 120);
  if (!ended && mine === round) speechSynthesis.cancel();
}
// se o fim da fala não for avisado, o microfone não pode ficar ignorado para sempre
const within = (p, ms) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t)); };
function hush() {
  round++; line = []; playing = false;
  act('voiceHush');
  if (source) { try { source.stop(); } catch {} source = null; }
  if (audio) audio.suspend(); // solta o dispositivo de som
  speechSynthesis.cancel();
  setTalking(false);
}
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
