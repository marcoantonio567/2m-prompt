'use strict';
/* 2M Prompt — interface */

// ============================================================ helpers
const $ = (s, r = document) => r.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const now = () => new Date().toISOString();

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (['value', 'checked', 'disabled', 'selected', 'draggable'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// como replaceChildren, mas ignora null/false e achata arrays
function setKids(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false).map(k => (k instanceof Node ? k : String(k))));
}

function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

let toastTimer;
function toast(msg, err = false, ms = null) {
  const t = $('#toast');
  if (msg instanceof Node || Array.isArray(msg)) setKids(t, msg); else t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms || (err ? 6000 : 2600));
}

// 0.0.0.0 não abre no navegador do Windows: troca por 127.0.0.1
const browserUrl = (u) => u.replace('://0.0.0.0', '://127.0.0.1').replace('://[::]', '://127.0.0.1');
const openUrl = (u) => api.openExternal(browserUrl(u));

// Divide "--model opus --add-dir \"C:\\x y\"" em argumentos
function parseArgs(str) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(str || ''))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// ============================================================ constantes
const STATUSES = [
  { id: 'pronto', label: 'Pronto', desc: 'Pode usar quando quiser' },
  { id: 'espera', label: 'Aguardando', desc: 'Antes precisa mudar algo no projeto' },
  { id: 'rascunho', label: 'Rascunho', desc: 'Ainda estou escrevendo' },
  { id: 'usado', label: 'Usado', desc: 'Já foi executado (fica de histórico)' },
];
const ST = Object.fromEntries(STATUSES.map(s => [s.id, s]));
const FILTERS = [
  { id: 'ativos', label: 'Ativos', test: p => p.status !== 'usado' },
  { id: 'pronto', label: 'Prontos', test: p => p.status === 'pronto' },
  { id: 'espera', label: 'Aguardando', test: p => p.status === 'espera' },
  { id: 'rascunho', label: 'Rascunhos', test: p => p.status === 'rascunho' },
  { id: 'usado', label: 'Usados', test: p => p.status === 'usado' },
  { id: 'todos', label: 'Todos', test: () => true },
];
const AGENTS = { claude: 'Claude', codex: 'Codex' };
const CHOICE_NONE = { model: '', effort: '' };

// ============================================================ estado
let state = null;
let bins = {};
let codexModels = []; // [{ id, label, efforts }]
const ui = { filter: 'ativos', source: 'todos', search: '', activeByProject: {} };
const sessions = new Map(); // ptyId -> sessão
const pendingData = new Map(); // dados que chegaram antes da sessão ser registrada

function defaultState() {
  return {
    version: 1,
    projects: [],
    prompts: [],
    currentProjectId: null,
    promptsWidth: 470,
    settings: { claudePath: '', codexPath: '', fontSize: 13, markUsed: true, openBrowserOnRun: false, notifyDone: true },
  };
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.saveState(state).catch(e => toast('Erro ao salvar: ' + e.message, true)), 250);
}

const currentProject = () => state.projects.find(p => p.id === state.currentProjectId) || null;
const projectPrompts = (pid) => state.prompts.filter(p => p.projectId === pid).sort((a, b) => a.order - b.order);
const binFor = (agent) => (state.settings[agent + 'Path'] || '').trim() || bins[agent] || null;
const projectArgs = (project, agent) => parseArgs(project.args?.[agent] || '');

// ============================================================ render: projetos
const projType = (p) => (p.self ? 'node' : p.type || 'django');
// fixados primeiro (este app no topo); o resto na ordem de sempre
function orderedProjects() {
  return state.projects.map((p, i) => [p, i]).sort((a, b) => projRank(a[0]) - projRank(b[0]) || a[1] - b[1]).map(x => x[0]);
}

// o prompt enviado mais recentemente (pela data da última execução)
function lastRunPrompt(ps) {
  let best = null, bestAt = '';
  for (const p of ps) {
    const at = p.runs?.length ? p.runs[p.runs.length - 1].at : '';
    if (at > bestAt) { best = p; bestAt = at; }
  }
  return best;
}

// arrastar projetos: enquanto arrasta, não redesenha a lista (a atividade dos agentes redesenha o tempo todo)
let projDrag = null, projRenderPending = false;
const projRank = (p) => (p.self ? 0 : p.pinned ? 1 : 2);

function renderProjects() {
  if (projDrag) { projRenderPending = true; return; }
  projRenderPending = false;
  const ul = $('#project-list');
  ul.replaceChildren();
  const list = orderedProjects();
  list.forEach((p, i) => {
    const prev = list[i - 1];
    if (prev && (prev.self || prev.pinned) && !(p.self || p.pinned)) ul.append(h('li', { class: 'p-sep' }));
    const ps = projectPrompts(p.id);
    const nPronto = ps.filter(x => x.status === 'pronto').length;
    const nEspera = ps.filter(x => x.status === 'espera').length;
    const nRascunho = ps.filter(x => x.status === 'rascunho').length;
    const nUsado = ps.filter(x => x.status === 'usado').length;
    const live = [...sessions.values()].some(s => s.projectId === p.id && s.alive);
    const srv = djangoSessionOf(p.id);
    const act = projectActivity(p.id);
    // commit pendente: só avisa quando nenhum agente está mexendo (nem esperando você no meio da tarefa)
    const working = act === 'busy' || act === 'wait' || act === 'agent';
    const nGit = working ? 0 : gitPending(p.id);
    const ACT_CHIP = {
      busy: ['⟳ rodando', 'O Claude/Codex está trabalhando'],
      wait: ['● sua vez', 'O agente parou esperando você aprovar ou escolher algo'],
      agent: ['⟳ rodando agente', 'O Claude parou de escrever, mas ainda tem agente(s) rodando em segundo plano'],
      done: ['✓ terminou', 'O agente terminou — abra o projeto para ver'],
    };
    const li = h('li', {
      class: (p.id === state.currentProjectId ? 'active' : '') + (p.self ? ' self' : '') + (p.pinned ? ' pinned' : ''),
      title: p.self ? `${p.path}\nO próprio 2M Prompt: altere com o Claude e clique em ↻ Aplicar mudanças` : p.path,
      onclick: () => selectProject(p.id),
      oncontextmenu: (e) => { e.preventDefault(); editProject(p); },
    },
      h('div', { class: 'p-name' },
        p.self ? h('img', { class: 'self-icon', src: 'icon.png', alt: '' }) : null,
        live && h('span', { class: 'live' + (act === 'busy' || act === 'agent' ? ' busy' : ''), title: act === 'busy' ? 'Rodando' : act === 'agent' ? 'Rodando agente' : 'Sessão aberta' }), h('span', { class: 'p-title' }, p.name),
        act ? h('span', { class: 'p-act ' + act, title: ACT_CHIP[act][1] }, ACT_CHIP[act][0]) : null,
        p.self ? h('span', { class: 'self-tag' }, 'este app') : p.pinned ? h('span', { class: 'pin', title: 'Fixado no topo' }, '📌') : null),
      h('div', { class: 'p-meta' },
        nPronto ? h('span', { class: 'n-pronto' }, `${nPronto} pronto${nPronto > 1 ? 's' : ''}`) : null,
        nEspera ? h('span', { class: 'n-espera' }, `${nEspera} aguardando`) : null,
        nRascunho ? h('span', { class: 'n-rascunho' }, `${nRascunho} rascunho${nRascunho > 1 ? 's' : ''}`) : null,
        !nPronto && !nEspera && !nRascunho
          ? (nUsado && working
            // sem nada pendente, mas o agente ainda está no último prompt enviado
            ? h('span', { class: 'n-running', title: lastRunPrompt(ps) ? `Último prompt: ${lastRunPrompt(ps).title}` : '' },
                act === 'wait' ? 'no último (sua vez)' : 'rodando o último')
            : h('span', { title: nUsado ? `${nUsado} já usado${nUsado > 1 ? 's' : ''}` : '' }, nUsado ? 'nenhum pendente' : 'sem prompts'))
          : null,
        nGit ? h('a', {
          class: 'n-git', href: '#',
          title: `${nGit} arquivo(s) alterado(s) esperando commit — clique para commitar`,
          onclick: (e) => { e.preventDefault(); e.stopPropagation(); selectProject(p.id); gitDialog(); },
        }, `⎇ ${nGit} p/ commit`) : null,
        (() => { const n = window.Fila?.worktreesAtivas?.(p.id) || 0; return n ? h('span', { class: 'n-wt', title: `${n} cartão(ões) do quadro trabalhando em worktree própria (fora da pasta do projeto)` }, `⎇ ${n}`) : null; })(),
        srv ? h('a', { class: 'n-server', href: '#', title: `Abrir ${djangoUrl(srv)} no navegador`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); openUrl(djangoUrl(srv)); } }, `▶ :${srv.port}`) : null,
        p.self && appUpdated ? h('span', { class: 'n-update', title: 'O código mudou: clique em ↻ Aplicar mudanças' }, '⟳ atualizado') : null,
      ),
    );
    projectDnD(li, p);
    ul.append(li);
  });
}

// arrastar para reordenar (só dentro do mesmo grupo: fixados com fixados, o resto com o resto)
function projectDnD(li, p) {
  if (p.self) return; // "este app" fica sempre no topo
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    projDrag = p.id;
    li.classList.add('dragging');
    e.dataTransfer.setData('text/x-project', p.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  li.addEventListener('dragend', () => {
    li.classList.remove('dragging');
    projDrag = null;
    if (projRenderPending) renderProjects();
  });
  const sameGroup = () => {
    const d = state.projects.find(x => x.id === projDrag);
    return d && d.id !== p.id && projRank(d) === projRank(p);
  };
  li.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/x-project') || !sameGroup()) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    li.classList.toggle('drop-after', after);
    li.classList.toggle('drop-before', !after);
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-after', 'drop-before'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    const after = li.classList.contains('drop-after');
    li.classList.remove('drop-after', 'drop-before');
    const dragId = e.dataTransfer.getData('text/x-project');
    if (!dragId || dragId === p.id || !sameGroup()) return;
    const from = state.projects.findIndex(x => x.id === dragId);
    const [moved] = state.projects.splice(from, 1);
    let to = state.projects.findIndex(x => x.id === p.id);
    if (after) to++;
    state.projects.splice(to, 0, moved);
    projDrag = null; // o dragend vem depois; já libera o redesenho
    save();
    renderProjects();
  });
}

function selectProject(id) {
  state.currentProjectId = id;
  save();
  renderAll();
}

// ============================================================ render: prompts
async function renderProjectView() {
  const proj = currentProject();
  if (!proj) {
    $('#project-view').classList.add('hidden');
    $('#no-project').classList.remove('hidden');
    return;
  }
  $('#no-project').classList.add('hidden');
  $('#project-view').classList.remove('hidden');
  $('#proj-name').textContent = proj.name;
  $('#project-view').classList.toggle('is-self', !!proj.self);
  $('#self-badge').classList.toggle('hidden', !proj.self);
  const strip = $('#self-strip');
  strip.classList.toggle('hidden', !proj.self);
  if (proj.self) setKids(strip,
    h('span', null, 'Você está editando o próprio 2M Prompt. Peça as mudanças ao Claude aqui e, quando ele terminar, clique em ',
      h('b', null, '↻ Aplicar mudanças'), '. O app reinicia e as sessões dos outros projetos continuam rodando.'));
  const pathEl = $('#proj-path');
  pathEl.textContent = proj.path || '(sem pasta)';
  const ok = await api.exists(proj.path);
  pathEl.classList.toggle('missing', !ok);
  pathEl.title = ok ? 'Abrir pasta no Explorer' : 'Pasta não encontrada — edite o projeto';
  renderFilterTabs();
  renderPromptList();
  refreshGit();
}

function renderFilterTabs() {
  const proj = currentProject();
  const src = SOURCES.find(x => x.id === ui.source) || SOURCES[0];
  const ps = projectPrompts(proj.id).filter(src.test);
  renderSourceTabs();
  const tabs = $('#filter-tabs');
  tabs.replaceChildren(...FILTERS.map(f => h('button', {
    class: ui.filter === f.id ? 'active' : '',
    onclick: () => { ui.filter = f.id; renderFilterTabs(); renderPromptList(); },
  }, f.label, h('span', { class: 'count' }, ps.filter(f.test).length))));
}

function renderPromptList() {
  const proj = currentProject();
  const ul = $('#prompt-list');
  const f = FILTERS.find(x => x.id === ui.filter);
  const q = ui.search.trim().toLowerCase();
  const src = SOURCES.find(x => x.id === ui.source) || SOURCES[0];
  const all = projectPrompts(proj.id);
  const list = all.filter(src.test).filter(f.test).filter(p => !q || (p.title + '\n' + p.body + '\n' + (p.note || '')).toLowerCase().includes(q));
  ul.replaceChildren(...list.map(promptCard));
  const empty = $('#prompt-empty');
  ul.classList.toggle('hidden', !list.length);
  if (list.length) empty.classList.add('hidden');
  else {
    empty.classList.remove('hidden');
    empty.textContent = all.length === 0
      ? 'Nenhum prompt neste projeto ainda. Clique em “＋ Prompt” (ou Ctrl+N).'
      : q ? 'Nada encontrado para essa busca.' : 'Nenhum prompt neste filtro.';
  }
}

function promptCard(p) {
  const lastRun = p.runs?.length ? p.runs[p.runs.length - 1] : null;
  const meta = lastRun
    ? `usado ${p.runs.length}× · último ${fmtDate(lastRun.at)} (${[AGENTS[lastRun.agent] || lastRun.agent, Models.choiceText(lastRun)].filter(Boolean).join(' · ')})`
    : `criado ${fmtDate(p.createdAt)}`;
  const card = h('li', {
    class: `card st-${p.status}` + (isAI(p) ? ' ia' : ''),
    draggable: true,
    dataset: { id: p.id },
    onclick: (e) => { if (!e.target.closest('button')) editPrompt(p); },
  },
    h('div', { class: 'card-top' },
      h('span', { class: 'drag', title: 'Arraste para reordenar' }, '⋮⋮'),
      h('span', { class: 'card-title' }, p.title || '(sem título)'),
      isAI(p) ? h('span', { class: 'ai-badge', title: aiTooltip(p) }, p.ai?.editado ? '✨ IA · editado' : '✨ IA') : null,
      p.agent ? h('span', { class: 'agent-badge', title: 'Agente, modelo e esforço deste prompt' }, [AGENTS[p.agent], Models.choiceText(p)].filter(Boolean).join(' · ')) : null,
      h('button', { class: `chip st-${p.status}`, title: 'Mudar status', onclick: (e) => statusMenu(e, p) }, ST[p.status].label),
    ),
    p.note ? h('div', { class: 'card-note' + (p.status === 'espera' ? '' : ' neutral') }, h('span', null, p.status === 'espera' ? '⏳' : '📝'), h('span', null, p.note)) : null,
    h('div', { class: 'card-body' }, p.body),
    h('div', { class: 'card-foot' },
      h('span', { class: 'card-meta' }, meta),
      h('div', { class: 'card-actions' },
        h('button', { title: 'Mais ações', onclick: (e) => cardMenu(e, p) }, '⋯'),
        h('button', { class: 'use', title: 'Escolher onde rodar (Shift+clique: manda direto para a sessão aberta com o modelo e o esforço deste prompt, ou abre uma nova)', onclick: (e) => e.shiftKey ? quickUse(p) : runPrompt(p) }, '▶ Usar'),
      ),
    ),
  );
  // arrastar para reordenar
  card.addEventListener('dragstart', (e) => { card.classList.add('dragging'); e.dataTransfer.setData('text/x-prompt', p.id); e.dataTransfer.effectAllowed = 'move'; });
  card.addEventListener('dragend', () => card.classList.remove('dragging'));
  card.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('text/x-prompt')) return;
    e.preventDefault();
    const r = card.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    card.classList.toggle('drop-after', after);
    card.classList.toggle('drop-before', !after);
  });
  card.addEventListener('dragleave', () => card.classList.remove('drop-after', 'drop-before'));
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    const after = card.classList.contains('drop-after');
    card.classList.remove('drop-after', 'drop-before');
    const dragId = e.dataTransfer.getData('text/x-prompt');
    if (dragId && dragId !== p.id) reorder(dragId, p.id, after);
  });
  return card;
}

function reorder(dragId, targetId, after) {
  const ps = projectPrompts(currentProject().id);
  const from = ps.findIndex(x => x.id === dragId);
  const [moved] = ps.splice(from, 1);
  let to = ps.findIndex(x => x.id === targetId);
  if (after) to++;
  ps.splice(to, 0, moved);
  ps.forEach((x, i) => { x.order = i; });
  save();
  renderPromptList();
}

// ============================================================ menus
function showMenu(e, items) {
  e.stopPropagation();
  const m = $('#menu');
  m.replaceChildren(...items.map(it => it === '-' ? h('hr') : h('button', {
    class: it.danger ? 'danger' : '',
    onclick: () => { hideMenu(); it.action(); },
  }, it.icon || null, it.label)));
  m.classList.remove('hidden');
  const r = e.currentTarget.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x = r.left, y = r.bottom + 4;
  if (x + mw > innerWidth - 8) x = innerWidth - mw - 8;
  if (y + mh > innerHeight - 8) y = r.top - mh - 4;
  m.style.left = x + 'px'; m.style.top = y + 'px';
}
function hideMenu() { $('#menu').classList.add('hidden'); }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#menu')) hideMenu(); });

function statusMenu(e, p) {
  showMenu(e, STATUSES.map(s => ({
    icon: h('span', { class: 'sw', style: { background: `var(--st-${s.id})` } }),
    label: s.label + (p.status === s.id ? '  ✓' : ''),
    action: () => { p.status = s.id; p.updatedAt = now(); save(); renderAll(); },
  })));
}

function cardMenu(e, p) {
  const others = state.projects.filter(x => x.id !== p.projectId);
  showMenu(e, [
    { label: '✎  Editar', action: () => editPrompt(p) },
    { label: '⧉  Duplicar', action: () => duplicatePrompt(p) },
    isAI(p) ? { label: '👤  Marcar como meu', action: () => { p.source = 'manual'; save(); renderAll(); } }
            : { label: '✨  Marcar como feito por IA', action: () => { p.source = 'ia'; p.ai = p.ai || { origin: 'ia', at: p.createdAt }; save(); renderAll(); } },
    { label: '📋  Copiar texto', action: () => api.clipboardWrite(p.body).then(() => toast('Texto copiado')) },
    { label: '⇶  Mandar para o quadro de agentes (worktree própria)…', action: () => window.Fila?.novaTarefa({ prompt: p }) },
    ...(others.length ? [{ label: '↪  Mover para outro projeto…', action: () => movePrompt(p) }] : []),
    '-',
    { label: '🗑  Excluir', danger: true, action: () => deletePrompt(p) },
  ]);
}

// ============================================================ modais
const modalStack = [];
function openModal({ title, body, foot, narrow = false, onEsc }) {
  const overlay = h('div', { class: 'overlay' });
  const close = () => { overlay.remove(); const i = modalStack.indexOf(entry); if (i >= 0) modalStack.splice(i, 1); };
  const entry = { close, onEsc: onEsc || close };
  const modal = h('div', { class: 'modal' + (narrow ? ' narrow' : '') },
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'ghost icon-btn', title: 'Fechar (Esc)', onclick: () => entry.onEsc() }, '✕')),
    h('div', { class: 'modal-body' }, body),
    foot ? h('div', { class: 'modal-foot' }, foot) : null,
  );
  overlay.append(modal);
  $('#modal-root').append(overlay);
  modalStack.push(entry);
  return entry;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalStack.length) { e.preventDefault(); modalStack[modalStack.length - 1].onEsc(); return; }
  if (modalStack.length) return;
  if (e.ctrlKey && e.key.toLowerCase() === 'n' && currentProject()) { e.preventDefault(); editPrompt(null); }
  if (e.ctrlKey && e.key.toLowerCase() === 'f' && currentProject()) { e.preventDefault(); $('#search').focus(); }
});

function statusPicker(initial) {
  let value = initial;
  const wrap = h('div', { class: 'status-pick' });
  const draw = () => wrap.replaceChildren(...STATUSES.map(s => h('button', {
    type: 'button', class: `st-${s.id}` + (value === s.id ? ' on' : ''), title: s.desc,
    onclick: () => { value = s.id; draw(); wrap.dispatchEvent(new Event('change')); },
  }, s.label)));
  draw();
  return { el: wrap, get value() { return value; } };
}

// ------------------------------------------------------------ modelo e esforço
// Dois campos que acompanham o agente escolhido. Cada agente lembra a própria escolha,
// então trocar de agente e voltar não perde nada.
const OTHER_MODEL = '__outro';
function modelPicker({ proj, agent, initial = CHOICE_NONE, onChange = () => {} }) {
  const mem = { [agent]: { model: initial.model || '', effort: initial.effort || '' } };
  let typing = false; // "Outro modelo…" escolhido
  const modelSel = h('select');
  const custom = h('input', { type: 'text', class: 'model-custom', placeholder: 'nome completo do modelo' });
  const effortSel = h('select');
  const cur = () => (mem[agent] = mem[agent] || { ...CHOICE_NONE });
  const draw = () => {
    const c = cur();
    const models = Models.modelsFor(agent, codexModels);
    const def = Models.splitArgs(agent, projectArgs(proj, agent));
    const other = typing || (!!c.model && !models.some(m => m.id === c.model));
    const efforts = Models.effortsFor(agent, c.model, codexModels);
    const defLabel = (v) => (v ? `Padrão do projeto (${v})` : `Padrão do ${AGENTS[agent]}`);
    setKids(modelSel, h('option', { value: '' }, defLabel(def.model)),
      models.map(m => h('option', { value: m.id }, m.label)),
      h('option', { value: OTHER_MODEL }, 'Outro modelo…'));
    modelSel.value = other ? OTHER_MODEL : c.model;
    custom.classList.toggle('hidden', !other);
    if (other && custom.value.trim() !== c.model) custom.value = c.model;
    // um esforço guardado que saiu da lista continua aparecendo, para não mudar sozinho
    setKids(effortSel, h('option', { value: '' }, defLabel(def.effort)),
      [...efforts, ...(c.effort && !efforts.includes(c.effort) ? [c.effort] : [])].map(e => h('option', { value: e }, Models.effortLabel(e))));
    effortSel.value = c.effort;
  };
  // ao trocar de modelo, larga um esforço que o novo não aceita
  const dropBadEffort = () => { const c = cur(); if (c.effort && !Models.effortsFor(agent, c.model, codexModels).includes(c.effort)) c.effort = ''; };
  modelSel.onchange = () => {
    typing = modelSel.value === OTHER_MODEL;
    cur().model = typing ? '' : modelSel.value;
    if (typing) custom.value = ''; else dropBadEffort();
    draw(); onChange();
    if (typing) custom.focus();
  };
  custom.oninput = () => { typing = true; cur().model = custom.value.trim(); onChange(); };
  effortSel.onchange = () => { cur().effort = effortSel.value; onChange(); };
  draw();
  // a lista do Codex pode ter mudado desde que o app abriu
  api.codexModels().then(l => { if (JSON.stringify(l) !== JSON.stringify(codexModels)) { codexModels = l; draw(); } }).catch(() => {});
  return {
    modelEl: h('div', null, modelSel, custom), effortEl: effortSel,
    setAgent: (a) => { if (a === agent) return; agent = a; typing = false; custom.value = ''; draw(); },
    get value() { return { ...cur() }; },
    // mensagem de erro, ou null se está tudo certo
    error: () => {
      const { model } = cur();
      if (typing && !model) return 'Digite o nome do modelo ou escolha “Padrão”';
      return model && !Models.validModel(model) ? `“${model}” não parece um nome de modelo` : null;
    },
  };
}

// ------------------------------------------------------------ prompt: editar/criar
// ------------------------------------------------------------ inserir caminho de arquivo/pasta no prompt
// dentro do projeto vira caminho relativo (loja/models.py); fora dele, o caminho completo
function fmtPath(full, proj) {
  const root = (proj?.path || '').replace(/[\\/]+$/, '');
  let out = full;
  if (root && full.toLowerCase().startsWith(root.toLowerCase() + '\\')) out = full.slice(root.length + 1).replace(/\\/g, '/');
  else if (root && full.toLowerCase() === root.toLowerCase()) out = '.';
  return /\s/.test(out) ? `"${out}"` : out;
}
function insertAtCursor(ta, text) {
  const a = ta.selectionStart ?? ta.value.length, b = ta.selectionEnd ?? a;
  const before = ta.value.slice(0, a), after = ta.value.slice(b);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^\s/.test(after) ? ' ' : '';
  ta.value = before + pre + text + post + after;
  const pos = (before + pre + text).length;
  ta.focus(); ta.setSelectionRange(pos, pos);
  ta.dispatchEvent(new Event('input'));
}
function insertPaths(ta, paths, proj) {
  if (!paths.length) return;
  insertAtCursor(ta, paths.map(x => fmtPath(x, proj)).join(paths.length > 2 ? '\n' : ' '));
  toast(paths.length === 1 ? 'Caminho inserido' : `${paths.length} caminhos inseridos`);
}
// rótulo com os botões 📄 Arquivo / 📁 Pasta + arrastar e soltar no campo
function promptLabel(text, ta, proj) {
  ta.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); ta.classList.add('drop'); } });
  ta.addEventListener('dragleave', () => ta.classList.remove('drop'));
  ta.addEventListener('drop', (e) => {
    ta.classList.remove('drop');
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    insertPaths(ta, files.map(f => api.pathForFile(f)).filter(Boolean), proj);
  });
  // Ctrl+V de print (imagem na área de transferência) ou de arquivos copiados no Explorer: insere o caminho
  ta.addEventListener('paste', async (e) => {
    const cd = e.clipboardData;
    if (!cd || cd.getData('text/plain')) return; // texto: colagem normal
    const files = [...(cd.files || [])].map(f => api.pathForFile(f)).filter(Boolean);
    if (files.length) { e.preventDefault(); insertPaths(ta, files, proj); return; }
    if (![...(cd.items || [])].some(it => it.type.startsWith('image/'))) return;
    e.preventDefault();
    const file = await api.clipboardSaveImage();
    if (!file) { toast('Não consegui ler a imagem da área de transferência', true); return; }
    insertAtCursor(ta, fmtPath(file, proj));
    toast('🖼 Print colado — vai junto com o prompt');
  });
  const pick = (kind) => async () => insertPaths(ta, await api.pickPaths(kind, proj?.path), proj);
  return h('div', { class: 'label-row' },
    h('label', null, text),
    h('span', { class: 'path-btns', title: 'Insere o caminho onde está o cursor. Também dá para arrastar arquivos e pastas para o campo.' },
      h('button', { class: 'small ghost', type: 'button', onclick: pick('file') }, '📄 Arquivo'),
      h('button', { class: 'small ghost', type: 'button', onclick: pick('folder') }, '📁 Pasta')));
}

// Título automático "Alteração #N" para prompt salvo sem título. A contagem é
// por projeto e só cresce (fica em proj.altSeq), então excluir um prompt não
// faz o número se repetir.
const ALT_RE = /^Altera[çc][ãa]o #(\d+)$/i;
function nextAltNumber(proj) {
  const used = projectPrompts(proj.id).map(x => +(ALT_RE.exec(x.title || '')?.[1] || 0));
  return Math.max(proj.altSeq || 0, ...used) + 1;
}

function editPrompt(p) {
  const proj = currentProject();
  const isNew = !p;
  const draft = p ? { ...p } : { title: '', body: '', note: '', status: 'pronto', agent: '', model: '', effort: '' };
  const title = h('input', { type: 'text', value: draft.title, placeholder: `Vazio = Alteração #${nextAltNumber(proj)}` });
  const body = h('textarea', { class: 'mono', rows: 12, value: draft.body, placeholder: 'O prompt que será enviado ao Claude / Codex…' });
  const note = h('textarea', { rows: 2, value: draft.note || '', placeholder: 'Ex.: só rodar depois de migrar o banco para Postgres / depois do PR #12' });
  const status = statusPicker(draft.status);
  const agent = h('select', null,
    h('option', { value: '' }, `Padrão do projeto (${AGENTS[proj.defaultAgent || 'claude']})`),
    h('option', { value: 'claude', selected: draft.agent === 'claude' }, 'Claude Code'),
    h('option', { value: 'codex', selected: draft.agent === 'codex' }, 'Codex'),
  );
  const agentNow = () => agent.value || proj.defaultAgent || 'claude';
  const pick = modelPicker({ proj, agent: agentNow(), initial: draft });
  agent.addEventListener('change', () => pick.setAgent(agentNow()));
  // o modelo é de um agente específico: com modelo/esforço escolhido, o prompt fica preso ao agente
  const runWith = () => { const c = pick.value; return { agent: Models.choiceText(c) ? agentNow() : agent.value, ...c }; };
  const noteLabel = h('label', null, 'Quando usar / o que precisa mudar antes');
  const syncNoteLabel = () => {
    noteLabel.textContent = status.value === 'espera' ? 'Aguardando o quê? (aparece em destaque no card)' : 'Quando usar / observações (opcional)';
  };
  status.el.addEventListener('change', syncNoteLabel);
  syncNoteLabel();

  const dirty = () => title.value !== draft.title || body.value !== draft.body || note.value !== (draft.note || '') || status.value !== draft.status || agent.value !== (draft.agent || '')
    || pick.value.model !== (draft.model || '') || pick.value.effort !== (draft.effort || '');
  const doSave = () => {
    if (!body.value.trim()) { toast('O prompt está vazio', true); body.focus(); return false; }
    if (pick.error()) { toast(pick.error(), true); return false; }
    let t = title.value.trim();
    if (!t) { const n = nextAltNumber(proj); proj.altSeq = n; t = `Alteração #${n}`; }
    if (isNew) {
      const ps = projectPrompts(proj.id);
      state.prompts.push({
        id: uid(), projectId: proj.id, title: t, body: body.value, note: note.value.trim(), status: status.value,
        ...runWith(), order: ps.length ? Math.min(...ps.map(x => x.order)) - 1 : 0, createdAt: now(), updatedAt: now(), runs: [],
      });
    } else {
      if (isAI(p) && body.value !== p.body) p.ai = { ...(p.ai || {}), editado: true };
      Object.assign(p, { title: t, body: body.value, note: note.value.trim(), status: status.value, ...runWith(), updatedAt: now() });
    }
    save(); m.close(); renderAll();
    toast(isNew ? 'Prompt salvo' : 'Alterações salvas');
    return true;
  };
  const askClose = async () => {
    if (!dirty() || await api.confirm({ message: 'Descartar as alterações?', ok: 'Descartar' })) m.close();
  };
  [title, body, note].forEach(el => el.addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); doSave(); } }));
  [title, note].forEach(el => el.addEventListener('keydown', e => { if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); doSave(); } }));
  body.addEventListener('keydown', e => { if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); doSave(); } });

  const m = openModal({
    title: isNew ? 'Novo prompt' : 'Editar prompt',
    onEsc: askClose,
    body: [
      p && isAI(p) ? h('div', { class: 'ai-info' },
        h('span', null, '✨ ', h('b', null, 'Escrito por IA'), ` · ${originName(p.ai?.origin)}${p.ai?.at ? ' · ' + fmtDate(p.ai.at) : ''}${p.ai?.editado ? ' · editado por você' : ''}`,
          p.ai?.pedido ? h('div', { class: 'hint', style: { marginTop: '3px' } }, 'Pedido: ', h('i', null, p.ai.pedido)) : null),
        h('button', { class: 'small ghost', title: 'Passa a contar como prompt seu', onclick: () => { p.source = 'manual'; save(); m.close(); renderAll(); editPrompt(p); } }, 'Marcar como meu')) : null,
      h('label', null, 'Título'), title,
      h('label', null, 'Status'), status.el,
      noteLabel, note,
      promptLabel('Prompt', body, proj), body,
      h('div', { class: 'row3 even', style: { marginTop: '4px' } },
        h('div', null, h('label', null, 'Rodar com'), agent),
        h('div', null, h('label', null, 'Modelo'), pick.modelEl),
        h('div', null, h('label', null, 'Esforço'), pick.effortEl),
      ),
    ],
    foot: [
      !isNew ? h('button', { class: 'danger', onclick: () => { m.close(); deletePrompt(p); } }, 'Excluir') : null,
      h('span', { class: 'spacer' }),
      h('span', { class: 'hint' }, h('span', { class: 'kbd' }, 'Ctrl+S'), ' salvar'),
      h('button', { onclick: askClose }, 'Cancelar'),
      !isNew ? h('button', { onclick: () => { if (!doSave()) return; const fresh = state.prompts.find(x => x.id === p.id); if (fresh) runPrompt(fresh); } }, 'Salvar e usar ▶') : null,
      h('button', { class: 'primary', onclick: doSave }, 'Salvar'),
    ],
  });
  setTimeout(() => (isNew ? title : body).focus(), 30);
}

function duplicatePrompt(p) {
  const copy = { ...p, id: uid(), title: p.title + ' (cópia)', status: p.status === 'usado' ? 'pronto' : p.status, runs: [], createdAt: now(), updatedAt: now(), order: p.order + 0.5 };
  state.prompts.push(copy);
  projectPrompts(p.projectId).forEach((x, i) => { x.order = i; });
  save(); renderAll(); toast('Prompt duplicado');
}

async function deletePrompt(p) {
  if (!await api.confirm({ message: `Excluir o prompt “${p.title}”?`, detail: 'Isso não pode ser desfeito.', ok: 'Excluir' })) return;
  state.prompts = state.prompts.filter(x => x.id !== p.id);
  save(); renderAll();
}

function movePrompt(p) {
  const sel = h('select', null, state.projects.filter(x => x.id !== p.projectId).map(x => h('option', { value: x.id }, x.name)));
  const m = openModal({
    title: 'Mover prompt', narrow: true,
    body: [h('label', null, 'Para o projeto'), sel],
    foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: () => { p.projectId = sel.value; p.order = -1; projectPrompts(sel.value).forEach((x, i) => { x.order = i; }); save(); m.close(); renderAll(); toast('Prompt movido'); } }, 'Mover')],
  });
}

// ------------------------------------------------------------ usar prompt
function liveSessionsOf(projectId) {
  return [...sessions.values()].filter(s => s.projectId === projectId && s.alive && (s.kind === 'claude' || s.kind === 'codex'));
}

// sessão aberta que já está no modelo e esforço pedidos (a ativa tem preferência)
function fittingSession(live, activeId, agent, choice) {
  const ok = live.filter(s => Models.sessionFits(s, agent, choice));
  return ok.find(s => s.id === activeId) || ok[0] || null;
}

function runPrompt(p) {
  const proj = state.projects.find(x => x.id === p.projectId);
  const live = liveSessionsOf(proj.id);
  const activeId = ui.activeByProject[proj.id];
  let agent = p.agent || proj.defaultAgent || 'claude';
  const pick = modelPicker({ proj, agent, initial: p, onChange: () => choiceChanged() });
  // destino padrão: uma sessão aberta com o mesmo modelo e esforço (a ativa primeiro), senão uma nova
  const defaultDest = () => { const s = !pick.error() && fittingSession(live, activeId, agent, pick.value); return s ? `s:${s.id}` : 'new'; };
  let dest = defaultDest(), destPicked = false;

  const text = h('textarea', { class: 'mono', rows: 10, value: p.body });
  const markUsed = h('input', { type: 'checkbox', checked: !!state.settings.markUsed });
  const saveEdits = h('input', { type: 'checkbox' });
  const saveEditsLabel = h('label', { class: 'check hidden' }, saveEdits, 'Salvar essas alterações no prompt guardado');
  const choiceEdited = () => agent !== (p.agent || proj.defaultAgent || 'claude') || pick.value.model !== (p.model || '') || pick.value.effort !== (p.effort || '');
  const syncSaveEdits = () => saveEditsLabel.classList.toggle('hidden', text.value === p.body && !choiceEdited());
  text.addEventListener('input', syncSaveEdits);

  const agentSeg = h('div', { class: 'tabs' });
  const destList = h('div', { class: 'dest-list' });
  // trocou agente, modelo ou esforço: a sessão aberta que estava marcada pode não servir mais
  const choiceChanged = () => {
    if (!destPicked || dest.startsWith('s:')) { dest = defaultDest(); destPicked = false; }
    drawDest(); syncSaveEdits();
  };
  const drawAgent = () => agentSeg.replaceChildren(...Object.entries(AGENTS).map(([id, label]) =>
    h('button', { class: agent === id ? 'active' : '', onclick: () => { agent = id; pick.setAgent(id); drawAgent(); choiceChanged(); } }, label)));
  const destItem = (id, title, sub) => h('label', { class: 'dest' + (dest === id ? ' on' : ''), onclick: () => { dest = id; destPicked = true; drawDest(); } },
    h('input', { type: 'radio', name: 'dest', checked: dest === id }),
    h('div', null, h('div', { class: 'd-title' }, title), sub ? h('div', { class: 'd-sub' }, sub) : null));
  const withChoice = () => { const t = Models.choiceText(pick.value); return AGENTS[agent] + (t ? ` (${t})` : ''); };
  const openedWith = (s) => `${AGENTS[s.kind]}, aberta com ${Models.choiceText(s) || 'o modelo e o esforço padrão'}`;
  const drawDest = () => destList.replaceChildren(
    ...live.map(s => destItem(`s:${s.id}`, `Enviar para a sessão aberta: ${s.title}`, !pick.error() && Models.sessionFits(s, agent, pick.value)
      ? `${openedWith(s)} — o prompt é colado e enviado na conversa que já está rodando`
      : `${openedWith(s)} — a conversa continua assim: a escolha acima só vale para sessão nova`)),
    ...live.map(s => destItem(`r:${s.id}`, `Nova sessão do ${withChoice()} no lugar de: ${s.title}`, 'Fecha essa sessão (encerra o que está rodando nela) e abre outra, limpa, já com este prompt')),
    destItem('new', `Nova sessão do ${withChoice()} aqui no app`, `Abre uma aba de terminal na pasta do projeto já com este prompt`),
    destItem('copy', 'Só copiar o texto', 'Para colar onde você quiser'),
  );
  drawAgent(); drawDest();

  const warn = p.status === 'espera'
    ? h('div', { class: 'warn-box' }, '⏳ Este prompt está marcado como ', h('b', null, 'Aguardando'), p.note ? [': ', h('i', null, p.note)] : '', '. Confira se o projeto já está pronto para ele.')
    : p.status === 'usado' && p.runs?.length
      ? h('div', { class: 'warn-box', style: { color: '#9db6e8', background: 'rgba(111,146,216,.08)', borderColor: 'rgba(111,146,216,.35)' } }, `Já usado ${p.runs.length}× — último em ${fmtDate(p.runs[p.runs.length - 1].at)}.`)
      : null;

  const go = async () => {
    const body = text.value;
    if (!body.trim()) { toast('O prompt está vazio', true); return; }
    if (pick.error() && (!/^(s:|copy)/.test(dest) || saveEdits.checked)) { toast(pick.error(), true); return; }
    try {
      const choice = pick.value;
      let used = { agent, ...choice };
      if (dest.startsWith('s:')) {
        const s = sessions.get(Number(dest.slice(2)));
        if (!s || !s.alive) { toast('Essa sessão foi encerrada', true); return; }
        used = { agent: s.kind, model: s.model || '', effort: s.effort || '' };
        sendToSession(s, body);
        activateSession(s.id);
      } else if (dest === 'new') {
        await openSession({ project: proj, kind: agent, prompt: body, title: p.title, choice });
      } else if (dest.startsWith('r:')) {
        const old = sessions.get(Number(dest.slice(2)));
        if (old) await closeSession(old.id, true);
        await openSession({ project: proj, kind: agent, prompt: body, title: p.title, choice });
      } else {
        await api.clipboardWrite(body);
        toast('Texto copiado');
      }
      if (dest !== 'copy') {
        p.runs = p.runs || [];
        p.runs.push({ at: now(), ...used, dest: dest.startsWith('s:') ? 'sessao' : dest.startsWith('r:') ? 'new' : dest });
      }
      if (markUsed.checked) p.status = 'usado';
      if (saveEdits.checked && body !== p.body) p.body = body;
      if (saveEdits.checked && choiceEdited()) {
        const fixed = Models.choiceText(choice) || agent !== (proj.defaultAgent || 'claude'); // tudo padrão: volta a seguir o projeto
        Object.assign(p, { agent: fixed ? agent : '', ...choice });
      }
      p.updatedAt = now();
      save(); m.close(); renderAll();
    } catch (e) {
      toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
    }
  };
  text.addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); go(); } });

  const m = openModal({
    title: `Usar: ${p.title}`,
    body: [
      warn,
      promptLabel('Texto que vai ser enviado (pode ajustar antes; por padrão o prompt guardado não muda)', text, proj), text,
      saveEditsLabel,
      h('div', { class: 'row3 even', style: { marginTop: '4px' } },
        h('div', null, h('label', null, 'Rodar com'), agentSeg),
        h('div', null, h('label', null, 'Modelo'), pick.modelEl),
        h('div', null, h('label', null, 'Esforço'), pick.effortEl)),
      h('label', null, 'Onde rodar'), destList,
      h('label', { class: 'check', style: { marginTop: '12px' } }, markUsed, 'Marcar como “Usado” depois de enviar'),
    ],
    foot: [
      h('span', { class: 'hint' }, h('span', { class: 'kbd' }, 'Ctrl+Enter'), ' executar'),
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: go }, '▶ Executar'),
    ],
  });
  setTimeout(() => text.focus(), 30);
}

// Shift+clique em "Usar": sem diálogo
async function quickUse(p) {
  const proj = state.projects.find(x => x.id === p.projectId);
  const live = liveSessionsOf(proj.id);
  const agent = p.agent || proj.defaultAgent || 'claude';
  const choice = { model: p.model || '', effort: p.effort || '' };
  const s = fittingSession(live, ui.activeByProject[proj.id], agent, choice);
  try {
    if (s) { sendToSession(s, p.body); activateSession(s.id); }
    else await openSession({ project: proj, kind: agent, prompt: p.body, title: p.title, choice });
    p.runs = p.runs || [];
    p.runs.push({ at: now(), agent: s ? s.kind : agent, ...choice, dest: s ? 'sessao' : 'new' });
    if (state.settings.markUsed) p.status = 'usado';
    save(); renderAll();
  } catch (e) { toast(e.message, true); }
}

// prompt que começa com "-" seria lido como opção do CLI
const safePromptArg = (t) => (/^\s*-/.test(t) ? ' ' + t : t);

// ------------------------------------------------------------ projeto
function editProject(proj) {
  const isNew = !proj;
  const d = proj || { name: '', path: '', defaultAgent: 'claude', args: { claude: '', codex: '' } };
  const name = h('input', { type: 'text', value: d.name, placeholder: 'Nome do projeto' });
  const pathIn = h('input', { type: 'text', value: d.path, placeholder: 'C:\\caminho\\do\\projeto' });
  const pick = h('button', { onclick: async () => {
    const f = await api.pickFolder(pathIn.value);
    if (f) { pathIn.value = f; if (!name.value.trim()) name.value = f.split(/[\\/]/).filter(Boolean).pop(); pathIn.dispatchEvent(new Event('change')); }
  } }, 'Escolher…');
  const agent = h('select', null,
    h('option', { value: 'claude', selected: d.defaultAgent === 'claude' }, 'Claude Code'),
    h('option', { value: 'codex', selected: d.defaultAgent === 'codex' }, 'Codex'));
  const aClaude = h('input', { type: 'text', value: d.args?.claude || '', placeholder: 'ex.: --model opus   ou   --permission-mode acceptEdits' });
  const aCodex = h('input', { type: 'text', value: d.args?.codex || '', placeholder: 'ex.: --model gpt-5-codex   ou   --full-auto' });
  aClaude.style.fontFamily = aCodex.style.fontFamily = 'var(--mono)';
  const typeSel = h('select', { disabled: !!d.self },
    h('option', { value: 'django', selected: (d.type || 'django') === 'django' }, 'Django (Python)'),
    h('option', { value: 'node', selected: d.type === 'node' || d.self }, 'Node.js'),
    h('option', { value: 'outro', selected: d.type === 'outro' }, 'Outro'));
  const pinBox = h('input', { type: 'checkbox', checked: !!d.pinned || !!d.self, disabled: !!d.self });
  const dj = d.django || {};
  const pyIn = h('input', { type: 'text', value: dj.python || '', placeholder: 'automático' });
  const manIn = h('input', { type: 'text', value: dj.manageDir || '', placeholder: 'automático' });
  const djPort = h('input', { type: 'text', value: String(dj.port || 8000), inputmode: 'numeric' });
  const djPath = h('input', { type: 'text', value: dj.path || '/', placeholder: '/  ou  /admin/' });
  [pyIn, manIn, djPort, djPath].forEach(el => { el.style.fontFamily = 'var(--mono)'; el.style.fontSize = '12px'; });
  const pyPick = h('button', { onclick: async () => { const f = await api.pickFile(pyIn.value || pathIn.value); if (f) pyIn.value = f; } }, '…');
  const manPick = h('button', { onclick: async () => { const f = await api.pickFolder(manIn.value || pathIn.value); if (f) manIn.value = f; } }, '…');
  const refreshDetect = async () => {
    const det = await api.djangoDetect(pathIn.value.trim());
    const v = det.venvs[0];
    pyIn.placeholder = v ? `automático: ${v.name}\\Scripts\\python.exe${v.hasDjango ? '' : '  (Django não encontrado nele)'}` : 'automático: python do PATH (nenhum venv na pasta)';
    manIn.placeholder = det.manageDirs[0] ? `automático: ${det.manageDirs[0]}` : 'automático: (manage.py não encontrado)';
  };
  pathIn.addEventListener('change', refreshDetect);
  refreshDetect();

  const djSection = h('div', null,
    h('div', { class: 'section-title' }, 'Django'),
    h('label', null, 'Python do projeto (opcional)'), h('div', { class: 'path-pick' }, pyIn, pyPick),
    h('label', null, 'Pasta do manage.py (opcional)'), h('div', { class: 'path-pick' }, manIn, manPick),
    h('div', { class: 'row' }, h('div', null, h('label', null, 'Porta padrão do runserver'), djPort), h('div', null, h('label', null, 'Página do link'), djPath)),
    h('div', { class: 'hint' }, 'Em branco = detecta sozinho (venv / .venv e manage.py na pasta do projeto).'));
  const syncType = () => { djSection.style.display = typeSel.value === 'django' ? '' : 'none'; };
  typeSel.onchange = syncType; syncType();
  // projeto novo: descobre o tipo pela pasta
  if (isNew) pathIn.addEventListener('change', async () => { if (pathIn.value.trim()) { typeSel.value = await api.detectType(pathIn.value.trim()); syncType(); } });
  const doSave = async () => {
    if (!pathIn.value.trim()) { toast('Escolha a pasta do projeto', true); return; }
    if (!await api.exists(pathIn.value.trim())) { toast('Essa pasta não existe', true); return; }
    const data = {
      name: name.value.trim() || pathIn.value.trim().split(/[\\/]/).filter(Boolean).pop(),
      path: pathIn.value.trim(), defaultAgent: agent.value,
      type: d.self ? 'node' : typeSel.value, pinned: d.self ? true : pinBox.checked,
      args: { claude: aClaude.value.trim(), codex: aCodex.value.trim() },
      django: { ...(d.django || {}), python: pyIn.value.trim(), manageDir: manIn.value.trim(), port: validPort(djPort.value) || 8000, path: normPath(djPath.value) },
    };
    if (isNew) {
      const p = { id: uid(), createdAt: now(), ...data };
      state.projects.push(p);
      state.currentProjectId = p.id;
    } else Object.assign(proj, data);
    save(); m.close(); renderAll();
  };
  const m = openModal({
    title: isNew ? 'Novo projeto' : 'Editar projeto', narrow: true,
    body: [
      h('label', null, 'Pasta do projeto'), h('div', { class: 'path-pick' }, pathIn, pick),
      h('label', null, 'Nome'), name,
      h('label', null, 'Agente padrão'), agent,
      h('label', null, 'Argumentos extras do Claude Code (opcional)'), aClaude,
      h('label', null, 'Argumentos extras do Codex (opcional)'), aCodex,
      h('div', { class: 'hint' }, 'Vão em toda sessão aberta neste projeto, antes do prompt.'),
      h('div', { class: 'row' }, h('div', null, h('label', null, 'Tipo do projeto'), typeSel),
        h('div', null, h('label', null, '\u00a0'), h('label', { class: 'check', style: { marginTop: '6px' } }, pinBox, '📌 Fixar no topo'))),
      d.self ? h('div', { class: 'hint' }, 'Este é o próprio 2M Prompt: fica sempre no topo e o botão de rodar aplica as mudanças (reinicia o app).') : null,
      djSection,
    ],
    foot: [
      !isNew ? h('button', { class: 'danger', onclick: () => { m.close(); deleteProject(proj); } }, 'Excluir projeto') : null,
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: doSave }, isNew ? 'Criar' : 'Salvar'),
    ],
  });
  setTimeout(() => (isNew ? pick : name).focus(), 30);
  if (isNew) setTimeout(() => pick.click(), 120);
}

async function deleteProject(proj) {
  const n = projectPrompts(proj.id).length;
  if (!await api.confirm({ message: `Excluir o projeto “${proj.name}”?`, detail: `Os ${n} prompt(s) dele também serão apagados do app (a pasta no disco não é tocada).`, ok: 'Excluir' })) return;
  for (const s of [...sessions.values()]) if (s.projectId === proj.id) closeSession(s.id, true);
  state.prompts = state.prompts.filter(p => p.projectId !== proj.id);
  state.projects = state.projects.filter(p => p.id !== proj.id);
  if (proj.self) state.settings.selfRemoved = true; // não volta sozinho
  state.currentProjectId = orderedProjects()[0]?.id || null;
  save(); renderAll();
}

// ------------------------------------------------------------ configurações
function mcpRow(which, label) {
  const st = h('span', { class: 'st' }, 'verificando…');
  const btn = h('button', { class: 'small', disabled: true }, '…');
  const bin = binFor(which);
  const refresh = async () => {
    if (!bin) { st.textContent = 'não instalado'; st.className = 'st off'; btn.disabled = true; btn.textContent = 'Conectar'; return; }
    const r = await api.ai.mcpStatus({ [which]: bin });
    const on = !!r[which];
    st.textContent = on ? '● conectado' : '○ não conectado'; st.className = 'st ' + (on ? 'on' : 'off');
    btn.disabled = false; btn.textContent = on ? 'Desconectar' : 'Conectar';
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = '…';
      const res = on ? await api.ai.mcpDisconnect(which, bin) : await api.ai.mcpConnect(which, bin);
      if (res.code !== 0) toast(`Falhou: ${res.out.slice(0, 200)}`, true);
      else toast(on ? `${label}: desconectado` : `${label} conectado ao 2M Prompt ✓ (vale para as próximas sessões)`);
      refresh();
    };
  };
  refresh();
  return h('div', { class: 'mcp-row' }, h('b', { style: { minWidth: '100px' } }, label), st, btn);
}

async function openSettings() {
  bins = await api.detectBins();
  const s = state.settings;
  const mkPath = (key, label, detectedPath) => {
    const inp = h('input', { type: 'text', value: s[key] || '', placeholder: detectedPath ? `detectado: ${detectedPath}` : 'não encontrado no PATH — informe o caminho' });
    const btn = h('button', { onclick: async () => { const f = await api.pickFile(inp.value || detectedPath); if (f) inp.value = f; } }, '…');
    return { inp, el: [h('label', null, label), h('div', { class: 'path-pick' }, inp, btn)] };
  };
  const c = mkPath('claudePath', 'Executável do Claude Code', bins.claude);
  const x = mkPath('codexPath', 'Executável do Codex', bins.codex);
  const font = h('input', { type: 'text', value: String(s.fontSize || 13) });
  const mark = h('input', { type: 'checkbox', checked: !!s.markUsed });
  const notify = h('input', { type: 'checkbox', checked: s.notifyDone !== false });
  const dataPath = await api.dataPath();
  const m = openModal({
    title: 'Configurações', narrow: true,
    body: [
      ...c.el, ...x.el,
      h('div', { class: 'hint' }, 'Deixe em branco para usar o que está no PATH.'),
      h('div', { class: 'row' }, h('div', null, h('label', null, 'Fonte do terminal (px)'), font), h('div')),
      h('label', { class: 'check', style: { marginTop: '14px' } }, mark, 'Por padrão, marcar prompt como “Usado” ao executar'),
      h('label', { class: 'check' }, notify, 'Avisar (notificação do Windows) quando o Claude/Codex terminar ou precisar de mim'),
      h('div', { class: 'section-title' }, '✨ Integração com IA'),
      h('div', { class: 'hint' }, 'As sessões do Claude e do Codex abertas pelo 2M Prompt já conseguem salvar prompts aqui (marcados como “feitos por IA”). É só pedir, por exemplo:'),
      h('div', { class: 'ai-example' }, 'sugira 5 prompts para melhorar o cadastro de clientes e salve no 2M Prompt'),
      h('div', { class: 'hint', style: { marginTop: '12px' } }, 'Para funcionar também nas sessões que você abre fora do app (terminal, VS Code…), conecte:'),
      mcpRow('claude', 'Claude Code'), mcpRow('codex', 'Codex'),
      h('label', null, 'Seus dados ficam em'),
      h('div', { class: 'hint', style: { fontFamily: 'var(--mono)', userSelect: 'text' } }, dataPath),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } },
        h('button', { onclick: async () => { const r = await api.exportData(state); if (r) toast('Backup salvo'); } }, '⭳ Exportar backup'),
        h('button', { onclick: importData }, '⭱ Importar backup')),
    ],
    foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: () => {
        s.claudePath = c.inp.value.trim(); s.codexPath = x.inp.value.trim();
        s.fontSize = Math.max(9, Math.min(24, parseInt(font.value, 10) || 13));
        s.markUsed = mark.checked;
        s.notifyDone = notify.checked;
        for (const ss of sessions.values()) { ss.term.options.fontSize = s.fontSize; }
        fitActive();
        save(); m.close(); toast('Configurações salvas');
      } }, 'Salvar')],
  });
}

async function importData() {
  try {
    const data = await api.importData();
    if (!data) return;
    if (!Array.isArray(data.projects) || !Array.isArray(data.prompts)) throw new Error('Arquivo não parece um backup do 2M Prompt');
    const replace = await api.confirm({
      message: 'Como importar?',
      detail: `O backup tem ${data.projects.length} projeto(s) e ${data.prompts.length} prompt(s).\n\nSubstituir = apaga o que existe hoje.\nJuntar = adiciona ao que já existe.`,
      ok: 'Substituir', cancel: 'Juntar',
    });
    if (replace) { state.projects = data.projects; state.prompts = data.prompts; }
    else {
      const have = new Set(state.projects.map(p => p.id));
      const havePr = new Set(state.prompts.map(p => p.id));
      state.projects.push(...data.projects.filter(p => !have.has(p.id)));
      state.prompts.push(...data.prompts.filter(p => !havePr.has(p.id)));
    }
    state.currentProjectId = state.projects[0]?.id || null;
    save(); renderAll(); toast('Importado');
    modalStack.forEach(x => x.close());
  } catch (e) { toast('Falha ao importar: ' + e.message, true); }
}

// ============================================================ terminais
const TERM_THEME = {
  background: '#0e1013', foreground: '#dfe3e8', cursor: '#e0895a', cursorAccent: '#0e1013',
  selectionBackground: '#3a4250', black: '#1c1f24', red: '#e06c75', green: '#8cc570', yellow: '#e5c07b',
  blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d4d8de', brightBlack: '#5c6370',
  brightRed: '#ef7f88', brightGreen: '#a5d68a', brightYellow: '#f0d08e', brightBlue: '#7cc0f7',
  brightMagenta: '#d48ee9', brightCyan: '#6cc9d4', brightWhite: '#ffffff',
};

async function openSession({ project, kind, prompt = null, title = null, extraArgs = [], django = null, ssh = null, choice = CHOICE_NONE }) {
  let bin, args, label, cwd = project.path;
  if (kind === 'shell') {
    // terminal do projeto, já com o venv ativado (se houver)
    const cfg = await resolveDjango(project);
    bin = shellBin();
    args = ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(psEnvLines(cfg).join('\n'))];
    label = cfg.venv ? `Terminal (${cfg.venv.split(/[\\/]/).pop()})` : 'Terminal';
  } else if (kind === 'ssh') {
    bin = bins.ssh;
    args = ['-p', String(ssh.port || 22), '-o', 'ServerAliveInterval=30', `${ssh.user || 'root'}@${ssh.host}`];
    label = `SSH ${ssh.host}`;
  } else if (kind === 'django') {
    bin = shellBin();
    args = ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', psEncode(djangoScript(django.cfg, django.host, django.port))];
    cwd = django.cfg.manageDir;
    label = `Django :${django.port}`;
  } else {
    bin = binFor(kind);
    if (!bin) throw new Error(`Não encontrei o ${AGENTS[kind]}. Informe o caminho em ⚙ Configurações.`);
    args = [...(await mcpArgsFor(kind)), ...Models.applyChoice(kind, projectArgs(project, kind), choice), ...extraArgs];
    label = AGENTS[kind];
  }
  // a linha de comando do Windows tem limite (~32 mil caracteres); prompts gigantes vão por colagem
  let pasteLater = null;
  if (prompt != null) {
    if (prompt.length > 24000) pasteLater = prompt;
    else args = orderArgs(kind, args, safePromptArg(prompt));
  }

  const fullTitle = title ? `${label} · ${title.length > 28 ? title.slice(0, 27) + '…' : title}` : label;
  const ui_ = mountTerm(kind);
  let res;
  try {
    const meta = { projectId: project.id, kind, title: fullTitle, model: choice.model, effort: choice.effort, ...(django ? { port: django.port, host: django.host, path: django.path || '/', ready: false } : {}) };
    res = await api.pty.create({ cwd, bin, args, cols: ui_.term.cols, rows: ui_.term.rows, meta });
  } catch (e) {
    ui_.term.dispose(); ui_.pane.remove(); renderTerminals();
    throw new Error(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
  const s = registerSession(ui_, {
    id: res.id, projectId: project.id, kind, alive: true, title: fullTitle, seen: 0, model: choice.model, effort: choice.effort,
    ...(django ? { port: django.port, host: django.host, path: django.path || '/', ready: false, tail: '' } : {}),
    ...(ssh ? { sshPass: ssh.pass || null, tail: '' } : {}),
  });
  muteActivity(s, 2500); // tela de abertura do Claude/Codex
  if (pasteLater) setTimeout(() => sendToSession(s, pasteLater), 5000);
  activateSession(s.id);
  renderProjects();
  return s;
}

// cria a aba (painel + xterm), já visível para medir o tamanho
function mountTerm(kind) {
  const inner = h('div', { class: 'term-inner' });
  const srvBar = kind === 'django' ? h('div', { class: 'srv-bar' }) : null;
  const pane = h('div', { class: 'term-pane' + (srvBar ? ' with-bar' : '') }, srvBar, inner);
  $('#term-host').append(pane);
  const term = new Terminal({
    fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
    fontSize: state.settings.fontSize || 13, lineHeight: 1.12,
    cursorBlink: true, allowProposedApi: true, scrollback: 10000, theme: TERM_THEME,
    windowsPty: { backend: 'conpty' },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // URLs no terminal viram links (abrem no navegador padrão)
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { ev.preventDefault?.(); openUrl(uri); }));
  term.open(inner);
  // deixa visível antes de medir
  for (const el of document.querySelectorAll('.term-pane')) el.style.display = el === pane ? '' : 'none';
  $('#term-empty').classList.add('hidden');
  try { fit.fit(); } catch {}
  return { term, fit, pane, srvBar };
}

// liga a aba ao processo: teclado, tamanho, servidor e dados que chegaram antes
function registerSession(ui_, info, replay = null) {
  const { term, srvBar } = ui_;
  const kind = info.kind;
  const s = { ...info, term, fit: ui_.fit, pane: ui_.pane, ...(srvBar ? { srvBar } : {}) };
  sessions.set(s.id, s);
  if (replay != null) { term.write(replay); }
  if (srvBar) {
    renderSrvBar(s);
    // garantia: se a mensagem do Django não for reconhecida, percebe quando a porta passa a responder
    const poll = async () => {
      if (!s.alive || s.ready) return;
      if (await api.portOpen(s.port)) { if (s.alive && !s.ready) djangoReady(s); return; }
      setTimeout(poll, 1000);
    };
    if (s.alive && !s.ready) setTimeout(poll, 1500);
  }
  if (pendingData.has(s.id)) { for (const [d, off] of pendingData.get(s.id)) feedSession(s, d, off); pendingData.delete(s.id); }

  term.onData(d => {
    if (!s.alive) return;
    s.lastInput = Date.now();
    if (s.attn) { s.attn = null; activityChanged(); }
    api.pty.write(s.id, d);
  });
  term.onResize(({ cols, rows }) => { if (s.alive) { muteActivity(s, 800); api.pty.resize(s.id, cols, rows); } });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === 'c' && (e.shiftKey || term.hasSelection())) {
      if (term.hasSelection()) { api.clipboardWrite(term.getSelection()); term.clearSelection(); }
      e.preventDefault(); return false;
    }
    if (e.ctrlKey && k === 'v') {
      e.preventDefault();
      api.clipboardRead().then(async (t) => {
        if (t) { term.paste(t); return; }
        // sem texto: se for um print, salva e cola o caminho (o Claude/Codex anexa a imagem)
        const file = await api.clipboardSaveImage();
        if (file) term.paste(/\s/.test(file) ? `"${file}" ` : `${file} `);
      });
      return false;
    }
    if (e.shiftKey && e.key === 'Enter' && kind === 'claude') { api.pty.write(s.id, '\x1b\r'); e.preventDefault(); return false; }
    return true;
  });
  return s;
}

// ------------------------------------------------------------ reconectar sessões (depois de reiniciar o app)
async function restoreSessions() {
  let list = [];
  try { list = await api.pty.list(); } catch { return; }
  let n = 0;
  for (const it of list.sort((a, b) => a.id - b.id)) {
    const m = it.meta || {};
    if (sessions.has(it.id) || !state.projects.find(p => p.id === m.projectId)) continue;
    const ui_ = mountTerm(m.kind);
    const s = registerSession(ui_, {
      id: it.id, projectId: m.projectId, kind: m.kind, alive: it.alive, title: m.title || m.kind, seen: it.end, model: m.model || '', effort: m.effort || '', taskId: m.taskId || null,
      ...(m.kind === 'django' ? { port: m.port, host: m.host, path: m.path || '/', ready: !!m.ready, tail: '' } : {}),
    }, it.buf);
    if (!it.alive) s.term.write(exitMessage(s, it.code));
    // força o Claude/Codex a redesenhar a tela no tamanho novo
    if (it.alive && (m.kind === 'claude' || m.kind === 'codex')) {
      const { cols, rows } = s.term;
      muteActivity(s, 1500); // o redesenho não é trabalho do agente
      api.pty.resize(s.id, Math.max(20, cols - 1), rows);
      setTimeout(() => api.pty.resize(s.id, cols, rows), 150);
    }
    ui.activeByProject[m.projectId] = s.id;
    n++;
  }
  if (!n) return;
  renderTerminals(); renderProjects();
  const vivas = [...sessions.values()].filter(s => s.alive).length;
  toast(`↻ ${n} ${n > 1 ? 'sessões reconectadas' : 'sessão reconectada'}${vivas ? ` (${vivas} rodando)` : ''}`);
}

// ------------------------------------------------------------ o próprio 2M Prompt como projeto
async function ensureSelfProject() {
  const { path: selfPath } = await api.app.selfInfo();
  const norm = (x) => (x || '').toLowerCase().replace(/[\\/]+$/, '');
  let p = state.projects.find(x => x.self) || state.projects.find(x => norm(x.path) === norm(selfPath));
  if (p) {
    p.self = true; p.type = 'node'; p.pinned = true;
    if (norm(p.path) !== norm(selfPath)) p.path = selfPath; // a pasta do app mudou de lugar
  } else {
    if (state.settings.selfRemoved) return;
    p = { id: uid(), name: '2M Prompt', path: selfPath, defaultAgent: 'claude', args: { claude: '', codex: '' },
      type: 'node', self: true, pinned: true, createdAt: now() };
    state.projects.unshift(p);
    if (!state.currentProjectId) state.currentProjectId = p.id;
  }
  save();
}

// ------------------------------------------------------------ reiniciar / atualização do app
function restartApp() {
  const vivas = [...sessions.values()].filter(s => s.alive).length;
  toast(vivas ? `Reiniciando… ${vivas} sessão(ões) continuam rodando` : 'Reiniciando…');
  // salva o que estiver pendente antes de sair
  save();
  setTimeout(() => api.app.restart(), 350);
}
const CODE_NAMES = { 'main.js': 'processo principal', 'preload.js': 'ponte', 'pty-host.js': 'terminais', 'renderer/index.html': 'tela', 'renderer/asking.js': 'tela', 'renderer/models.js': 'tela', 'renderer/app.js': 'tela', 'renderer/styles.css': 'visual' };
let appUpdated = false;   // aviso visível: o código mudou e o Claude já terminou a tarefa
let codeFiles = [];       // arquivos do app que mudaram desde que ele abriu
// o Claude/Codex ainda está mexendo no próprio app (rodando, agente, ou parado pedindo permissão)
function selfWorking() {
  const self = state.projects.find(p => p.self);
  if (!self) return false;
  return [...sessions.values()].some(s => s.projectId === self.id && s.alive && isAgent(s) &&
    (s.busy || s.bgAgents || s.asking || s.attn === 'wait' || ASKING_RE.test(screenText(s))));
}
function showUpdateBar(files) {
  codeFiles = files || [];
  refreshUpdateBar();
  renderProjects(); renderTerminals();
}
// só avisa "pode reiniciar" quando a tarefa terminou; no meio dela o código ainda está mudando
function refreshUpdateBar() {
  const files = codeFiles;
  appUpdated = !!files.length && !selfWorking();
  const bar = $('#update-bar');
  if (!appUpdated) { bar.classList.add('hidden'); return; }
  const parts = [...new Set(files.map(f => CODE_NAMES[f] || f))].join(', ');
  setKids(bar,
    h('div', { class: 'upd-title' }, '⟳ O 2M Prompt foi atualizado'),
    h('div', { class: 'upd-detail', title: files.join('\n') }, `Mudou: ${parts}.`),
    h('button', { class: 'small primary', onclick: restartApp }, '↻ Reiniciar agora'),
    h('div', { class: 'upd-detail' }, 'As sessões continuam rodando.'),
    files.includes('pty-host.js') ? h('div', { class: 'upd-detail warn' }, 'A parte dos terminais só troca quando não houver sessão aberta.') : null);
  bar.classList.remove('hidden');
}

// Cola o texto (bracketed paste, para não enviar linha a linha) e aperta Enter.
function sendToSession(s, text) {
  const t = text.replace(/\r\n/g, '\n');
  s.lastInput = Date.now(); s.attn = null;
  if (s.kind === 'claude' || s.kind === 'codex' || s.term.modes.bracketedPasteMode) api.pty.write(s.id, '\x1b[200~' + t + '\x1b[201~');
  else api.pty.write(s.id, t);
  setTimeout(() => { if (s.alive) { s.lastInput = Date.now(); api.pty.write(s.id, '\r'); } }, Math.min(1500, 250 + t.length / 20));
}

function activateSession(id) {
  const s = sessions.get(id);
  if (!s) return;
  ui.activeByProject[s.projectId] = id;
  renderTerminals();
  document.querySelector('#term-tabs .ttab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  setTimeout(() => s.term.focus(), 0);
}

async function closeSession(id, force = false) {
  const s = sessions.get(id);
  if (!s) return;
  if (s.alive && !force && !await api.confirm({ message: `Encerrar a sessão “${s.title}”?`, detail: 'O processo que está rodando nela será finalizado.', ok: 'Encerrar' })) return;
  api.pty.kill(id);
  s.term.dispose(); s.pane.remove();
  sessions.delete(id);
  if (ui.activeByProject[s.projectId] === id) {
    const rest = [...sessions.values()].filter(x => x.projectId === s.projectId);
    ui.activeByProject[s.projectId] = rest.length ? rest[rest.length - 1].id : null;
  }
  renderTerminals(); renderProjects();
}

function renderTerminals() {
  const proj = currentProject();
  const mine = proj ? [...sessions.values()].filter(s => s.projectId === proj.id) : [];
  let active = proj ? ui.activeByProject[proj.id] : null;
  if (!mine.find(s => s.id === active)) active = mine.length ? mine[mine.length - 1].id : null;
  if (proj) ui.activeByProject[proj.id] = active;
  if (clearSeenAttn()) { renderProjects(); updateWindowTitle(); }

  const actTip = (s) => (s.busy ? ' — rodando…' : s.asking || s.attn === 'wait' ? ' — precisa de você' : s.bgAgents ? ` — rodando ${s.bgAgents} agente${s.bgAgents > 1 ? 's' : ''}${s.bgAgentNames?.length ? ': ' + s.bgAgentNames.join(', ') : ''}…` : s.attn === 'done' ? ' — terminou' : '');
  // sessão de um cartão do quadro: roda numa worktree Git própria, não na pasta principal do projeto.
  // A marca (⎇ + borda tracejada) mostra o LUGAR; o ponto continua mostrando a ATIVIDADE.
  const wtOf = (s) => window.Fila?.sessaoWorktree?.(s) || null;
  const wtTip = (w) => w ? `\n⎇ Worktree do cartão #${w.numero}${w.agente ? ` · agente ${w.agente}` : ''}\nbranch ${w.branch}\n${w.pasta}\n⇄ integração: ${w.integracao}` : '\nPasta principal do projeto';
  $('#term-tabs').replaceChildren(...mine.map(s => { const w = wtOf(s); return h('div', {
    class: `ttab ${s.kind}` + (w ? ' wt' : '') + (s.id === active ? ' active' : '') + (s.alive ? '' : ' dead') + (s.busy ? ' busy' : s.asking || s.attn === 'wait' ? ' attn-wait' : s.bgAgents ? ' agent' : s.attn ? ' attn-' + s.attn : ''),
    title: (s.alive ? s.title + (Models.choiceText(s) ? ` (${Models.choiceText(s)})` : '') + actTip(s) : s.title + ' (encerrada)') + (['claude', 'codex'].includes(s.kind) || w ? wtTip(w) : ''),
    onclick: () => activateSession(s.id),
    onauxclick: (e) => { if (e.button === 1) closeSession(s.id); },
  }, h('span', { class: 'dot' }), w ? h('span', { class: 'wtb' }, '⎇') : null, h('span', { class: 'ttl' }, s.title),
    s.kind === 'django' && s.alive ? h('button', { class: 'x', title: `Abrir ${djangoUrl(s)} no navegador`, onclick: (e) => { e.stopPropagation(); openUrl(djangoUrl(s)); } }, '↗') : null,
    s.kind === 'django' ? h('button', { class: 'x', title: s.alive ? 'Reiniciar (migrate + runserver)' : 'Rodar de novo (migrate + runserver)', onclick: (e) => { e.stopPropagation(); restartDjango(s); } }, '↻') : null,
    h('button', { class: 'x', title: 'Fechar', onclick: (e) => { e.stopPropagation(); closeSession(s.id); } }, '×')); }));

  for (const s of sessions.values()) s.pane.style.display = s.id === active ? '' : 'none';
  $('#term-empty').classList.toggle('hidden', !!active);
  const has = !!proj;
  ['#btn-new-session', '#btn-runserver'].forEach(sel => { $(sel).disabled = !has; });
  const srv = proj && djangoSessionOf(proj.id);
  const rb = $('#btn-runserver');
  const type = proj ? projType(proj) : 'django';
  rb.classList.toggle('hidden', type === 'outro');
  rb.classList.toggle('self-run', !!proj?.self);
  rb.classList.toggle('pulse', !!proj?.self && appUpdated);
  if (proj?.self) {
    rb.textContent = '↻ Aplicar mudanças'; rb.classList.remove('on');
    rb.title = 'Reinicia o 2M Prompt com o código novo. As sessões continuam rodando.';
  } else if (type === 'node') {
    rb.textContent = '▶ npm run…'; rb.classList.remove('on');
    rb.title = 'Rodar um script do package.json num terminal';
  } else {
    rb.textContent = srv ? `● Rodando :${srv.port}` : '▶ Runserver';
    rb.classList.toggle('on', !!srv);
    rb.title = srv ? 'Servidor rodando — clique para reiniciar ou trocar a porta' : 'python manage.py migrate + runserver';
  }
  if (active) requestAnimationFrame(fitActive);
}

function fitActive() {
  const proj = currentProject();
  const s = proj && sessions.get(ui.activeByProject[proj.id]);
  if (s && s.pane.offsetWidth > 0) { try { s.fit.fit(); } catch {} }
}

api.pty.onData((id, d, off) => {
  const s = sessions.get(id);
  if (s) feedSession(s, d, off);
  else {
    if (!pendingData.has(id)) { pendingData.set(id, []); pendingSince.set(id, Date.now()); }
    pendingData.get(id).push([d, off]);
  }
});
// o que não virou aba em 1 minuto não é de nenhuma aba (ex.: o começo da saída de um teste da fila)
const pendingSince = new Map();
setInterval(() => {
  const t = Date.now();
  for (const [id, at] of pendingSince) if (t - at > 60000) { pendingSince.delete(id); if (!sessions.has(id)) pendingData.delete(id); }
}, 30000);
function feedSession(s, d, off) {
  if (off != null && s.seen != null) {
    const end = off + d.length;
    if (end <= s.seen) return;                     // já estava no histórico
    if (off < s.seen) d = d.slice(s.seen - off);   // parte já estava
    s.seen = end;
  }
  sessionOutput(s, d);
}

function sessionOutput(s, d) {
  s.term.write(d);
  trackActivity(s);
  if (s.kind === 'ssh' && s.sshPass) {
    // preenche a senha uma única vez, quando o ssh pedir (se errar, você digita)
    s.tail = (s.tail + d.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')).slice(-300);
    if (/password:\s*$/i.test(s.tail)) { api.pty.write(s.id, s.sshPass + '\r'); s.sshPass = null; }
    return;
  }
  if (s.kind !== 'django' || s.ready) return;
  s.tail = (s.tail + d.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')).slice(-4000);
  if (/development server at https?:\/\//i.test(s.tail.replace(/\r?\n\s*/g, ' '))) djangoReady(s);
}
const exitMessage = (s, code) => (s.kind === 'django'
  ? `\r\n\x1b[33m── servidor parado (código ${code}). Clique em ↻ na aba para rodar de novo (migrate + runserver) ──\x1b[0m\r\n`
  : `\r\n\x1b[90m── processo encerrado (código ${code}). Feche a aba com × ──\x1b[0m\r\n`);
api.pty.onExit((id, code) => {
  const s = sessions.get(id);
  if (!s) return;
  s.alive = false; s.busy = false; s.attn = null; s.asking = null; s.askSeen = 0; s.bgAgents = 0; s.agentGoneAt = 0;
  closeNotice(s);
  if (s.srvBar) renderSrvBar(s);
  s.term.write(exitMessage(s, code));
  renderTerminals(); renderProjects();
});

// ------------------------------------------------------------ atividade das sessões (rodando / terminou)
// Enquanto o Claude ou o Codex trabalham, o "spinner" deles redesenha a tela sem parar.
// Saída contínua = rodando; alguns segundos sem saída = terminou (ou esperando você aprovar algo).
// O que é eco da digitação ou redesenho por mudança de tamanho não conta.
const ACT = { echoMs: 350, gapMs: 1000, startMs: 1200, quietMs: 4000, minTaskMs: 4000 };
const isAgent = (s) => s.kind === 'claude' || s.kind === 'codex';
const muteActivity = (s, ms) => { s.muteUntil = Date.now() + ms; };
// textos que o Claude/Codex mostram quando param para pedir permissão ou uma escolha
const ASKING_RE = /Do you want to|Would you like to|Allow command|Yes, proceed|Press enter to confirm|Enter to select|\(y\/n\)/i;
// Agentes em segundo plano: o rodapé "← 1 agent" do Claude não serve (aparece mesmo sem agente rodando).
// Quem sabe é o histórico da conversa (~/.claude/projects): ver claude:bgAgents no main.js.
async function bgAgentsOf(s, detect) {
  if (s.kind !== 'claude') return [];
  const proj = state.projects.find(p => p.id === s.projectId);
  if (!proj) return [];
  try {
    const r = await api.app.bgAgents(proj.path, s.claudeSid || null, detect);
    if (r?.sid) s.claudeSid = r.sid;
    return r?.running || [];
  } catch { return []; }
}

function trackActivity(s) {
  if (!isAgent(s) || !s.alive) return;
  const t = Date.now();
  if (t < (s.muteUntil || 0) || t - (s.lastInput || 0) < ACT.echoMs) return;
  if (!s.actStart || t - (s.lastOut || 0) > ACT.gapMs) s.actStart = t; // começou um trecho novo de saída
  s.lastOut = t;
  if (s.asking) return; // só está redesenhando a pergunta
  if (!s.busy && t - s.actStart >= ACT.startMs) {
    s.busy = true; s.busySince = s.actStart; s.attn = null; s.agentGoneAt = 0;
    filaAtividade(s, 'trabalhando');
    activityChanged();
  }
}

function screenText(s) {
  const b = s.term.buffer.active;
  const out = [];
  for (let i = b.baseY; i < b.baseY + s.term.rows; i++) // o fim da tela, mesmo com o terminal rolado para cima
    out.push(b.getLine(i)?.translateToString(true) || '');
  return out.join('\n');
}

const sessionVisible = (s) => document.hasFocus() && s.projectId === state.currentProjectId && ui.activeByProject[s.projectId] === s.id;

function finishActivity(s) {
  s.busy = false;
  const asking = ASKING_RE.test(screenText(s));
  if (asking || s.kind !== 'claude') { settleActivity(s, asking); return; }
  // parou de escrever: vê no histórico se ainda tem agente rodando em segundo plano
  s.checkingAgents = true;
  bgAgentsOf(s, true).then(list => {
    s.checkingAgents = false;
    if (s.busy || !s.alive) return; // voltou a trabalhar enquanto olhava
    if (list.length) {
      s.bgAgents = list.length; s.bgAgentNames = list.map(a => a.description).filter(Boolean);
      s.agentGoneAt = 0; s.agentSince = s.agentSince || s.busySince;
      activityChanged();
    } else settleActivity(s, false);
  });
}

// O agente parou numa pergunta (permissão, escolha, plano…) ou acabou de receber a resposta.
function checkAsking(s) {
  const ask = askingOnScreen(screenText(s));
  if (ask && !s.asking) {
    s.askSeen = (s.askSeen || 0) + 1;
    if (s.askSeen < 2) return; // duas olhadas seguidas: não vale tela pela metade nem respondida na hora
    s.asking = { ...ask, since: Date.now(), working: s.busy };
    if (s.busy) { s.busy = false; s.agentSince = s.agentSince || s.busySince; } // a tarefa continua depois da resposta
    if (!sessionVisible(s)) { s.attn = 'wait'; notifyActivity(s, true, 0); }
    filaAtividade(s, 'esperando');
    activityChanged();
  } else if (!ask) {
    s.askSeen = 0;
    if (!s.asking) return;
    const { since, working } = s.asking, t = Date.now();
    s.asking = null;
    if (s.attn === 'wait') s.attn = null;
    closeNotice(s);
    if (s.agentSince) s.agentSince += t - since; // o tempo esperando você não conta como trabalho
    if (working) { s.busy = true; s.busySince = s.lastOut = t; filaAtividade(s, 'trabalhando'); } // volta a trabalhar: ao parar, avisa que terminou
    activityChanged();
  }
}

// terminou de verdade (ou parou pedindo algo): avisa
function settleActivity(s, asking) {
  s.bgAgents = 0; s.bgAgentNames = null; s.agentGoneAt = 0;
  filaAtividade(s, asking ? 'esperando' : 'terminou');
  const dur = (s.lastOut || 0) - (s.agentSince || s.busySince || 0); // conta o tempo dos agentes junto
  if (dur >= ACT.minTaskMs) {
    if (!sessionVisible(s)) {
      s.attn = asking ? 'wait' : 'done';
      notifyActivity(s, asking, dur);
    }
  }
  s.agentSince = 0;
  activityChanged();
  // o agente parou: vê se deixou arquivos para commitar
  const proj = state.projects.find(p => p.id === s.projectId);
  refreshProjectGit(proj).then(ch => { if (ch) renderProjects(); });
}

// sessão de uma tarefa da fila: conta para a fila o que o agente está fazendo
function filaAtividade(s, tipo) {
  if (s.taskId && s.alive) api.fila.atividade(s.taskId, tipo, s.id).catch(() => {});
}

function fmtDur(ms) {
  const sec = Math.round(ms / 1000);
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}min${sec % 60 ? ` ${sec % 60}s` : ''}`;
}

function notifyActivity(s, asking, dur) {
  if (state.settings.notifyDone === false) return;
  const proj = state.projects.find(p => p.id === s.projectId);
  const title = asking ? `${proj?.name || 'Projeto'}: ${AGENTS[s.kind]} precisa de você` : `${proj?.name || 'Projeto'}: ${AGENTS[s.kind]} terminou`;
  const body = asking ? `${s.title} está esperando você${s.asking?.question ? `: ${s.asking.question}` : '.'}` : `${s.title} · trabalhou por ${fmtDur(dur)}`;
  api.app.attention();
  closeNotice(s); // um aviso por sessão; o novo aparece de novo na tela em vez de só trocar o texto
  try {
    const n = s.notice = new Notification(title, { body, icon: 'icon.png', tag: 'sess-' + s.id });
    n.onclick = () => openSessionFromNotice(s.id);
  } catch {}
}

function closeNotice(s) {
  try { s.notice?.close(); } catch {}
  s.notice = null;
}

function openSessionFromNotice(id) {
  const s = sessions.get(id);
  api.app.show();
  if (!s) return;
  if (state.currentProjectId !== s.projectId) selectProject(s.projectId);
  activateSession(id);
}

// "terminou" some quando você olha a aba (com a janela em foco) ou digita nela
function clearSeenAttn() {
  let changed = false;
  for (const s of sessions.values()) if (s.attn && sessionVisible(s)) { s.attn = null; changed = true; }
  return changed;
}

// projeto: precisa de você > rodando > terminou (uma sessão rodando não esconde outra que está parada esperando)
function projectActivity(pid) {
  const mine = [...sessions.values()].filter(s => s.projectId === pid && s.alive && isAgent(s));
  if (mine.some(s => s.asking || s.attn === 'wait')) return 'wait';
  if (mine.some(s => s.busy)) return 'busy';
  if (mine.some(s => s.bgAgents)) return 'agent';
  if (mine.some(s => s.attn === 'done')) return 'done';
  return null;
}

let actRender = 0;
function activityChanged() {
  cancelAnimationFrame(actRender);
  actRender = requestAnimationFrame(() => { refreshUpdateBar(); renderProjects(); renderTerminals(); updateWindowTitle(); });
}

function updateWindowTitle() {
  const all = [...sessions.values()].filter(s => s.alive && isAgent(s));
  const busy = all.filter(s => s.busy || s.bgAgents).length;
  const attn = all.filter(s => s.attn).length;
  document.title = (busy ? `⟳${busy} ` : '') + (attn ? `✓${attn} ` : '') + '2M Prompt';
}

setInterval(() => {
  const t = Date.now();
  for (const s of sessions.values()) {
    if (s.alive && isAgent(s)) checkAsking(s);
    if (s.asking) continue;
    if (s.busy && (!s.alive || t - (s.lastOut || 0) > ACT.quietMs)) finishActivity(s);
    else if (s.bgAgents && !s.busy && !s.checkingAgents) {
      if (!s.alive) { settleActivity(s, false); continue; }
      // agente acabou: normalmente o Claude volta a escrever (vira "rodando"); se ficar quieto, terminou
      if (s.agentGoneAt) { if (t - s.agentGoneAt > ACT.quietMs) settleActivity(s, false); continue; }
      if (t - (s.agentPolled || 0) < 3000) continue;
      s.agentPolled = t; s.checkingAgents = true;
      bgAgentsOf(s, false).then(list => {
        s.checkingAgents = false;
        if (s.busy || !s.bgAgents) return;
        if (!list.length) { s.agentGoneAt = Date.now(); return; }
        if (list.length !== s.bgAgents) { s.bgAgents = list.length; s.bgAgentNames = list.map(a => a.description).filter(Boolean); activityChanged(); }
      });
    }
  }
}, 1000);
window.addEventListener('focus', () => { if (clearSeenAttn()) activityChanged(); });

async function newSession(kind, extraArgs = [], title = null) {
  const proj = currentProject();
  if (!proj) return;
  try { await openSession({ project: proj, kind, extraArgs, title }); }
  catch (e) { toast(e.message, true); }
}

async function newExternal(kind) {
  const proj = currentProject();
  try {
    await api.runExternal({ cwd: proj.path, bin: binFor(kind), args: [...(await mcpArgsFor(kind)), ...projectArgs(proj, kind)], title: `${AGENTS[kind]} · ${proj.name}` });
    toast('Aberto no Windows Terminal');
  } catch (e) { toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true); }
}

// ============================================================ Django
const psq = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const shellBin = () => bins.pwsh || 'powershell.exe';
const validPort = (v) => { const n = parseInt(String(v).trim(), 10); return n >= 1 && n <= 65535 && String(n) === String(v).trim() ? n : null; };
// -EncodedCommand = script em UTF-16LE base64 (evita qualquer problema de aspas)
function psEncode(script) {
  let bin = '';
  for (let i = 0; i < script.length; i++) { const c = script.charCodeAt(i); bin += String.fromCharCode(c & 255, c >> 8); }
  return btoa(bin);
}
const djangoSessionOf = (pid) => [...sessions.values()].find(s => s.projectId === pid && s.kind === 'django' && s.alive) || null;

// junta o que foi configurado no projeto com o que foi detectado na pasta
async function resolveDjango(proj) {
  const det = await api.djangoDetect(proj.path);
  const d = proj.django || {};
  let python, venv = null;
  if (d.python) python = d.python;
  else if (det.venvs[0]) { venv = det.venvs[0].path; python = venv + '\\Scripts\\python.exe'; }
  else python = 'python';
  return { manageDir: d.manageDir || det.manageDirs[0] || null, python, venv, custom: !!d.python, det };
}

function psEnvLines(cfg) {
  const L = ['[Console]::OutputEncoding = [Text.Encoding]::UTF8', "$env:PYTHONIOENCODING = 'utf-8'", "$env:PYTHONUNBUFFERED = '1'"];
  if (cfg.venv) {
    const act = cfg.venv + '\\Scripts\\Activate.ps1';
    L.push(`if (Test-Path -LiteralPath ${psq(act)}) { & ${psq(act)} } else { $env:PATH = ${psq(cfg.venv + '\\Scripts;')} + $env:PATH }`);
  } else if (cfg.custom) {
    const dir = cfg.python.replace(/[\\/][^\\/]*$/, '');
    L.push(`$env:PATH = ${psq(dir + ';' + dir + '\\Scripts;')} + $env:PATH`);
  }
  return L;
}

// migrate e, só se der certo, runserver
function djangoScript(cfg, host, port) {
  const py = `& ${psq(cfg.python)}`;
  const addr = `${host}:${port}`;
  return [
    ...psEnvLines(cfg),
    `Set-Location -LiteralPath ${psq(cfg.manageDir)}`,
    `Write-Host ''`,
    `Write-Host '▸ python manage.py migrate' -ForegroundColor Cyan`,
    `${py} manage.py migrate`,
    `if ($LASTEXITCODE -ne 0) { Write-Host ''; Write-Host '✖ O migrate falhou: o servidor NÃO foi iniciado. Corrija e clique em ↻ na aba.' -ForegroundColor Red; exit $LASTEXITCODE }`,
    `Write-Host ''`,
    `Write-Host '▸ python manage.py runserver ${addr}' -ForegroundColor Cyan`,
    `${py} manage.py runserver ${addr}`,
    `exit $LASTEXITCODE`,
  ].join('\n');
}

async function waitPortFree(port, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!await api.portBusy(port)) return true;
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

async function startDjango(proj, cfg, host, port) {
  const running = djangoSessionOf(proj.id);
  if (running) { await closeSession(running.id, true); await waitPortFree(running.port); }
  // limpa abas de servidor já paradas deste projeto
  for (const s of [...sessions.values()]) if (s.projectId === proj.id && s.kind === 'django' && !s.alive) closeSession(s.id, true);
  try { await openSession({ project: proj, kind: 'django', django: { cfg, host, port, path: proj.django?.path || '/' } }); }
  catch (e) { toast(e.message, true); }
}

// ---------- link do servidor
const normPath = (p) => { p = (p || '/').trim(); if (!p.startsWith('/')) p = '/' + p; return p; };
const djangoUrl = (s) => `http://127.0.0.1:${s.port}${normPath(s.path)}`;
let lanIpsCache = null;

async function djangoReady(s) {
  if (s.ready) return;
  s.ready = true;
  api.pty.meta(s.id, { ready: true });
  renderSrvBar(s);
  const url = djangoUrl(s);
  const projName = state.projects.find(p => p.id === s.projectId)?.name || '';
  if (state.settings.openBrowserOnRun) openUrl(url);
  toast([h('span', null, `🟢 ${projName} no ar: `), h('a', { href: '#', class: 'toast-link', onclick: (e) => { e.preventDefault(); openUrl(url); } }, url)], false, 9000);
}

async function renderSrvBar(s) {
  const bar = s.srvBar;
  if (!bar) return;
  const url = djangoUrl(s);
  const link = (u, label = u) => h('a', { href: '#', class: 'srv-link', title: 'Abrir no navegador', onclick: (e) => { e.preventDefault(); openUrl(u); } }, label);
  const copy = (u) => h('button', { class: 'small ghost', title: 'Copiar link', onclick: () => api.clipboardWrite(u).then(() => toast('Link copiado')) }, '⧉');
  const state_ = !s.alive ? ['off', 'parado'] : s.ready ? ['on', 'no ar'] : ['wait', 'subindo… (migrate)'];
  const lan = [];
  if (s.host === '0.0.0.0' && s.alive) {
    lanIpsCache = lanIpsCache || await api.lanIps();
    for (const ip of lanIpsCache) lan.push(`http://${ip}:${s.port}${normPath(s.path)}`);
  }
  setKids(bar,
    h('span', { class: `srv-dot ${state_[0]}` }), h('span', { class: 'srv-state' }, state_[1]),
    s.alive ? [link(url), copy(url)] : h('span', { class: 'muted' }, url),
    lan.length && s.ready ? h('span', { class: 'srv-lan', title: 'Para abrir no celular / outro PC na mesma rede (o IP precisa estar em ALLOWED_HOSTS)' }, 'rede: ', lan.map(u => link(u))) : null,
    h('span', { class: 'spacer' }),
    srvLogins(s),
    s.alive ? h('button', { class: 'small primary', disabled: !s.ready, onclick: () => openUrl(url) }, '🌐 Abrir') : null,
  );
}

// portas que os outros projetos costumam usar (para não "roubar" a porta deles)
const otherProjectPorts = (pid) => state.projects.filter(p => p.id !== pid && p.django?.port).map(p => p.django.port);

// quem está usando a porta: um projeto do próprio app ou um processo do Windows
async function portOwner(port) {
  const s = [...sessions.values()].find(x => x.kind === 'django' && x.alive && x.port === port);
  if (s) return `“${state.projects.find(p => p.id === s.projectId)?.name || 'outro projeto'}”`;
  const w = await api.whoUsesPort(port);
  return w ? `${w.name || 'um processo'} (PID ${w.pid})` : null;
}

async function restartDjango(s) {
  const proj = state.projects.find(p => p.id === s.projectId);
  const cfg = await resolveDjango(proj);
  if (!cfg.manageDir) { toast('manage.py não encontrado: configure no ✎ do projeto', true); return; }
  let port = s.port;
  if (!s.alive && await api.portBusy(port)) {
    const free = await api.findFreePort(port + 1, otherProjectPorts(proj.id));
    if (!free) { toast(`A porta ${port} está ocupada e não achei outra livre`, true); return; }
    const owner = await portOwner(port);
    toast(`A ${port} está em uso${owner ? ` por ${owner}` : ''}: subindo na ${free}`);
    port = free;
    proj.django = { ...(proj.django || {}), port };
    save();
  }
  await startDjango(proj, cfg, s.host, port);
}

// botão de rodar: Django (runserver), Node.js (scripts do package.json) ou este app (reiniciar)
async function runAction(e) {
  const proj = currentProject();
  if (!proj) return;
  if (proj.self) return restartApp();
  if (projType(proj) !== 'node') return runserverDialog();
  const scripts = await api.nodeScripts(proj.path);
  if (!scripts || !Object.keys(scripts).length) { toast('Não achei scripts no package.json deste projeto', true); return; }
  const prefer = ['dev', 'start', 'serve', 'build', 'test'];
  const names = Object.keys(scripts).sort((a, b) => ((prefer.indexOf(a) + 1) || 99) - ((prefer.indexOf(b) + 1) || 99));
  showMenu(e, names.map(n => ({ label: `▶  npm run ${n}`, action: () => runNodeScript(proj, n) })));
}
async function runNodeScript(proj, script) {
  try {
    const s = await openSession({ project: proj, kind: 'shell', title: `npm run ${script}` });
    setTimeout(() => { if (s.alive) api.pty.write(s.id, `npm run ${script}\r`); }, 1200);
  } catch (err) { toast(err.message, true); }
}

async function runserverDialog() {
  const proj = currentProject();
  if (!proj) return;
  const cfg = await resolveDjango(proj);
  const d = proj.django || {};
  const running = djangoSessionOf(proj.id);
  const avoid = otherProjectPorts(proj.id);
  const portIn = h('input', { type: 'text', inputmode: 'numeric', value: String(running?.port || d.port || 8000), style: { fontFamily: 'var(--mono)', fontSize: '16px', width: '130px' } });
  const hostSel = h('select', null,
    h('option', { value: '127.0.0.1', selected: (d.host || '127.0.0.1') === '127.0.0.1' }, '127.0.0.1: só este computador'),
    h('option', { value: '0.0.0.0', selected: d.host === '0.0.0.0' }, '0.0.0.0: acessível na rede (celular, outro PC)'));
  const autoOpen = h('input', { type: 'checkbox', checked: !!state.settings.openBrowserOnRun });
  const portMsg = h('div', { class: 'hint' });
  let seq = 0;
  const checkPort = async () => {
    const n = ++seq;
    const port = validPort(portIn.value);
    if (!port) { portMsg.className = 'hint err'; portMsg.textContent = 'Porta inválida (1 a 65535)'; return false; }
    if (running && running.port === port) { portMsg.className = 'hint'; portMsg.textContent = 'É a porta do servidor atual: ele será reiniciado.'; return true; }
    portMsg.className = 'hint'; portMsg.textContent = 'verificando…';
    const busy = await api.portBusy(port);
    if (n !== seq) return null;
    if (!busy) {
      const other = state.projects.find(p => p.id !== proj.id && p.django?.port === port);
      portMsg.className = 'hint ok';
      portMsg.textContent = `Porta ${port} livre ✓` + (other ? `  (é a porta de sempre de “${other.name}”, mas ele não está rodando)` : '');
      return true;
    }
    const [owner, free] = await Promise.all([portOwner(port), api.findFreePort(port + 1, avoid)]);
    if (n !== seq) return null;
    portMsg.className = 'hint err';
    setKids(portMsg, `A porta ${port} está em uso${owner ? ` por ${owner}` : ''}. `,
      free ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); portIn.value = String(free); checkPort(); } }, `Usar a ${free}`) : '');
    return false;
  };

  // porta inicial: a de sempre deste projeto se estiver livre; senão a próxima livre
  // (pulando as portas que os outros projetos costumam usar)
  const autoPick = async () => {
    if (running) { portIn.value = String(running.port); return checkPort(); }
    const preferred = d.port || null;
    portMsg.className = 'hint'; portMsg.textContent = 'procurando uma porta livre…';
    if (preferred && !(await api.portBusy(preferred))) { portIn.value = String(preferred); return checkPort(); }
    const free = await api.findFreePort(preferred ? preferred + 1 : 8000, avoid);
    if (!free) return checkPort();
    portIn.value = String(free);
    seq++;
    portMsg.className = 'hint ok';
    if (preferred) {
      const owner = await portOwner(preferred);
      portMsg.textContent = `A ${preferred} (a de sempre) está em uso${owner ? ` por ${owner}` : ''}. Escolhi a ${free}, que está livre ✓`;
    } else portMsg.textContent = `Porta ${free} livre ✓`;
    return true;
  };
  let t;
  portIn.addEventListener('input', () => { clearTimeout(t); t = setTimeout(checkPort, 250); });
  const chipPorts = [8000, 8001, 8002, 8003, 8004, 8080];
  const chips = h('div', { class: 'port-chips' }, chipPorts.map(p => h('button', { dataset: { port: p }, onclick: () => { portIn.value = String(p); checkPort(); } }, p)));
  // risca as que estão ocupadas
  (async () => {
    for (const b of chips.querySelectorAll('button')) {
      const p = Number(b.dataset.port);
      if (running && running.port === p) { b.classList.add('mine'); b.title = 'servidor atual deste projeto'; continue; }
      if (await api.portBusy(p)) { b.classList.add('busy'); portOwner(p).then(o => { b.title = 'em uso' + (o ? ' por ' + o : ''); }); }
      else b.title = 'livre';
    }
  })();

  const pyLabel = cfg.venv ? `${cfg.venv}${cfg.det.venvs[0]?.hasDjango ? '' : '  ⚠ Django não encontrado neste venv'}` : cfg.custom ? cfg.python : 'python do PATH (nenhum venv encontrado na pasta)';
  const info = h('div', { class: 'info-box' },
    h('span', { class: 'k' }, 'manage.py'), h('span', { class: 'v' + (cfg.manageDir ? '' : ' bad') }, cfg.manageDir ? cfg.manageDir + '\\manage.py' : 'não encontrado: configure no ✎ do projeto'),
    h('span', { class: 'k' }, cfg.venv ? 'venv' : 'python'), h('span', { class: 'v' }, pyLabel),
    h('span', { class: 'k' }, 'vai rodar'), h('span', { class: 'v' }, 'migrate  →  runserver (só sobe se o migrate der certo)'),
  );

  const go = async () => {
    if (!cfg.manageDir) { toast('Não encontrei o manage.py deste projeto. Configure no ✎ do projeto.', true); return; }
    const ok = await checkPort();
    if (!ok) return;
    const port = validPort(portIn.value);
    proj.django = { ...(proj.django || {}), port, host: hostSel.value };
    state.settings.openBrowserOnRun = autoOpen.checked;
    save();
    m.close();
    await startDjango(proj, cfg, hostSel.value, port);
  };
  portIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });

  const m = openModal({
    title: running ? `Servidor rodando em :${running.port}` : 'Rodar servidor Django', narrow: true,
    body: [
      running ? h('div', { class: 'warn-box', style: { marginTop: 0 } }, `O servidor atual (:${running.port}) vai ser parado e iniciado de novo, com migrate.`) : null,
      h('label', null, 'Porta'),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, portIn, chips),
      portMsg,
      h('label', null, 'Acesso'), hostSel,
      h('label', { class: 'check', style: { marginTop: '12px' } }, autoOpen, 'Abrir no navegador sozinho quando o servidor subir'),
      info,
    ],
    foot: [
      running ? h('button', { class: 'danger', onclick: () => { m.close(); closeSession(running.id, true); } }, '■ Parar servidor') : null,
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: go }, running ? '↻ Reiniciar' : '▶ Rodar'),
    ],
  });
  autoPick();
  setTimeout(() => { portIn.focus(); portIn.select(); }, 30);
}

// ============================================================ Git
const gitCache = new Map(); // projectId -> { at, info }
const gitDrafts = {};       // rascunho da mensagem por projeto

async function refreshGit(force = false) {
  const proj = currentProject();
  if (!proj) return null;
  const c = gitCache.get(proj.id);
  let info;
  if (!force && c && Date.now() - c.at < 4000) info = c.info;
  else {
    const before = gitPending(proj.id);
    info = await api.git.status(proj.path);
    gitCache.set(proj.id, { at: Date.now(), info });
    if (gitPending(proj.id) !== before) renderProjects();
  }
  if (currentProject()?.id === proj.id) renderGitBadge(info);
  return info;
}

// quantos arquivos esperando commit (usa o último status conhecido)
function gitPending(pid) {
  const i = gitCache.get(pid)?.info;
  return i?.isRepo ? (i.files?.length || 0) : 0;
}

// atualiza o status git de um projeto qualquer (não só o aberto)
async function refreshProjectGit(p) {
  if (!p?.path) return false;
  const before = gitPending(p.id);
  try { gitCache.set(p.id, { at: Date.now(), info: await api.git.status(p.path) }); }
  catch { return false; }
  return gitPending(p.id) !== before;
}

// varre todos os projetos de tempos em tempos para avisar na lista lateral;
// pula os que têm agente trabalhando (o aviso só aparece quando ele para)
let gitScanning = false;
async function scanAllGit() {
  if (gitScanning) return;
  gitScanning = true;
  let changed = false;
  try {
    for (const p of state.projects) {
      if (['busy', 'agent'].includes(projectActivity(p.id))) continue;
      if (await refreshProjectGit(p)) changed = true;
    }
  } finally { gitScanning = false; }
  if (changed) renderProjects();
}

function renderGitBadge(info) {
  const btn = $('#btn-git'), line = $('#proj-git');
  if (!info || !info.isRepo) {
    setKids(btn, '⎇ Git');
    btn.title = 'Esta pasta ainda não é um repositório Git';
    setKids(line, );
    return;
  }
  const n = info.files?.length || 0;
  setKids(btn, '⎇ Commit', n ? h('span', { class: 'git-count' }, n) : null);
  btn.title = n ? `${n} arquivo(s) alterado(s): commit e push` : 'Nada para commitar';
  setKids(line, 
    h('span', { class: 'branch' }, '⎇ ' + (info.branch || '?')),
    info.ahead ? h('span', { class: 'ahead', title: 'Commits locais ainda não enviados (push)' }, `↑${info.ahead}`) : null,
    info.behind ? h('span', { class: 'behind', title: 'Commits no remoto que você ainda não puxou (pull)' }, `↓${info.behind}`) : null,
    n ? h('span', { class: 'changes' }, `${n} alteraç${n === 1 ? 'ão' : 'ões'}`) : h('span', { class: 'clean' }, 'limpo ✓'),
    !info.remotes?.length ? h('span', { class: 'warn' }, 'sem remote') : (!info.upstream && !info.noCommits ? h('span', { class: 'warn' }, 'branch não publicada') : null),
  );
}

function fileStatus(f) {
  if (f.x === '?') return ['N', 'novo (não rastreado)', 'st-new'];
  const c = f.x !== ' ' ? f.x : f.y;
  return ({
    M: ['M', 'modificado', 'st-mod'], A: ['A', 'adicionado', 'st-new'], D: ['D', 'apagado', 'st-del'],
    R: ['R', 'renomeado', 'st-ren'], C: ['C', 'copiado', 'st-ren'], U: ['U', 'em conflito', 'st-del'], T: ['T', 'tipo alterado', 'st-mod'],
  })[c] || [c, c, 'st-mod'];
}

function colorDiff(text) {
  const pre = h('pre', { class: 'git-diff' });
  if (!text.trim()) { pre.append(h('span', { class: 'meta' }, '(sem diferenças de texto)')); return pre; }
  for (const line of text.split('\n')) {
    const cls = /^(\+\+\+|---|diff |index |new file|deleted file|similarity|rename )/.test(line) ? 'meta'
      : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : '';
    pre.append(h('span', { class: cls }, line + '\n'));
  }
  return pre;
}

async function gitDialog() {
  const proj = currentProject();
  if (!proj) return;
  let info = await refreshGit(true);
  const selected = new Set();
  const known = new Set();
  const openDiffs = new Set();
  let busy = false;

  const body = h('div');
  const footBox = h('div', { class: 'foot-box' });
  const logBox = h('pre', { class: 'git-log hidden' });
  const msg = h('textarea', { rows: 3, value: gitDrafts[proj.id] || '', placeholder: 'Mensagem do commit (ex.: Adiciona tela de relatórios de vendas)' });
  msg.addEventListener('input', () => { gitDrafts[proj.id] = msg.value; });
  msg.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); doCommit(true); } });

  const m = openModal({ title: `Git · ${proj.name}`, body, foot: [footBox] });

  const setLog = (text, ok) => {
    logBox.classList.toggle('hidden', !text);
    logBox.classList.toggle('err', ok === false);
    logBox.textContent = text || '';
  };
  const setBusy = (label) => { busy = !!label; draw(label); };

  const syncSelection = () => {
    for (const f of info.files || []) {
      if (!known.has(f.path)) { known.add(f.path); if (!f.suspicious) selected.add(f.path); }
    }
    const cur = new Set((info.files || []).map(f => f.path));
    for (const p of [...selected]) if (!cur.has(p)) selected.delete(p);
  };

  const reload = async () => { info = await refreshGit(true); syncSelection(); draw(); };

  async function doCommit(push) {
    if (busy) return;
    if (suggesting) { toast('Espere o Claude terminar a mensagem'); return; }
    const files = info.files.filter(f => selected.has(f.path));
    if (!files.length) { toast('Selecione pelo menos um arquivo', true); return; }
    if (!msg.value.trim()) { toast('Escreva a mensagem do commit', true); msg.focus(); return; }
    const paths = files.flatMap(f => (f.orig ? [f.path, f.orig] : [f.path]));
    const all = files.length === info.files.length;
    setBusy('Fazendo commit…');
    const c = await api.git.commit(proj.path, { message: msg.value, paths, all });
    if (!c.ok) { setLog(c.log, false); setBusy(null); return; }
    msg.value = ''; gitDrafts[proj.id] = '';
    window.Fila?.verificarIntegracoes?.(); // um commit pode ter integrado uma tarefa do quadro
    if (!push) { toast('Commit feito ✓'); m.close(); refreshGit(true); return; }
    setBusy('Enviando (push)…');
    const p = await api.git.push(proj.path);
    if (!p.ok) {
      setLog(c.log + '\n\n' + p.log + pushHint(p.log), false);
      await reload(); setBusy(null);
      return;
    }
    toast('Commit e push feitos ✓'); m.close(); refreshGit(true);
  }

  async function doPush() {
    if (busy) return;
    setBusy('Enviando (push)…');
    const p = await api.git.push(proj.path);
    setLog(p.log + (p.ok ? '' : pushHint(p.log)), p.ok);
    await reload(); setBusy(null);
    if (p.ok) { toast('Push feito ✓'); m.close(); }
  }

  async function doPull() {
    if (busy) return;
    setBusy('Puxando do remoto (pull)…');
    const r = await api.git.pull(proj.path);
    window.Fila?.verificarIntegracoes?.();
    setLog(r.log + (r.ok ? '' : (/conflict|conflito/i.test(r.log) ? '\n\n→ Deu conflito. Resolva os arquivos marcados (no ＋ Terminal ou pedindo ao Claude) e depois faça o commit.' : '')), r.ok);
    await reload(); setBusy(null);
  }

  // Botão e caixa da mensagem mostram que o Claude está gerando. Fica num estado
  // (e não só no botão) porque qualquer draw() recria o botão.
  let suggesting = false;
  let suggestBtn = null;
  const msgPlaceholder = msg.placeholder;
  function paintSuggest() {
    if (suggestBtn) {
      suggestBtn.classList.toggle('thinking', suggesting);
      suggestBtn.disabled = suggesting || busy || !(info.files || []).length;
      setKids(suggestBtn, ...(suggesting ? [h('span', { class: 'spin' }), 'Claude escrevendo…'] : ['✨ Sugerir com Claude']));
    }
    msg.classList.toggle('thinking', suggesting);
    msg.readOnly = suggesting;
    msg.placeholder = suggesting ? 'Lendo o diff e escrevendo a mensagem…' : msgPlaceholder;
  }

  async function doSuggest() {
    if (suggesting) return;
    const paths = info.files.filter(f => selected.has(f.path)).map(f => f.path);
    if (!paths.length) { toast('Selecione os arquivos primeiro', true); return; }
    suggesting = true; paintSuggest();
    let r;
    try { r = await api.git.suggest(proj.path, { paths, claudeBin: binFor('claude') }); }
    catch (e) { r = { ok: false, log: String(e?.message || e) }; }
    suggesting = false; paintSuggest();
    if (r.ok) { msg.value = r.message; gitDrafts[proj.id] = r.message; msg.focus(); }
    else toast('Não consegui gerar: ' + (r.log || '').slice(0, 200), true);
  }

  function draw(busyLabel = null) {
    // ---------- não é repositório
    if (!info.isRepo) {
      setKids(body, 
        h('p', null, 'Esta pasta ainda não é um repositório Git.'),
        h('button', { onclick: async () => { const r = await api.git.init(proj.path); setLog(r.log, r.ok); await reload(); } }, 'Inicializar repositório (git init)'),
        logBox,
      );
      setKids(footBox, h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Fechar'));
      return;
    }
    const files = info.files || [];
    const noRemote = !info.remotes?.length;
    const canPush = !info.noCommits && (info.ahead > 0 || (!info.upstream && !noRemote));

    // ---------- cabeçalho: branch / ahead / behind
    const head = h('div', { class: 'git-head' },
      h('span', null, '⎇ ', h('b', null, info.branch || '?')),
      info.upstream ? h('span', { class: 'muted' }, '→ ' + info.upstream) : h('span', { class: 'muted' }, noRemote ? 'sem remote' : 'branch ainda não publicada'),
      info.ahead ? h('span', { class: 'ahead' }, `↑${info.ahead} p/ enviar`) : null,
      info.behind ? h('span', { class: 'behind' }, `↓${info.behind} p/ puxar`) : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'small', title: 'Atualizar', disabled: busy, onclick: reload }, '⟳'),
      !noRemote ? h('button', { class: 'small', title: 'git pull', disabled: busy, onclick: doPull }, '⭳ Pull') : null,
    );

    // ---------- remote
    let remoteBox = null;
    if (noRemote) {
      const url = h('input', { type: 'text', placeholder: 'https://github.com/usuario/repositorio.git' });
      url.style.fontFamily = 'var(--mono)'; url.style.fontSize = '12px';
      remoteBox = h('div', { class: 'warn-box', style: { marginTop: 0, marginBottom: '12px' } },
        h('div', { style: { marginBottom: '6px' } }, 'Este repositório não tem remote: o push não tem para onde ir. Cole a URL do repositório (GitHub etc.):'),
        h('div', { class: 'path-pick' }, url, h('button', {
          onclick: async () => {
            if (!url.value.trim()) return;
            const r = await api.git.addRemote(proj.path, url.value);
            setLog(r.ok ? `Remote "origin" adicionado: ${url.value.trim()}` : r.log, r.ok);
            await reload();
          },
        }, 'Adicionar')));
    }
    const behindWarn = info.behind
      ? h('div', { class: 'warn-box', style: { marginTop: 0, marginBottom: '12px' } }, `O remoto tem ${info.behind} commit(s) que você ainda não tem. Faça ⭳ Pull antes do push para não ser recusado.`)
      : null;

    // ---------- arquivos
    let filesBox;
    if (!files.length) {
      filesBox = h('div', { class: 'git-empty' }, info.ahead ? `Nada novo para commitar. Há ${info.ahead} commit(s) esperando o push.` : 'Nada para commitar: tudo limpo ✓');
    } else {
      const allChk = h('input', { type: 'checkbox', checked: selected.size === files.length, onchange: (e) => { files.forEach(f => (e.target.checked ? selected.add(f.path) : selected.delete(f.path))); draw(); } });
      allChk.indeterminate = selected.size > 0 && selected.size < files.length;
      const sus = files.filter(f => f.suspicious);
      const list = h('div', { class: 'git-files' });
      for (const f of files) {
        const [letter, label, cls] = fileStatus(f);
        const row = h('div', { class: 'git-file' + (f.suspicious ? ' sus' : '') },
          h('input', { type: 'checkbox', checked: selected.has(f.path), onchange: (e) => { e.target.checked ? selected.add(f.path) : selected.delete(f.path); draw(); } }),
          h('span', { class: `fs ${cls}`, title: label }, letter),
          h('span', {
            class: 'fp', title: (f.orig ? `${f.orig} → ` : '') + f.path + ' (clique para ver o diff)',
            onclick: () => { openDiffs.has(f.path) ? openDiffs.delete(f.path) : openDiffs.add(f.path); draw(); },
          }, f.orig ? `${f.orig} → ${f.path}` : f.path),
          f.suspicious ? h('span', { class: 'sus-tag', title: 'Parece algo que não deveria ir para o Git (venv, .env, banco, cache…). Por isso veio desmarcado. Considere colocar no .gitignore.' }, '⚠ .gitignore?') : null,
        );
        list.append(row);
        if (openDiffs.has(f.path)) {
          const holder = h('div', { class: 'git-diff-holder' }, h('pre', { class: 'git-diff' }, h('span', { class: 'meta' }, 'carregando…')));
          list.append(holder);
          if (f.x === '?') setKids(holder, h('pre', { class: 'git-diff' }, h('span', { class: 'meta' }, f.path.endsWith('/') ? 'Pasta nova com arquivos ainda não rastreados.' : 'Arquivo novo (ainda não rastreado): entra inteiro no commit.')));
          else api.git.diff(proj.path, f.path).then(t => setKids(holder, colorDiff(t)));
        }
      }
      filesBox = [
        h('div', { class: 'git-files-head' },
          h('label', { class: 'check', style: { margin: 0, fontSize: '12px' } }, allChk, `${selected.size} de ${files.length} arquivo(s) selecionado(s)`),
          sus.length ? h('span', { class: 'sus-note' }, `${sus.length} desmarcado(s) por segurança · `,
            h('a', {
              href: '#', title: 'Acrescenta esses itens ao .gitignore para eles pararem de aparecer',
              onclick: async (e) => {
                e.preventDefault();
                const pats = sus.map(f => ignorePattern(f.path));
                const r = await api.git.ignore(proj.path, pats);
                setLog(r.ok ? (r.added.length ? 'Adicionado ao .gitignore:\n' + r.added.join('\n') + '\n\n(o próprio .gitignore aparece agora na lista: inclua ele no commit)' : 'Esses padrões já estavam no .gitignore.') : r.log, r.ok);
                await reload();
              },
            }, 'adicionar ao .gitignore')) : null),
        list,
      ];
    }

    // ---------- mensagem
    suggestBtn = h('button', { class: 'small ghost suggest-btn', title: 'Gera a mensagem a partir do diff usando o Claude Code (modelo Haiku)', onclick: doSuggest });
    paintSuggest();
    const msgBlock = files.length ? [
      h('div', { class: 'msg-row' }, h('label', null, 'Mensagem do commit'), suggestBtn),
      msg,
    ] : null;

    setKids(body, head, remoteBox, behindWarn, filesBox, msgBlock, logBox);

    // ---------- rodapé
    setKids(footBox, 
      busyLabel ? h('span', { class: 'busy' }, h('span', { class: 'spin' }), busyLabel) : h('span', { class: 'hint' }, files.length ? [h('span', { class: 'kbd' }, 'Ctrl+Enter'), ' commit e push'] : ''),
      h('span', { class: 'spacer' }),
      h('button', { disabled: busy, onclick: () => m.close() }, 'Fechar'),
      files.length ? h('button', { disabled: busy || !selected.size, onclick: () => doCommit(false) }, 'Só commit') : null,
      files.length ? h('button', { class: 'primary', disabled: busy || !selected.size || noRemote, title: noRemote ? 'Adicione um remote primeiro' : '', onclick: () => doCommit(true) }, '✓ Commit e push') : null,
      canPush ? h('button', { class: selected.size ? '' : 'primary', disabled: busy || noRemote, title: 'Envia os commits que já existem, sem criar um novo', onclick: doPush }, info.ahead ? `⇡ Só push (${info.ahead} commit${info.ahead > 1 ? 's' : ''})` : '⇡ Publicar branch') : null,
    );
  }

  syncSelection();
  draw();
  if (info.files?.length) setTimeout(() => msg.focus(), 30);
  // atualiza o ↓behind em segundo plano
  if (info.isRepo && info.remotes?.length) api.git.fetch(proj.path).then(r => { if (r.ok && !busy && modalStack.length) reload(); });
}

// transforma caminhos "suspeitos" em padrões de .gitignore
function ignorePattern(file) {
  const f = file.replace(/\\/g, '/');
  if (/(^|\/)__pycache__(\/|$)/.test(f) || /\.pyc$/.test(f)) return '__pycache__/';
  const dir = f.match(/(^|\/)(\.?venv|env|virtualenv|node_modules|\.idea|staticfiles|media)(\/|$)/);
  if (dir) return dir[2] + '/';
  if (/(^|\/)db\.sqlite3/.test(f)) return 'db.sqlite3';
  if (/(^|\/)\.env(\.|$)/.test(f)) return f.split('/').pop();
  if (/\.log$/.test(f)) return '*.log';
  if (/\.(sqlite3|db)$/.test(f)) return '*.' + f.split('.').pop();
  return f;
}

function pushHint(log) {
  if (/rejected|fetch first|non-fast-forward|recusad/i.test(log)) return '\n\n→ O remoto tem commits que você não tem. Clique em ⭳ Pull e depois em ⇡ Push.';
  if (/Authentication failed|could not read Username|403|Permission denied/i.test(log)) return '\n\n→ Problema de login no remoto. Rode um "git push" no ＋ Terminal uma vez para fazer o login (o Windows guarda a credencial).';
  return '';
}

// ============================================================ acessos (VPS e logins do sistema)
// as senhas ficam criptografadas com a conta do Windows (DPAPI); nunca em texto puro no arquivo de dados
const HOST_RE = /^[A-Za-z0-9_.:\[\]-]+$/;
const USER_RE = /^[A-Za-z0-9_.@-]+$/;

function secretInput(placeholder) {
  const inp = h('input', { type: 'password', placeholder, autocomplete: 'off', spellcheck: false });
  const eye = h('button', { class: 'small ghost', type: 'button', title: 'Mostrar / esconder', onclick: () => { inp.type = inp.type === 'password' ? 'text' : 'password'; eye.textContent = inp.type === 'password' ? '👁' : '🙈'; } }, '👁');
  const copy = h('button', { class: 'small ghost', type: 'button', title: 'Copiar senha (some da área de transferência em 45 s)', onclick: () => { if (inp.value) api.secret.copyPlain(inp.value).then(() => toast('Senha copiada (some em 45 s)')); } }, '⧉');
  return { inp, el: h('div', { class: 'secret-row' }, inp, eye, copy) };
}

async function fillSecret(field, enc) {
  if (!enc) return;
  const plain = await api.secret.decrypt(enc);
  if (plain == null) { field.inp.placeholder = 'senha salva em outro computador: digite de novo'; field.inp.classList.add('bad'); field.keep = enc; }
  else field.inp.value = plain;
}
async function encSecret(field) {
  if (field.inp.value) return api.secret.encrypt(field.inp.value);
  return field.keep || '';
}

async function accessDialog(proj) {
  if (!proj) return;
  const v = proj.vps || {};
  const host = h('input', { type: 'text', value: v.host || '', placeholder: 'ex.: 203.0.113.10 ou meusite.com.br', spellcheck: false });
  const port = h('input', { type: 'number', value: v.port || 22, min: 1, max: 65535 });
  const user = h('input', { type: 'text', value: v.user || 'root', placeholder: 'root', spellcheck: false });
  const vpass = secretInput('senha do SSH (deixe vazio se usa chave)');
  const vnote = h('input', { type: 'text', value: v.note || '', placeholder: 'opcional: pasta do projeto no servidor, serviço, painel…' });
  await fillSecret(vpass, v.passEnc);

  const logins = [];
  const list = h('div', { class: 'login-list' });
  const addLogin = async (l = {}) => {
    const r = {
      id: l.id || uid(),
      label: h('input', { type: 'text', value: l.label || '', placeholder: 'ex.: Admin, Usuário de teste' }),
      url: h('input', { type: 'text', value: l.url || '', placeholder: 'ex.: http://127.0.0.1:8000/admin/  ou  https://meusite.com.br/login', spellcheck: false }),
      user: h('input', { type: 'text', value: l.user || '', placeholder: 'usuário ou e-mail', spellcheck: false }),
      pass: secretInput('senha'),
    };
    await fillSecret(r.pass, l.passEnc);
    const linkUrl = () => r.url.value.trim() || (djangoSessionOf(proj.id) ? djangoUrl(djangoSessionOf(proj.id)) : '');
    r.el = h('div', { class: 'login-item' },
      h('div', { class: 'row', style: { gridTemplateColumns: '1fr 2fr' } }, h('div', null, h('label', null, 'Nome'), r.label), h('div', null, h('label', null, 'Link de entrada'), r.url)),
      h('div', { class: 'row' },
        h('div', null, h('label', null, 'Usuário'), h('div', { class: 'secret-row' }, r.user,
          h('button', { class: 'small ghost', type: 'button', title: 'Copiar usuário', onclick: () => r.user.value && api.clipboardWrite(r.user.value).then(() => toast('Usuário copiado')) }, '⧉'))),
        h('div', null, h('label', null, 'Senha'), r.pass.el)),
      h('div', { class: 'login-actions' },
        h('button', { class: 'small', type: 'button', onclick: () => { const u = linkUrl(); if (!u) return toast('Informe o link de entrada', true); openUrl(/^https?:\/\//i.test(u) ? u : 'http://' + u); } }, '🌐 Abrir'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'small danger ghost', type: 'button', onclick: () => { logins.splice(logins.indexOf(r), 1); r.el.remove(); } }, 'Remover')));
    logins.push(r); list.append(r.el);
  };
  for (const l of proj.logins || []) await addLogin(l);
  if (!logins.length) await addLogin({ label: 'Admin' });

  const sshNow = async () => {
    const cfg = await collectVps();
    if (!cfg) return;
    m.close(); renderAll();
    connectSsh(proj);
  };
  const collectVps = async () => {
    const hv = host.value.trim(), uv = user.value.trim(), pv = Number(port.value) || 22;
    if (hv && (!HOST_RE.test(hv) || hv.startsWith('-'))) { toast('IP/host inválido', true); host.focus(); return null; }
    if (uv && (!USER_RE.test(uv) || uv.startsWith('-'))) { toast('Usuário inválido', true); user.focus(); return null; }
    if (pv < 1 || pv > 65535) { toast('Porta inválida', true); port.focus(); return null; }
    proj.vps = hv ? { host: hv, port: pv, user: uv || 'root', passEnc: await encSecret(vpass), note: vnote.value.trim() } : null;
    proj.logins = [];
    for (const r of logins) {
      if (!r.label.value.trim() && !r.url.value.trim() && !r.user.value.trim() && !r.pass.inp.value && !r.pass.keep) continue;
      proj.logins.push({ id: r.id, label: r.label.value.trim() || 'Login', url: r.url.value.trim(), user: r.user.value.trim(), passEnc: await encSecret(r.pass) });
    }
    save();
    return true;
  };

  const body = h('div', null,
    h('div', { class: 'section-title', style: { marginTop: 0 } }, '🖥 VPS / servidor'),
    h('div', { class: 'row3' },
      h('div', null, h('label', null, 'IP ou domínio'), host),
      h('div', null, h('label', null, 'Porta SSH'), port),
      h('div', null, h('label', null, 'Usuário'), user)),
    h('label', null, 'Senha'), vpass.el,
    h('label', null, 'Observação'), vnote,
    h('div', { class: 'login-actions', style: { marginTop: '10px' } },
      h('button', { class: 'small run', type: 'button', disabled: !bins.ssh, title: bins.ssh ? 'Abre um terminal SSH aqui no app e preenche a senha sozinho' : 'OpenSSH (ssh.exe) não encontrado no Windows', onclick: sshNow }, '▶ Conectar via SSH'),
      h('button', { class: 'small ghost', type: 'button', onclick: () => {
        const hv = host.value.trim(); if (!hv) return toast('Informe o IP', true);
        const pv = Number(port.value) || 22;
        api.clipboardWrite(`ssh ${pv !== 22 ? `-p ${pv} ` : ''}${user.value.trim() || 'root'}@${hv}`).then(() => toast('Comando copiado'));
      } }, '⧉ copiar comando ssh')),
    h('div', { class: 'section-title' }, '🔐 Logins do sistema'),
    h('div', { class: 'hint' }, 'Usuários para entrar no sistema que você está criando (admin, usuário de teste, produção…). Eles também aparecem na barra do Runserver.'),
    list,
    h('button', { class: 'small', type: 'button', style: { marginTop: '8px' }, onclick: () => addLogin() }, '＋ Adicionar login'),
    h('div', { class: 'info-box', style: { marginTop: '14px' } }, '🔒 As senhas ficam criptografadas com a sua conta do Windows. Não vão em texto puro para o arquivo de dados nem para a IA. Um backup exportado só abre as senhas neste computador.'),
  );
  const m = openModal({
    title: `🔑 Acessos · ${proj.name}`, body,
    foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'),
      h('button', { class: 'primary', onclick: async () => { if (await collectVps()) { m.close(); renderAll(); toast('Acessos salvos'); } } }, 'Salvar')],
  });
  setTimeout(() => (host.value ? logins[0]?.user : host).focus(), 30);
}

async function connectSsh(proj) {
  const v = proj.vps;
  if (!v?.host) return accessDialog(proj);
  if (!bins.ssh) return toast('OpenSSH (ssh.exe) não encontrado. Instale em Configurações do Windows → Recursos opcionais → Cliente OpenSSH.', true, 8000);
  const pass = v.passEnc ? await api.secret.decrypt(v.passEnc) : '';
  try {
    await openSession({ project: proj, kind: 'ssh', ssh: { ...v, pass: pass || '' } });
  } catch (e) { toast(e.message, true); }
}

// link de login local (127.0.0.1/localhost) segue a porta em que o servidor subiu de fato
function loginUrlFor(s, l) {
  const base = `http://127.0.0.1:${s.port}`;
  if (!l.url) return djangoUrl(s);
  try {
    const u = new URL(/^https?:\/\//i.test(l.url) ? l.url : 'http://' + l.url);
    if (/^(127\.0\.0\.1|localhost|0\.0\.0\.0)$/i.test(u.hostname)) return base + u.pathname + u.search;
    return u.href;
  } catch { return djangoUrl(s); }
}
// logins na barra do runserver: copiar usuário/senha rápido
function srvLogins(s) {
  const proj = state.projects.find(p => p.id === s.projectId);
  const ls = (proj?.logins || []).filter(l => l.user || l.passEnc);
  if (!ls.length || !s.alive) return null;
  return h('span', { class: 'srv-logins' }, ls.slice(0, 3).map(l => h('span', { class: 'srv-login', title: `${l.label}: ${l.user}` },
    h('a', { href: '#', class: 'srv-link', title: 'Abrir a página de login neste servidor', onclick: (e) => { e.preventDefault(); openUrl(loginUrlFor(s, l)); } }, '🔐 ' + l.label),
    l.user ? h('button', { class: 'small ghost', title: `Copiar usuário (${l.user})`, onclick: () => api.clipboardWrite(l.user).then(() => toast('Usuário copiado')) }, 'usuário') : null,
    l.passEnc ? h('button', { class: 'small ghost', title: 'Copiar senha (some em 45 s)', onclick: () => api.secret.copy(l.passEnc).then(ok => toast(ok ? 'Senha copiada (some em 45 s)' : 'Não consegui ler a senha', !ok)) }, 'senha') : null)));
}

// ============================================================ IA
const ORIGINS = { 'claude-code': 'Claude Code', codex: 'Codex', gerador: 'Gerador do app' };
const originName = (o) => ORIGINS[o] || o || 'IA';
const isAI = (p) => p.source === 'ia';
const SOURCES = [
  { id: 'todos', label: 'Todos', test: () => true },
  { id: 'meus', label: '👤 Meus', test: (p) => !isAI(p) },
  { id: 'ia', label: '✨ Feitos por IA', test: isAI },
];

function aiTooltip(p) {
  const a = p.ai || {};
  return `Escrito por IA (${originName(a.origin)})${a.at ? ' em ' + fmtDate(a.at) : ''}`
    + (a.pedido ? `\nPedido: ${a.pedido}` : '') + (a.editado ? '\nDepois editado por você' : '');
}

// grava prompts escritos por IA (vindos do MCP ou do gerador) no projeto certo
function addAIPrompts({ projectRef, origin, pedido, at, prompts }) {
  let proj = null;
  if (projectRef?.id) proj = state.projects.find(p => p.id === projectRef.id);
  if (!proj && projectRef?.newProject) {
    const np = projectRef.newProject;
    const key = (np.path || '').toLowerCase().replace(/[\\/]+$/, '');
    proj = state.projects.find(p => p.path.toLowerCase().replace(/[\\/]+$/, '') === key);
    if (!proj) {
      proj = { id: uid(), name: np.name, path: np.path, defaultAgent: origin === 'codex' ? 'codex' : 'claude', args: { claude: '', codex: '' }, createdAt: now() };
      state.projects.push(proj);
    }
  }
  if (!proj) return null;
  const ps = projectPrompts(proj.id);
  let order = (ps.length ? Math.min(...ps.map(x => x.order)) : 0) - prompts.length;
  for (const x of prompts) {
    const body = x.prompt ?? x.body ?? '';
    state.prompts.push({
      id: uid(), projectId: proj.id,
      title: (x.titulo || x.title || body.split('\n')[0]).slice(0, 120),
      body, note: x.nota || x.note || '',
      status: ['pronto', 'espera', 'rascunho'].includes(x.status) ? x.status : 'rascunho',
      agent: x.agente || x.agent || '',
      order: order++, createdAt: at || now(), updatedAt: now(), runs: [],
      source: 'ia', ai: { origin, pedido: pedido || '', at: at || now() },
    });
  }
  return proj;
}

async function processInbox() {
  const items = await api.ai.drainInbox();
  if (!items.length) return;
  let total = 0, lastProj = null, lastOrigin = '';
  for (const it of items) {
    const proj = addAIPrompts({ projectRef: it.project, origin: it.origin, pedido: it.pedido, at: it.at, prompts: it.prompts || [] });
    if (proj) { total += (it.prompts || []).length; lastProj = proj; lastOrigin = it.origin; }
  }
  if (!total) return;
  save(); renderAll();
  const show = () => { state.currentProjectId = lastProj.id; ui.source = 'ia'; ui.filter = 'ativos'; save(); renderAll(); };
  toast([`✨ ${originName(lastOrigin)} salvou ${total} prompt${total > 1 ? 's' : ''} em “${lastProj.name}”  `,
    h('a', { href: '#', class: 'toast-link', onclick: (e) => { e.preventDefault(); show(); } }, 'ver')], false, 9000);
}

function renderSourceTabs() {
  const proj = currentProject();
  const ps = projectPrompts(proj.id);
  const nIA = ps.filter(isAI).length;
  setKids($('#source-tabs'), SOURCES.map(s => h('button', {
    class: (ui.source === s.id ? 'active' : '') + (s.id === 'ia' ? ' src-ia' : ''),
    onclick: () => { ui.source = s.id; renderFilterTabs(); renderPromptList(); },
  }, s.label, s.id !== 'todos' ? h('span', { class: 'count' }, ps.filter(s.test).length) : null)));
  $('#source-row').classList.toggle('dim', !nIA && ui.source === 'todos');
}

// ------------------------------------------------------------ gerador
async function aiGenerateDialog() {
  const proj = currentProject();
  if (!proj) return;
  const pedido = h('textarea', { rows: 3, placeholder: 'Ex.: prompts para adicionar login com Google, com testes\nEx.: próximos passos para deixar o relatório de vendas pronto para produção' });
  const qtd = h('select', null, [3, 5, 8].map(n => h('option', { value: n, selected: n === 5 }, `${n} prompts`)));
  const model = h('select', null,
    h('option', { value: 'haiku' }, 'Rápido (Haiku)'),
    h('option', { value: 'sonnet', selected: true }, 'Equilibrado (Sonnet)'),
    h('option', { value: 'opus' }, 'Melhor (Opus)'));
  const statusSel = h('select', null,
    h('option', { value: 'rascunho' }, 'Rascunho (revisar depois)'),
    h('option', { value: 'pronto', selected: true }, 'Pronto'));
  const body = h('div');
  const foot = h('div', { class: 'foot-box' });
  let results = null, busy = false, lastPedido = '';
  const m = openModal({ title: `✨ Gerar prompts com IA · ${proj.name}`, body, foot: [foot], onEsc: () => { if (busy) api.ai.cancel(); m.close(); } });

  const run = async () => {
    if (!pedido.value.trim()) { toast('Descreva o que você quer', true); pedido.focus(); return; }
    busy = true; lastPedido = pedido.value.trim(); draw();
    const existentes = projectPrompts(proj.id).filter(p => p.status !== 'usado').map(p => p.title).slice(0, 40);
    const r = await api.ai.generate({ cwd: proj.path, pedido: lastPedido, quantidade: qtd.value, model: model.value, claudeBin: binFor('claude'), existentes });
    busy = false;
    if (!modalStack.includes(m)) return;
    if (r.ok) results = r.prompts.map(p => ({ ...p, on: true }));
    else if (!r.cancelled) toast('Não deu certo: ' + (r.log || '').slice(0, 300), true);
    draw();
  };

  const saveSel = () => {
    const sel = results.filter(r => r.on && r.prompt.trim());
    if (!sel.length) { toast('Selecione pelo menos um', true); return; }
    addAIPrompts({ projectRef: { id: proj.id }, origin: 'gerador', pedido: lastPedido, prompts: sel.map(r => ({ ...r, status: statusSel.value })) });
    ui.source = 'ia'; ui.filter = 'ativos';
    save(); m.close(); renderAll();
    toast(`✨ ${sel.length} prompt${sel.length > 1 ? 's' : ''} salvo${sel.length > 1 ? 's' : ''} como “feito por IA”`);
  };

  function draw() {
    if (busy) {
      setKids(body, h('div', { class: 'ai-wait' }, h('span', { class: 'spin big' }),
        h('div', null, h('b', null, 'O Claude está lendo o projeto e escrevendo os prompts…'), h('div', { class: 'hint' }, 'Costuma levar de 30 s a 2 min.'))));
      setKids(foot, h('span', { class: 'spacer' }), h('button', { onclick: async () => { await api.ai.cancel(); } }, 'Cancelar'));
      return;
    }
    if (!results) {
      setKids(body,
        h('label', { style: { marginTop: 0 } }, 'O que você quer que a IA escreva?'), pedido,
        h('div', { class: 'row', style: { marginTop: '4px' } },
          h('div', null, h('label', null, 'Quantidade'), qtd),
          h('div', null, h('label', null, 'Modelo'), model)),
        h('div', { class: 'hint', style: { marginTop: '10px' } }, 'Usa o Claude Code nesta pasta, só com permissão de leitura (Read/Glob/Grep): ele pode olhar o código, mas não altera nada. Você revisa tudo antes de salvar.'),
      );
      setKids(foot, h('span', { class: 'hint' }, h('span', { class: 'kbd' }, 'Ctrl+Enter'), ' gerar'), h('span', { class: 'spacer' }),
        h('button', { onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'primary', onclick: run }, '✨ Gerar'));
      setTimeout(() => pedido.focus(), 30);
      return;
    }
    const list = h('div', { class: 'ai-results' });
    results.forEach((r) => {
      const title = h('input', { type: 'text', value: r.titulo, oninput: (e) => { r.titulo = e.target.value; } });
      const txt = h('textarea', { class: 'mono', rows: Math.min(10, Math.max(3, r.prompt.split('\n').length + 1)), value: r.prompt, oninput: (e) => { r.prompt = e.target.value; } });
      const note = h('input', { type: 'text', value: r.nota, placeholder: 'nota (quando usar / dependências)', oninput: (e) => { r.nota = e.target.value; } });
      list.append(h('div', { class: 'ai-item' + (r.on ? '' : ' off') },
        h('label', { class: 'check ai-pick' }, h('input', { type: 'checkbox', checked: r.on, onchange: (e) => { r.on = e.target.checked; draw(); } }), 'salvar'),
        h('div', { class: 'ai-fields' }, title, txt, note)));
    });
    const nOn = results.filter(r => r.on).length;
    setKids(body,
      h('div', { class: 'ai-head' }, h('span', null, `Pedido: `, h('i', null, lastPedido)), h('button', { class: 'small', onclick: () => { results = null; draw(); } }, '← mudar pedido')),
      list);
    setKids(foot,
      h('span', { class: 'hint' }, 'Salvar como'), statusSel,
      h('span', { class: 'spacer' }),
      h('button', { onclick: run }, '↻ Gerar de novo'),
      h('button', { class: 'primary', disabled: !nOn, onclick: saveSel }, `Salvar ${nOn} prompt${nOn === 1 ? '' : 's'}`));
  }
  pedido.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); run(); } });
  draw();
}

// ------------------------------------------------------------ conexão com o Claude Code / Codex
let mcpInfo = null;
const MCP_TOOLS = ['listar_projetos', 'listar_prompts', 'adicionar_prompts'];
// --allowedTools e --mcp-config do Claude aceitam vários valores e "engoliriam" um prompt
// colocado depois deles; por isso, no Claude o prompt vai sempre na frente
function orderArgs(kind, args, promptArg) {
  if (promptArg == null) return args;
  return kind === 'claude' ? [promptArg, ...args] : [...args, promptArg];
}
async function mcpArgsFor(kind) {
  mcpInfo = mcpInfo || await api.ai.mcpSessionInfo();
  if (kind === 'claude') return ['--allowedTools', ...MCP_TOOLS.map(t => 'mcp__2m-prompt__' + t), '--mcp-config', mcpInfo.configFile];
  if (kind === 'codex') {
    const s = mcpInfo.spec;
    const envToml = '{' + Object.entries(s.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ') + '}';
    return ['-c', `mcp_servers.2m-prompt.command=${JSON.stringify(s.command)}`,
      '-c', `mcp_servers.2m-prompt.args=${JSON.stringify(s.args)}`,
      '-c', `mcp_servers.2m-prompt.env=${envToml}`,
      '-c', 'mcp_servers.2m-prompt.default_tools_approval_mode="approve"'];
  }
  return [];
}

// ============================================================ layout
function setupSplitter() {
  const sp = $('#splitter');
  const apply = (w) => document.documentElement.style.setProperty('--prompts-w', w + 'px');
  apply(state.promptsWidth || 470);
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault();
    sp.classList.add('active');
    const startX = e.clientX, startW = state.promptsWidth || 470;
    const move = (ev) => { state.promptsWidth = Math.max(300, Math.min(innerWidth - 220 - 420, startW + ev.clientX - startX)); apply(state.promptsWidth); };
    const up = () => { sp.classList.remove('active'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); save(); fitActive(); };
    addEventListener('mousemove', move); addEventListener('mouseup', up);
  });
  new ResizeObserver(() => fitActive()).observe($('#term-host'));
}

function renderAll() {
  renderProjects();
  renderProjectView();
  renderTerminals();
  window.Fila?.render();
}

// ============================================================ início
(async function init() {
  state = (await api.loadState()) || defaultState();
  state.settings = { ...defaultState().settings, ...(state.settings || {}) };
  if (!state.projects.find(p => p.id === state.currentProjectId)) state.currentProjectId = state.projects[0]?.id || null;
  bins = await api.detectBins();
  codexModels = await api.codexModels().catch(() => []);

  $('#btn-add-project').onclick = () => editProject(null);
  $('#btn-add-project-2').onclick = () => editProject(null);
  $('#btn-edit-project').onclick = () => editProject(currentProject());
  $('#proj-path').onclick = () => { const p = currentProject(); if (p?.path) api.openFolder(p.path); };
  $('#btn-add-prompt').onclick = () => editPrompt(null);
  $('#btn-ai-gen').onclick = () => aiGenerateDialog();
  api.ai.onInbox(() => processInbox());
  processInbox();
  $('#btn-settings').onclick = openSettings;
  $('#search').addEventListener('input', (e) => { ui.search = e.target.value; renderPromptList(); });
  $('#btn-new-session').onclick = (e) => showMenu(e, [
    { label: '＋  Claude', action: () => newSession('claude') },
    { label: '＋  Codex', action: () => newSession('codex') },
    { label: '＋  Terminal', action: () => newSession('shell') },
    '-',
    { label: '↻  Claude — continuar última conversa', action: () => newSession('claude', ['--continue'], 'continuar') },
    { label: '↻  Codex — retomar última sessão', action: () => newSession('codex', ['resume', '--last'], 'retomar') },
    '-',
    { label: '⧉  Claude no Windows Terminal', action: () => newExternal('claude') },
    { label: '⧉  Codex no Windows Terminal', action: () => newExternal('codex') },
  ]);
  $('#btn-runserver').onclick = (e) => runAction(e);
  $('#btn-git').onclick = () => gitDialog();
  $('#btn-access').onclick = () => accessDialog(currentProject());
  $('#proj-git').onclick = () => gitDialog();
  window.addEventListener('focus', () => { if (!modalStack.length) refreshGit(true); scanAllGit(); });
  setInterval(scanAllGit, 30000);

  $('#btn-restart').onclick = restartApp;
  await ensureSelfProject();
  api.app.onCodeChanged(showUpdateBar);
  api.app.codeStatus().then(showUpdateBar);

  setupSplitter();
  renderAll();
  await restoreSessions();
  scanAllGit();
  window.Fila?.init();
})();
