'use strict';
/* 2M Prompt — fila de tarefas paralelas (interface).
   A lógica e o Git ficam no processo principal (fila/). Aqui só se mostra o estado e se pedem ações.
   Usa os utilitários do app.js (h, setKids, openModal, toast, api, sessions…). */
window.Fila = (() => {
  let dados = null;        // estado vindo do processo principal
  let erroInicio = null;
  let aberta = false;
  let aba = 'tarefas';     // 'tarefas' | 'interface' | 'encerradas'
  let todos = false;       // todos os projetos ou só o atual
  let vista = localStorage.getItem('fila.vista') === 'lista' ? 'lista' : 'quadro'; // quadro de agentes ou lista
  let arrastando = null;   // id do cartão sendo arrastado no quadro

  const limpo = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  async function cmd(nome, ...args) {
    try { return await api.fila.cmd(nome, ...args); }
    catch (e) { toast(limpo(e), true, 9000); throw e; }
  }
  const RT = (k) => dados?.rotulos?.tarefa?.[k] || k;
  const RE = (k) => dados?.rotulos?.execucao?.[k] || k;
  const tarefas = () => dados?.tarefas || [];
  const execucoes = () => dados?.execucoes || [];
  const porId = (id) => tarefas().find(t => t.id === id);
  const projNome = (pid) => state.projects.find(p => p.id === pid)?.name || '(projeto removido)';
  const pendentes = (t) => (t.decisoes || []).filter(d => !d.resolvidaEm);
  const semAnsi = (s) => String(s || '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r(?!\n)/g, '\n');
  const FINAIS = ['concluida', 'cancelada'];
  const ATIVOS = ['preparando', 'agente', 'esperando_voce', 'testando'];
  // cor do card por estado
  const COR = {
    rascunho: 'neutro', na_fila: 'neutro', bloqueada: 'espera', preparando: 'ativo', agente: 'ativo', esperando_voce: 'voce',
    agente_terminou: 'voce', testando: 'ativo', testes_falharam: 'falha', aguardando_revisao: 'voce', concluida: 'ok',
    parada: 'espera', cancelada: 'neutro', interrompida: 'falha', conflito: 'voce', erro: 'falha',
  };
  const precisaDeVoce = (t) => pendentes(t).length || t.aguardaConfirmacao || ['esperando_voce', 'agente_terminou', 'aguardando_revisao', 'testes_falharam', 'interrompida', 'erro'].includes(t.estado);
  const execsDaRodada = (t) => execucoes().filter(e => e.tarefaId === t.id && e.rodada === t.rodadaTestes);

  // ------------------------------------------------------------------ início
  async function init() {
    api.fila.onMudou(() => atualizar());
    api.fila.onSessao(adotarSessao);
    $('#btn-fila').onclick = () => alternar();
    const btnAtivos = $('#btn-ativos-quadro');
    if (btnAtivos) btnAtivos.onclick = () => enviarPromptsAtivos();
    try { dados = await api.fila.iniciar(); erroInicio = null; }
    catch (e) { erroInicio = limpo(e); }
    render();
    try { renderTerminals(); renderProjects(); } catch {}
  }

  let atualizando = null;
  function atualizar() {
    clearTimeout(atualizando);
    atualizando = setTimeout(atualizarJa, 80);
  }
  async function atualizarJa() {
    clearTimeout(atualizando);
    try { dados = await api.fila.cmd('estado'); erroInicio = null; } catch (e) { erroInicio = limpo(e); }
    render();
    // as abas e a lista de projetos mostram quem está numa worktree
    try { renderTerminals(); renderProjects(); } catch {}
  }

  function alternar(abrir = !aberta) { aberta = abrir; render(); }

  // a sessão do agente de uma tarefa foi aberta pelo processo principal: vira uma aba
  function adotarSessao(info) {
    if (!info || sessions.has(info.id)) return;
    const m = info.meta || {};
    if (!state.projects.find(p => p.id === m.projectId)) return;
    const ui_ = mountTerm(m.kind);
    const s = registerSession(ui_, {
      id: info.id, projectId: m.projectId, kind: m.kind, alive: true, title: m.title || 'Tarefa', seen: 0,
      model: m.model || '', effort: m.effort || '', taskId: m.taskId || null,
    });
    muteActivity(s, 2500);
    if (!ui.activeByProject[m.projectId] || !sessions.get(ui.activeByProject[m.projectId])?.alive) ui.activeByProject[m.projectId] = s.id;
    renderTerminals(); renderProjects();
  }

  function irParaSessao(t) {
    const id = t.sessao?.ptyId;
    if (!id || !sessions.has(id)) { toast('A aba da sessão desta tarefa não está aberta.', true); return; }
    if (state.currentProjectId !== t.projectId) selectProject(t.projectId);
    activateSession(id);
  }

  // ------------------------------------------------------------------ render
  // o quadro precisa de largura: enquanto aberto, o painel ocupa o espaço e o terminal fica à direita
  let largoAtual = null;
  function aplicarLargura(largo) {
    if (largo === largoAtual) return;
    largoAtual = largo;
    const base = (state.promptsWidth || 470) + 'px';
    document.documentElement.style.setProperty('--prompts-w', largo ? `max(${base}, calc(100vw - 225px - 460px))` : base);
  }
  function trocarVista(v) { vista = v; localStorage.setItem('fila.vista', v); render(); }

  function render() {
    const proj = currentProject();
    const btn = $('#btn-fila');
    if (btn) {
      const minhas = tarefas().filter(t => t.projectId === proj?.id && !FINAIS.includes(t.estado));
      const voce = minhas.filter(precisaDeVoce).length;
      btn.textContent = minhas.length ? `⇶ Quadro · ${minhas.length}` : '⇶ Quadro';
      btn.classList.toggle('attn', voce > 0);
      btn.title = voce ? `Quadro de agentes: ${voce} cartão(ões) precisa(m) de você` : 'Quadro de agentes: cada lista é um agente; cada cartão roda numa worktree própria, com testes e revisão';
    }
    const panel = $('#prompts-panel');
    const view = $('#fila-view');
    panel.classList.toggle('fila-aberta', aberta && !!proj);
    view.classList.toggle('hidden', !(aberta && proj));
    const noQuadro = aberta && !!proj && vista === 'quadro' && aba === 'tarefas';
    view.classList.toggle('com-quadro', noQuadro);
    aplicarLargura(noQuadro);
    if (!aberta || !proj) return;
    if (noQuadro) todos = false; // o quadro é sempre do projeto aberto

    const escopo = tarefas().filter(t => todos || t.projectId === proj.id);
    const ativas = escopo.filter(t => !FINAIS.includes(t.estado)).sort((a, b) => b.numero - a.numero);
    const encerradas = escopo.filter(t => FINAIS.includes(t.estado)).sort((a, b) => b.numero - a.numero);
    const execUi = execucoes().filter(e => e.tipo === 'interface' && (todos || e.projectId === proj.id));
    const uiEsperando = execUi.filter(e => ['aguardando_liberacao', 'na_fila', 'executando'].includes(e.estado));

    const cab = h('div', { class: 'fila-head' },
      h('div', { class: 'fila-title' },
        h('h1', null, noQuadro ? '⇶ Quadro de agentes' : '⇶ Fila de tarefas'),
        h('div', { class: 'fila-sub' }, todos ? 'todos os projetos' : proj.name, dados?.pausada ? h('span', { class: 'fila-pausada' }, ' · ⏸ pausada') : null,
          noQuadro && fluxoDe(proj.id).pausado ? h('span', { class: 'fila-pausada', title: 'Os cartões não passam sozinhos para o próximo agente até você retomar' }, ' · ⛓ fluxo pausado') : null)),
      h('div', { class: 'proj-actions' },
        h('button', { class: 'small', title: 'Voltar para os prompts', onclick: () => alternar(false) }, '← Prompts'),
        noQuadro ? h('button', { class: 'small', title: 'Criar uma lista nova: um agente com instruções próprias', onclick: () => agenteDialog(proj, null) }, '＋ Agente') : null,
        noQuadro && agentesDe(proj.id).length > 1 ? h('button', { class: 'small' + (fluxoDe(proj.id).conexoes.length ? ' kb-fluxo-on' : ''),
          title: 'Fluxo automático: ligar os agentes (ex.: Programador → Testador → Revisor) para o cartão passar sozinho de um para o outro',
          onclick: () => fluxoDialog(proj) }, fluxoDe(proj.id).pausado ? '⛓ Fluxo ⏸' : '⛓ Fluxo') : null,
        noQuadro ? h('button', { class: 'small', title: 'Configurações do quadro: nome da última lista e Restaurar modelo', onclick: () => configQuadroDialog(proj) }, '⚙ Quadro') : null,
        noQuadro ? h('button', { class: 'small', title: 'Trazer de uma vez os prompts ativos (não usados) deste projeto para a Entrada, com prévia e sem duplicar cartões. Nenhum agente começa sozinho.', onclick: () => enviarPromptsAtivos(proj) }, '📥 Prompts ativos') : null,
        h('button', { class: 'primary small', onclick: () => (noQuadro ? novaTarefa({ quadro: true, coluna: 'entrada' }) : novaTarefa({})) }, noQuadro ? '＋ Cartão' : '＋ Tarefa'))
    );
    const barra = h('div', { class: 'fila-bar' },
      h('div', { class: 'tabs' },
        tabBtn('tarefas', vista === 'quadro' ? 'Quadro' : 'Tarefas', ativas.length),
        tabBtn('interface', 'Testes de interface', uiEsperando.length),
        tabBtn('encerradas', 'Encerradas', encerradas.length)),
      h('span', { class: 'spacer' }),
      aba === 'tarefas' ? h('div', { class: 'tabs fila-vistas', title: 'Ver como quadro (uma lista por agente) ou como lista simples' },
        h('button', { class: vista === 'quadro' ? 'active' : '', onclick: () => trocarVista('quadro') }, '▦ Quadro'),
        h('button', { class: vista === 'lista' ? 'active' : '', onclick: () => trocarVista('lista') }, '☰ Lista')) : null,
      noQuadro ? null : h('label', { class: 'check fila-todos', title: 'Mostrar as tarefas de todos os projetos' },
        h('input', { type: 'checkbox', checked: todos, onchange: (e) => { todos = e.target.checked; render(); } }), 'todos'),
      limiteBtn(proj),
      h('button', { class: 'small', title: 'Testes que cada tarefa precisa passar antes de concluir', onclick: () => testesDialog(proj) }, '🧪 Testes'),
      h('button', { class: 'small', title: dados?.pausada ? 'Voltar a começar tarefas da fila' : 'Não começar tarefas novas (as que estão rodando continuam)',
        onclick: () => cmd('pausar', !dados?.pausada) }, dados?.pausada ? '▶ Retomar' : '⏸ Pausar'),
    );

    let corpo;
    if (erroInicio) corpo = h('div', { class: 'fila-aviso err' }, 'A fila não abriu: ', erroInicio);
    else if (!dados) corpo = h('div', { class: 'empty-list' }, 'Carregando a fila…');
    else if (aba === 'interface') corpo = listaInterface(execUi);
    else if (noQuadro) corpo = quadro(proj);
    else {
      const lista = aba === 'encerradas' ? encerradas : ativas;
      corpo = lista.length ? h('ul', { class: 'fila-list' }, lista.map(cardTarefa))
        : h('div', { class: 'empty-list' }, aba === 'encerradas' ? 'Nenhuma tarefa encerrada.'
          : h('div', null, h('p', null, 'Nenhuma tarefa na fila.'),
            h('p', { class: 'muted' }, 'Crie com ＋ Tarefa ou pelo menu ⋯ de um prompt (“Enfileirar como tarefa”). Cada tarefa roda numa worktree Git própria (branch 2m/…), sem mexer na pasta do projeto.')));
    }
    const avisos = (dados?.avisos || []).length ? h('div', { class: 'fila-aviso' },
      h('button', { class: 'x', title: 'Dispensar', onclick: () => cmd('descartarAviso') }, '×'),
      dados.avisos.slice(-4).map(a => h('div', null, a.texto))) : null;
    const nota = h('div', { class: 'fila-nota' }, 'Nada aqui faz commit, merge, push ou instala dependências: você revisa e integra pelo ⎇ Git. ',
      dados?.somenteLeitura ? h('b', null, 'A fila está só para leitura (gravada por uma versão mais nova do app).') : null);
    setKids(view, cab, barra, avisos, corpo, nota);
  }

  function tabBtn(id, label, n) {
    return h('button', { class: aba === id ? 'active' : '', onclick: () => { aba = id; render(); } }, label, h('span', { class: 'count' }, n));
  }

  // ------------------------------------------------------------------ card da tarefa
  function cardTarefa(t) {
    const deps = (t.dependeDe || []).map(id => porId(id)).filter(Boolean);
    const serios = (t.conflitos || []).filter(c => c.simulacao !== 'sem_conflito');
    const sobreposicoes = (t.conflitos || []).filter(c => c.simulacao === 'sem_conflito');
    const btn = (label, onclick, extra = {}) => h('button', { class: 'small' + (extra.primary ? ' primary' : '') + (extra.danger ? ' danger' : ''), title: extra.title || null, onclick }, label);
    const acoes = [];
    const e = t.estado;
    const temWt = t.worktree && !t.worktree.removidaEm;

    if (e === 'rascunho') acoes.push(btn('▶ Enfileirar', () => cmd('enfileirar', t.id), { primary: true }), btn('✎', () => novaTarefa({ tarefa: t }), { title: 'Editar' }));
    if (['na_fila', 'bloqueada'].includes(e)) acoes.push(btn('✎', () => novaTarefa({ tarefa: t }), { title: 'Editar' }), btn('↩ Rascunho', () => cmd('rascunho', t.id)));
    if (['agente', 'esperando_voce'].includes(e)) acoes.push(
      btn('⌨ Sessão', () => irParaSessao(t)),
      btn('✓ Agente terminou', () => cmd('agenteTerminou', t.id), { title: 'Marcar que o agente terminou (o app também percebe sozinho quando ele para)' }),
      btn('⏸ Parar', () => parar(t)));
    if (e === 'preparando') acoes.push(btn('⏸ Parar', () => parar(t)));
    if (e === 'agente_terminou') acoes.push(
      btn('🧪 Rodar testes', () => cmd('rodarTestes', t.id), { primary: true }),
      btn('🔍 Revisar', () => revisar(t)),
      btn('⌨ Sessão', () => irParaSessao(t)),
      btn('↩ Ainda trabalhando', () => cmd('agenteTrabalhando', t.id), { title: 'O agente não terminou: voltar para “trabalhando”' }));
    if (e === 'testando') acoes.push(btn('🔍 Revisar', () => revisar(t)), btn('⏸ Parar testes', () => parar(t)));
    if (e === 'testes_falharam') acoes.push(btn('🔍 Revisar', () => revisar(t), { primary: true }), btn('🧪 Rodar de novo', () => cmd('rodarTestes', t.id)), btn('⌨ Sessão', () => irParaSessao(t)));
    if (e === 'aguardando_revisao') acoes.push(btn('🔍 Revisar e concluir', () => revisar(t), { primary: true }), btn('🧪 Rodar de novo', () => cmd('rodarTestes', t.id)));
    if (['parada', 'interrompida', 'erro'].includes(e)) acoes.push(btn('↻ Repetir…', (ev) => repetirMenu(ev, t), { primary: true }), temWt ? btn('🔍 Revisar', () => revisar(t)) : null);
    if (FINAIS.includes(e)) acoes.push(temWt ? btn('🔍 Ver', () => revisar(t)) : null,
      temWt ? btn('🗑 Remover worktree', () => removerWorktree(t), { title: 'Só funciona com a worktree limpa. A branch fica.' }) : null);
    if (temWt) acoes.push(btn('📂', () => api.openFolder(t.worktree.pasta), { title: 'Abrir a pasta da worktree: ' + t.worktree.pasta }));
    acoes.push(btn('📜', () => historico(t), { title: 'Histórico da tarefa' }));
    if (!FINAIS.includes(e)) acoes.push(btn('✕', () => cancelar(t), { title: 'Cancelar a tarefa (worktree e branch ficam)', danger: true }));

    const agente = [t.agente === 'codex' ? 'Codex' : 'Claude', Models.choiceText({ model: t.modelo, effort: t.esforco })].filter(Boolean).join(' · ');
    return h('li', { class: `card fila-card c-${COR[e] || 'neutro'}` },
      h('div', { class: 'card-top' },
        h('span', { class: 'fila-num' }, '#' + t.numero),
        h('span', { class: 'card-title', title: t.titulo }, t.titulo),
        h('span', { class: `fila-pill c-${COR[e] || 'neutro'}` }, RT(e))),
      h('div', { class: 'card-meta fila-meta' },
        todos ? projNome(t.projectId) + ' · ' : '', agente,
        temWt ? ` · ⎇ ${t.worktree.branch}` : ` · base ${t.base}`,
        deps.length ? ` · depende de ${deps.map(d => '#' + d.numero + (d.estado === 'concluida' ? ' ✓' : '')).join(', ')}` : '',
        t.efeitosExternos ? ' · ⚠ efeitos externos' : '', ' ', integracaoChip(t)),
      t.motivo ? h('div', { class: 'fila-motivo' }, t.motivo) : null,
      blocosAtencao(t, btn),
      serios.length ? h('div', { class: 'fila-conflito' }, `⚠ ${serios.length} conflito(s) de arquivo: `, serios.slice(0, 4).map(c => `${c.arquivo} (${c.com})`).join('; '),
        serios.every(c => c.aceito) ? ' — você decidiu seguir' : '') : null,
      !serios.length && sobreposicoes.length ? h('div', { class: 'fila-motivo' }, `ℹ ${sobreposicoes.length} arquivo(s) também mudaram em outro lugar, sem conflito na simulação.`) : null,
      chipsTestes(t),
      h('div', { class: 'card-foot' }, h('span', { class: 'card-meta' }, fmtDate(t.criadaEm)), h('div', { class: 'card-actions' }, acoes)),
    );
  }

  // o que espera você no cartão: confirmação de efeitos externos e decisões pendentes
  function blocosAtencao(t, btn) {
    return [
      t.aguardaConfirmacao && t.estado === 'na_fila' ? h('div', { class: 'fila-decisao' },
        h('div', null, '⚠ Esta tarefa tem efeitos externos e só começa com a sua confirmação, a cada execução.'),
        h('div', { class: 'fila-opcoes' }, btn('Confirmar e iniciar agora', () => confirmarExterna(t), { primary: true }))) : null,
      pendentes(t).map(d => h('div', { class: 'fila-decisao' },
        h('div', null, '⚖ ', d.texto),
        h('div', { class: 'fila-opcoes' }, d.opcoes.map(o => btn(o.rotulo, () => cmd('resolverDecisao', t.id, d.id, o.id).catch(() => {})))))),
    ];
  }
  function chipsTestes(t) {
    const rodada = execsDaRodada(t);
    return rodada.length ? h('div', { class: 'fila-testes' }, rodada.map(x => h('span', {
      class: 'fila-teste t-' + x.estado, title: `${x.nome}: ${RE(x.estado)}${x.motivo ? ' — ' + x.motivo : ''}${x.obrigatorio ? '' : ' (opcional)'}`,
      onclick: () => verLog(x),
    }, (x.tipo === 'interface' ? '🖱 ' : '') + x.nome))) : null;
  }

  // ------------------------------------------------------------------ quadro de agentes
  // Cada lista é um agente do projeto (o que faz, como se comporta, com que ferramenta). Os cartões são
  // tarefas da fila: chamar o agente abre a sessão dele na worktree do cartão. "Entrada" e "Concluído"
  // são fixas; concluir continua sendo só pela revisão (testes + a sua aprovação).
  const CORES_AG = { laranja: '#e0895a', azul: '#6f92d8', verde: '#57b884', roxo: '#a48be0', amarelo: '#e3b350', vermelho: '#e06363', cinza: '#8a919b' };
  const MODELOS_AGENTE = [
    { nome: 'Programador', icone: '🛠', cor: 'laranja', podeEditar: true,
      instrucoes: 'Você implementa o que o cartão pede. Antes de mudar, leia o código relacionado e entenda como o projeto faz coisas parecidas. Faça mudanças pequenas e focadas, no estilo do projeto, e rode os testes que existirem. No fim, resuma o que mudou, por quê e como testar.' },
    { nome: 'Testador', icone: '🧪', cor: 'verde', podeEditar: false,
      instrucoes: 'Você é o QA. Não corrija nada: verifique se o que o cartão pede foi cumprido. Rode os testes e reproduza o comportamento de verdade. Para cada problema, escreva: passos para reproduzir, resultado esperado, resultado obtido e a saída do comando como evidência. Nunca diga que passou sem mostrar a evidência. Termine com APROVADO ou REPROVADO e a lista de problemas.' },
    { nome: 'Revisor', icone: '🔍', cor: 'azul', podeEditar: false,
      instrucoes: 'Você revisa o código alterado nesta pasta (git status e git diff). Procure bugs, riscos de segurança, casos não tratados, código duplicado e o que foge do padrão do projeto. Não altere arquivos: liste os pontos por gravidade, citando arquivo e linha, e diga se aprovaria a mudança.' },
    { nome: 'Documentador', icone: '📝', cor: 'roxo', podeEditar: true,
      instrucoes: 'Atualize a documentação (README, comentários, ajuda) para refletir o que mudou nesta pasta. Não altere a lógica do código. No fim, liste o que foi atualizado.' },
  ];
  const agentesDe = (pid) => (dados?.agentesPorProjeto || {})[pid] || [];
  const OCUPADA = ['preparando', 'agente', 'esperando_voce', 'testando'];
  const REABRE = ['parada', 'interrompida', 'erro', 'agente_terminou', 'testes_falharam', 'aguardando_revisao'];
  function colunaDe(t) {
    if (t.estado === 'concluida') return 'concluido';
    if (t.coluna && agentesDe(t.projectId).some(a => a.id === t.coluna)) return t.coluna;
    return 'entrada';
  }
  const quadroInfo = (pid) => (dados?.quadrosPorProjeto || {})[pid] || null;
  const nomeConcluido = (pid) => quadroInfo(pid)?.nomeConcluido || 'Concluído';

  // primeira vez que o quadro do projeto abre: se estiver vazio, o processo principal cria o modelo
  // (Programador → Testador → Integrador, limite 2, cartão de exemplo). Pede uma vez só por projeto.
  const iniciandoQuadro = new Set();
  function iniciarQuadroSeNovo(proj) {
    if (!dados || dados.somenteLeitura || quadroInfo(proj.id)?.iniciadoEm || iniciandoQuadro.has(proj.id)) return;
    iniciandoQuadro.add(proj.id);
    api.fila.cmd('iniciarQuadro', proj.id)
      .then(async (r) => { await atualizarJa(); if (r?.criado) toast('Quadro criado com um modelo: edite, renomeie ou exclua o que quiser.', false, 7000); })
      .catch((e) => toast('O modelo do quadro não foi criado: ' + limpo(e), true, 8000)); // não tenta de novo a cada desenho
  }

  function avisoModelo(proj) {
    if (!quadroInfo(proj.id)?.avisoModelo) return null;
    return h('div', { class: 'kb-aviso-modelo' },
      h('button', { class: 'x', title: 'Dispensar o aviso (o modelo continua)', onclick: () => cmd('fecharAvisoModelo', proj.id).then(atualizarJa).catch(() => {}) }, '×'),
      h('b', null, '✨ Isto é só um modelo.'),
      h('div', null, `Este quadro começou com três agentes (Programador → Testador → Integrador, ligados em fluxo), até 2 agentes trabalhando ao mesmo tempo e um cartão de exemplo na Entrada. `,
        'Você pode editar, renomear ou excluir tudo (menu ⋯ de cada lista e de cada cartão) e montar o seu do zero. Para trazer o modelo de volta: ⚙ Quadro → Restaurar modelo.'),
      h('div', { class: 'fila-opcoes' },
        h('button', { class: 'small', onclick: () => cmd('fecharAvisoModelo', proj.id).then(atualizarJa).catch(() => {}) }, 'Entendi'),
        h('button', { class: 'small', onclick: () => configQuadroDialog(proj) }, '⚙ Configurações do quadro')));
  }

  const descResumoModelo = (r) => [
    r.agentes.length ? `agentes novos: ${r.agentes.join(', ')}` : null,
    r.mantidos.length ? `mantidos como estão: ${r.mantidos.join(', ')}` : null,
    r.conexoes.length ? `fluxo: ${r.conexoes.join('; ')}` : null,
    r.limite ? `limite: ${r.limite.de} → ${r.limite.para} agentes ao mesmo tempo` : null,
    r.exemplo ? `cartão de exemplo “${r.exemplo.titulo}” na Entrada` : null,
    r.nomeConcluido ? `última lista passa a se chamar “${r.nomeConcluido}”` : null,
  ].filter(Boolean);

  // configurações do quadro: nome da última lista e “Restaurar modelo”
  function configQuadroDialog(proj) {
    const nome = h('input', { type: 'text', value: nomeConcluido(proj.id), maxlength: 40, placeholder: 'Concluído' });
    const previa = h('div', { class: 'kb-previa-modelo muted' }, 'Calculando o que o modelo acrescentaria…');
    const restaurar = h('button', { disabled: true }, '↺ Restaurar modelo');
    api.fila.cmd('previaModelo', proj.id).then((p) => {
      const linhas = descResumoModelo(p.resumo);
      restaurar.disabled = !!p.nada;
      previa.replaceChildren(p.nada ? 'Nada a restaurar: o quadro já tem tudo o que o modelo cria.'
        : h('ul', null, linhas.map(l => h('li', null, l))));
    }).catch((e) => { previa.textContent = limpo(e); });
    restaurar.onclick = async () => {
      if (!await api.confirm({ message: 'Restaurar o modelo do quadro?', detail: 'Só acrescenta o que falta (lista acima). Nenhum agente, cartão ou conexão que você já tem é trocado ou apagado.', ok: 'Restaurar' })) return;
      let r;
      try { r = await api.fila.cmd('restaurarModelo', proj.id); } catch (e) { toast(limpo(e), true, 8000); return; }
      m.close(); await atualizarJa();
      toast(r.nada ? 'Nada a restaurar: o quadro já tinha o modelo.' : 'Modelo restaurado: ' + descResumoModelo(r.resumo).join(' · '), false, 9000);
    };
    const salvar = async () => {
      try { await api.fila.cmd('nomeConcluido', proj.id, nome.value); } catch (e) { toast(limpo(e), true, 8000); return; }
      m.close(); await atualizarJa(); toast('Quadro salvo');
    };
    const m = openModal({
      title: `Configurações do quadro · ${proj.name}`,
      body: [
        h('label', null, 'Nome da última lista (onde ficam os cartões aprovados na revisão)'), nome,
        h('div', { class: 'kb-config-modelo' },
          h('b', null, 'Modelo pré-definido'),
          h('div', { class: 'hint', style: { marginTop: '2px' } }, 'Programador (escreve o código na worktree do cartão) → Testador (só leitura: roda os testes e revisa) → Integrador (único que mexe na main, um cartão por vez), ',
            'com até 2 agentes ao mesmo tempo e um cartão de exemplo na Entrada. É só um ponto de partida: edite, renomeie ou exclua à vontade.'),
          previa,
          h('div', { class: 'fila-opcoes' }, restaurar)),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'primary', onclick: salvar }, 'Salvar')],
    });
  }

  const nomeFerramenta = (a) => (a.ferramenta === 'codex' ? 'Codex' : 'Claude');
  const descAgente = (a) => [nomeFerramenta(a), Models.choiceText({ model: a.modelo, effort: a.esforco }), a.podeEditar ? '' : '🔒 só leitura', a.autoIniciar ? '▶ automático' : ''].filter(Boolean).join(' · ');

  function quadro(proj) {
    iniciarQuadroSeNovo(proj);
    const ags = agentesDe(proj.id);
    const cartoes = tarefas().filter(t => t.projectId === proj.id && t.estado !== 'cancelada');
    const por = new Map([['entrada', []], ...ags.map(a => [a.id, []]), ['concluido', []]]);
    for (const t of cartoes) por.get(colunaDe(t))?.push(t);
    const ordem = (a, b) => (precisaDeVoce(b) ? 1 : 0) - (precisaDeVoce(a) ? 1 : 0) || a.numero - b.numero;
    const concluidos = por.get('concluido').sort((a, b) => b.numero - a.numero);

    const coluna = (c, lista, ag) => {
      const el = h('section', { class: 'kb-col' + (ag ? '' : ' fixa') },
        h('header', { class: 'kb-col-head' },
          h('div', { class: 'kb-col-title' },
            h('span', { class: 'kb-ico' }, c.icone), h('b', { title: c.nome }, c.nome), h('span', { class: 'count' }, lista.length),
            h('span', { class: 'spacer' }),
            ag ? h('button', { class: 'small ghost kb-menu', title: 'Opções deste agente', onclick: (e) => menuAgente(e, proj, ag) }, '⋯') : null),
          h('div', { class: 'kb-col-sub', title: ag ? (ag.instrucoes || 'Sem instruções: o agente recebe só o texto do cartão.') : '' }, ag ? descAgente(ag) : c.sub),
          ag ? linhaFluxo(proj, ag) : null),
        h('ul', { class: 'kb-cards' }, lista.length ? lista.map(t => cardQuadro(t, ag, proj))
          : h('li', { class: 'kb-vazio' }, c.id === 'concluido' ? 'Cartões aprovados na revisão aparecem aqui.' : ag ? 'Arraste um cartão para cá para este agente trabalhar nele.' : 'Crie um cartão com o que precisa ser feito.')),
        c.id !== 'concluido' ? h('button', { class: 'kb-novo', onclick: () => novaTarefa({ quadro: true, coluna: c.id }) }, '＋ Cartão') : null);
      if (ag) el.style.setProperty('--ag', CORES_AG[ag.cor] || CORES_AG.cinza); // variável CSS: Object.assign não serve
      el.addEventListener('dragover', (e) => { if (!arrastando) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; el.classList.add('drop'); });
      el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
      el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('drop'); const id = arrastando; arrastando = null; if (id) soltar(id, c.id); });
      return el;
    };

    const intro = !ags.length ? h('div', { class: 'kb-intro' },
      h('b', null, 'Este projeto ainda não tem agentes.'),
      h('div', { class: 'muted' }, 'Cada lista do quadro é um agente: você diz o que ele faz e como se comporta. Os cartões passam de um agente para o outro, sempre na mesma worktree Git do cartão, sem mexer na pasta do projeto.'),
      h('div', { class: 'fila-opcoes' },
        h('button', { class: 'small primary', onclick: () => comecarEmFluxo(proj), title: 'Cria os três agentes e liga um ao outro: cada cartão passa sozinho de um para o próximo quando a etapa termina com sucesso' }, '✨ Começar com Programador → Testador → Revisor em fluxo'),
        h('button', { class: 'small', onclick: () => salvarAgentes(proj, MODELOS_AGENTE.slice(0, 3)) }, 'Só criar os três, sem fluxo'),
        h('button', { class: 'small', onclick: () => configQuadroDialog(proj), title: 'Programador → Testador → Integrador, limite de 2 agentes e um cartão de exemplo. Só acrescenta o que falta.' }, '↺ Restaurar modelo'),
        h('button', { class: 'small', onclick: () => agenteDialog(proj, null) }, '＋ Criar agente'),
        outrosComAgentes(proj).length ? h('button', { class: 'small', onclick: (e) => copiarDeMenu(e, proj) }, '⧉ Copiar de outro projeto') : null)) : null;

    return h('div', { class: 'kb-wrap' }, avisoModelo(proj), intro,
      h('div', { class: 'kb' },
        coluna({ id: 'entrada', nome: 'Entrada', icone: '📥', sub: 'O que fazer. Arraste para um agente.' }, por.get('entrada').sort(ordem)),
        ags.map((a, i) => [coluna({ id: a.id, nome: a.nome, icone: a.icone }, por.get(a.id).sort(ordem), a), setaFluxo(proj, a, ags[i + 1])]),
        coluna({ id: 'concluido', nome: nomeConcluido(proj.id), icone: '✓', sub: 'Aprovados na revisão. Mesclado ou não: veja o selo ⇄' }, concluidos.slice(0, 30)),
        h('div', { class: 'kb-add' }, h('button', { onclick: () => agenteDialog(proj, null), title: 'Nova lista: um agente com instruções próprias' }, '＋ Agente'))));
  }

  // onde o cartão trabalha: worktree própria (fora da pasta do projeto) ou ainda nenhuma
  function localChip(t) {
    if (t.worktree?.removidaEm) return h('span', { class: 'kb-wt off', title: `A worktree foi removida; a branch ${t.worktree.branch} continua existindo.` }, '⎇ removida');
    if (t.worktree) return h('span', { class: 'kb-wt', title: `Worktree Git própria deste cartão (não é a pasta principal do projeto)\nbranch ${t.worktree.branch}\n${t.worktree.pasta}\nClique para abrir a pasta.`,
      onclick: (e) => { e.stopPropagation(); api.openFolder(t.worktree.pasta); } }, '⎇ ' + t.worktree.branch.replace(/^2m\//, ''));
    return h('span', { class: 'kb-sem-wt', title: 'A worktree (pasta e branch próprias) é criada quando o primeiro agente for chamado.' }, 'sem worktree ainda');
  }

  function cardQuadro(t, ag) {
    const e = t.estado;
    const btn = (label, onclick, extra = {}) => h('button', { class: 'small' + (extra.primary ? ' primary' : ''), title: extra.title || null, onclick: (ev) => { ev.stopPropagation(); onclick(ev); } }, label);
    const ocupada = OCUPADA.includes(e);
    const naFila = ['na_fila', 'bloqueada'].includes(e);
    const ultimo = (t.trabalhos || []).slice(-1)[0];
    const jaChamado = ag && ultimo?.agenteId === ag.id && e !== 'rascunho';
    const status = e === 'rascunho' ? (ag ? 'Pronto para chamar' : 'A fazer') : RT(e);
    const cor = e === 'rascunho' ? 'neutro' : (COR[e] || 'neutro');
    const quemTrabalha = (ocupada || naFila) && t.agenteColuna ? agentesDe(t.projectId).find(a => a.id === t.agenteColuna) : null;
    const et = etapaAtual(t);
    const noFluxo = !FINAIS.includes(e) && emFluxo(t, et);
    const con = et && !et.desfecho ? conexaoDe(t.projectId, et.agenteId) : null;
    const prox = con ? agentesDe(t.projectId).find(a => a.id === con.para) : null;

    const acoes = [];
    if (ag && !ocupada && !naFila && !FINAIS.includes(e) && e !== 'conflito') {
      acoes.push(btn(jaChamado ? '▶ Chamar de novo' : `▶ Chamar ${ag.nome}`, () => chamar(t, ag), { primary: !jaChamado, title: `Abrir ${ag.nome} (${descAgente(ag)}) na worktree deste cartão` }));
    }
    if (naFila) acoes.push(btn('↩ Tirar da fila', () => cmd('rascunho', t.id).catch(() => {})));
    if (t.sessao && ['agente', 'esperando_voce', 'agente_terminou', 'testes_falharam', 'aguardando_revisao'].includes(e)) acoes.push(btn('⌨', () => irParaSessao(t), { title: 'Ir para a sessão do agente' }));
    if (ocupada) acoes.push(btn('⏸', () => parar(t), { title: 'Parar' }));
    if (['agente_terminou', 'testes_falharam', 'aguardando_revisao'].includes(e)) acoes.push(btn('🔍 Revisar', () => revisar(t), { primary: e === 'aguardando_revisao' || !ag }));
    if (e === 'concluida' && t.worktree && !t.worktree.removidaEm) acoes.push(btn('🔍 Ver', () => revisar(t)));
    acoes.push(btn('⋯', (ev) => menuCartao(ev, t), { title: 'Mais opções' }));

    const arrastavel = !ocupada && !naFila && !FINAIS.includes(e);
    const li = h('li', {
      class: `card kb-card c-${cor}` + (precisaDeVoce(t) ? ' voce' : '') + (t.worktree && !t.worktree.removidaEm ? ' em-wt' : ''),
      draggable: arrastavel,
      title: arrastavel ? 'Arraste para a lista de outro agente' : ocupada ? 'Um agente ou teste está trabalhando: pare antes de mover' : '',
      ondragstart: (ev) => { arrastando = t.id; ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', '#' + t.numero); li.classList.add('arrastando'); },
      ondragend: () => { arrastando = null; li.classList.remove('arrastando'); document.querySelectorAll('.kb-col.drop').forEach(x => x.classList.remove('drop')); },
      ondblclick: () => historico(t),
    },
      h('div', { class: 'card-top' }, h('span', { class: 'fila-num' }, '#' + t.numero), h('span', { class: 'card-title', title: t.titulo }, t.titulo),
        t.exemplo ? h('span', { class: 'kb-exemplo', title: 'Cartão de exemplo do modelo: edite, use como base ou exclua (⋯ → Cancelar)' }, 'exemplo') : null),
      h('div', { class: 'kb-linha' }, h('span', { class: `fila-pill c-${cor}` }, quemTrabalha && quemTrabalha.id !== ag?.id ? `${status} · ${quemTrabalha.nome}` : status), localChip(t), integracaoChip(t),
        t.efeitosExternos ? h('span', { class: 'kb-ext', title: 'Tem efeitos externos: pede confirmação a cada execução' }, '⚠') : null,
        noFluxo && prox && !t.fluxoParada ? h('span', { class: 'kb-prox', title: `Fluxo automático: quando ${et.nome} terminar com sucesso${con.testes && temTestes(t.projectId) ? ' e os testes passarem' : ''}, o cartão passa para ${prox.nome}` }, `⛓ → ${prox.icone} ${prox.nome}`) : null),
      trilha(t),
      t.motivo && !['rascunho', 'na_fila'].includes(e) ? h('div', { class: 'fila-motivo' }, t.motivo) : null,
      noFluxo ? blocoFluxo(t, et, prox, btn) : null,
      blocosAtencao(t, btn),
      chipsTestes(t),
      h('div', { class: 'card-actions kb-acoes' }, acoes));
    return li;
  }

  async function soltar(id, coluna) {
    const t = porId(id);
    if (!t || colunaDe(t) === coluna) return;
    if (coluna === 'concluido') { revisar(t); return; }
    try { await api.fila.cmd('mover', id, coluna); } catch (e) { toast(limpo(e), true, 8000); return; }
    await atualizarJa();
    const ag = agentesDe(t.projectId).find(a => a.id === coluna);
    if (ag?.autoIniciar) chamar(porId(id) || t, ag);
  }

  async function chamar(t, ag) {
    const repetir = ['parada', 'interrompida', 'erro'].includes(t.estado);
    const reabre = t.worktree && !t.worktree.removidaEm && REABRE.includes(t.estado);
    let confirmado = false;
    if (repetir || (reabre && t.efeitosExternos)) {
      const ok = await api.confirm({
        message: `Chamar ${ag.nome} no cartão #${t.numero}?`,
        detail: (repetir ? `O cartão está “${RT(t.estado)}”${t.motivo ? ` (${t.motivo})` : ''}. ` : '')
          + (t.efeitosExternos ? 'Ele tem efeitos externos (deploy, SSH, e-mail, APIs…): o que o agente fizer fora desta máquina não tem volta. ' : '')
          + (reabre ? 'Abre uma sessão nova do agente na worktree do cartão; o que já foi feito lá continua.' : 'O cartão volta para a fila e o agente começa quando houver vaga.'),
        ok: 'Chamar',
      });
      if (!ok) return;
      confirmado = true;
    }
    try { await api.fila.cmd('chamarAgente', t.id, { confirmado }); }
    catch (e) { toast(limpo(e), true, 9000); return; }
    toast(reabre ? `${ag.icone} ${ag.nome} abriu numa aba, na worktree do cartão #${t.numero}` : `${ag.icone} ${ag.nome} começa assim que a worktree do cartão #${t.numero} estiver pronta`);
    atualizarJa();
  }

  function menuCartao(ev, t) {
    const alvo = ev.currentTarget;
    const falso = { stopPropagation() {}, currentTarget: alvo };
    const e = t.estado;
    const temWt = t.worktree && !t.worktree.removidaEm;
    const livre = !OCUPADA.includes(e) && !['na_fila', 'bloqueada'].includes(e) && !FINAIS.includes(e);
    const atual = colunaDe(t);
    const destinos = livre ? [{ id: 'entrada', nome: '📥 Entrada' }, ...agentesDe(t.projectId).map(a => ({ id: a.id, nome: `${a.icone} ${a.nome}` }))].filter(d => d.id !== atual) : [];
    showMenu(falso, [
      ['rascunho', 'na_fila', 'bloqueada', 'conflito'].includes(e) && !t.worktree ? { label: '✎  Editar o cartão', action: () => novaTarefa({ tarefa: t, quadro: true }) } : null,
      ...destinos.map(d => ({ label: `→  Mover para ${d.nome}`, action: () => soltar(t.id, d.id) })),
      destinos.length ? '-' : null,
      temWt && ['agente_terminou', 'testes_falharam', 'aguardando_revisao'].includes(e) ? { label: '🧪  Rodar os testes do projeto', action: () => cmd('rodarTestes', t.id).catch(() => {}) } : null,
      temWt ? { label: '🔍  Revisar (arquivos, testes, concluir)', action: () => revisar(t) } : null,
      t.sessao ? { label: '⌨  Ir para a sessão do agente', action: () => irParaSessao(t) } : null,
      temWt ? { label: '📂  Abrir a pasta da worktree', action: () => api.openFolder(t.worktree.pasta) } : null,
      ['parada', 'interrompida', 'erro'].includes(e) ? { label: '↻  Repetir…', action: () => repetirMenu(falso, t) } : null,
      !FINAIS.includes(e) && emFluxo(t) ? (t.fluxoPausado
        ? { label: '▶  Retomar o fluxo automático deste cartão', action: () => cmd('pausarFluxoCartao', t.id, false).catch(() => {}) }
        : { label: '⏸  Pausar o fluxo automático deste cartão', action: () => cmd('pausarFluxoCartao', t.id, true).catch(() => {}) }) : null,
      { label: '📜  Histórico', action: () => historico(t) },
      FINAIS.includes(e) && temWt ? { label: '🗑  Remover a worktree (a branch fica)', action: () => removerWorktree(t) } : null,
      !FINAIS.includes(e) ? { label: '✕  Cancelar o cartão', danger: true, action: () => cancelar(t) } : null,
    ].filter(Boolean));
  }

  // ---------------- fluxo automático entre agentes
  // Cada agente pode passar o cartão para um próximo. Quando a etapa dele termina com sucesso (ele escreve o
  // código da etapa com :OK e para; se a conexão pedir, os testes passam), o cartão vai sozinho para o próximo
  // e entra na fila. Falha, dúvida, silêncio, interrupção ou testes falhando param o fluxo com o motivo.
  const fluxoDe = (pid) => { const f = (dados?.fluxosPorProjeto || {})[pid] || {}; return { conexoes: f.conexoes || [], pausado: !!f.pausado }; };
  const conexaoDe = (pid, agId) => fluxoDe(pid).conexoes.find(c => c.de === agId) || null;
  const etapaAtual = (t) => { const e = (t.trabalhos || []).at(-1); return e && e.id ? e : null; };
  const emFluxo = (t, e = etapaAtual(t)) => !!e && !e.desfecho && (!!e.automatico || !!conexaoDe(t.projectId, e.agenteId));
  const temTestes = (pid) => ((dados?.testesPorProjeto || {})[pid] || []).length > 0;
  const MARCA_ETAPA = { ok: '✓', falhou: '✕', duvida: '?' };

  // no cabeçalho da lista: para quem este agente passa o cartão
  function linhaFluxo(proj, ag) {
    const con = conexaoDe(proj.id, ag.id);
    const recebe = fluxoDe(proj.id).conexoes.some(c => c.para === ag.id);
    if (!con && !recebe) return null;
    const prox = con && agentesDe(proj.id).find(a => a.id === con.para);
    return h('div', { class: 'kb-col-fluxo', title: 'Fluxo automático (clique para editar as conexões)', onclick: () => fluxoDialog(proj) },
      prox ? `⛓ passa para ${prox.icone} ${prox.nome}${con.testes && temTestes(proj.id) ? ' · 🧪 testes antes' : ''}` : '⛓ fim do fluxo: depois, a sua revisão');
  }
  // seta entre duas listas vizinhas ligadas no fluxo
  function setaFluxo(proj, a, b) {
    const con = b && conexaoDe(proj.id, a.id);
    if (!con || con.para !== b.id) return null;
    return h('div', { class: 'kb-seta' + (fluxoDe(proj.id).pausado ? ' pausado' : ''), title: `${a.nome} passa o cartão para ${b.nome}${con.testes && temTestes(proj.id) ? ', depois de os testes passarem' : ''}${fluxoDe(proj.id).pausado ? ' (fluxo pausado)' : ''}`,
      onclick: () => fluxoDialog(proj) }, '➜');
  }

  // os agentes que já trabalharam no cartão, com o resultado de cada etapa
  function trilha(t) {
    const etapas = (t.trabalhos || []).slice(-6);
    if (!etapas.length) return null;
    return h('div', { class: 'kb-trilha', title: 'Etapas deste cartão, em ordem (passe o mouse em cada uma). ⛓ = aberta pelo fluxo automático' },
      etapas.map((x, i) => [i ? h('span', { class: 'kb-trilha-seta' }, ' → ') : null,
        h('span', { class: 'kb-etapa r-' + (x.resultado || (x.desfecho ? 'fim' : 'aberta')), title: descEtapa(x) },
          (x.automatico ? '⛓' : '') + (x.icone ? x.icone + ' ' : '') + x.nome + (x.resultado ? ' ' + MARCA_ETAPA[x.resultado] : x.desfecho ? '' : ' …'))]));
  }
  function descEtapa(x) {
    const RES = { ok: 'OK', falhou: 'falhou', duvida: 'dúvida' };
    const DES = { avancou: 'passou para o próximo', fim: 'fim do fluxo', movido: 'cartão movido à mão', substituida: 'outro agente foi chamado' };
    return [`${x.nome}${x.automatico ? ' (aberta pelo fluxo)' : ''} · desde ${fmtDate(x.em)}`,
      x.ptyId ? `sessão #${x.ptyId}${(x.sessoes || []).length > 1 ? ` (${x.sessoes.length} sessões)` : ''}` : 'ainda sem sessão',
      x.codigo ? `código da etapa: ${x.codigo}` : null,
      x.resultado ? `resultado: ${RES[x.resultado]}${x.resultadoPor === 'voce' ? ' (confirmado por você)' : ''}${x.resumo ? ' — ' + x.resumo : ''}` : 'resultado: ainda não informado',
      x.desfecho ? `desfecho: ${DES[x.desfecho] || x.desfecho}` : null].filter(Boolean).join('\n');
  }
  function tabelaEtapas(t) {
    const etapas = (t.trabalhos || []).filter(x => x.id);
    if (!etapas.length) return null;
    const RES = { ok: '✓ OK', falhou: '✕ falhou', duvida: '? dúvida' };
    const DES = { avancou: '→ passou adiante', fim: '■ fim do fluxo', movido: 'movido à mão', substituida: 'substituída' };
    return [h('div', { class: 'fila-sec' }, 'Etapas (agente, sessão e resultado)'),
      h('table', { class: 'fila-hist' }, etapas.map((x, i) => h('tr', null,
        h('td', null, `${i + 1}. ${x.icone || ''} ${x.nome}${x.automatico ? ' ⛓' : ''}`),
        h('td', null, fmtDate(x.em), x.ptyId ? ` · sessão #${x.ptyId}` : ''),
        h('td', null, x.resultado ? RES[x.resultado] + (x.resultadoPor === 'voce' ? ' (você)' : '') + (x.resumo ? ' — ' + x.resumo : '') : '—'),
        h('td', null, DES[x.desfecho] || (x.desfecho ? x.desfecho : 'em aberto')))))];
  }

  // no cartão: o fluxo parou (motivo e o que dá para fazer) ou está pausado
  function blocoFluxo(t, et, prox, btn) {
    const fl = fluxoDe(t.projectId);
    if (t.fluxoParada) {
      const podeConfirmar = et && !et.desfecho && t.estado !== 'testes_falharam';
      return h('div', { class: 'fila-decisao kb-fluxo-parado' },
        h('div', null, '⛔ Fluxo parado: ', t.fluxoParada.motivo),
        h('div', { class: 'fila-opcoes' },
          podeConfirmar ? btn(prox ? `✓ Etapa OK: passar para ${prox.nome}` : '✓ Etapa OK', () => confirmarEtapa(t, et, prox), { primary: true, title: 'Você conferiu e a etapa deu certo: o fluxo segue' }) : null,
          t.sessao ? btn('⌨ Sessão', () => irParaSessao(t), { title: 'Responder ao agente na sessão dele' }) : null,
          btn('▶ Tentar seguir', () => cmd('pausarFluxoCartao', t.id, false).catch(() => {}), { title: 'Olhar de novo (ex.: depois de resolver um conflito ou rodar os testes); se o motivo continuar, o fluxo para outra vez' })));
    }
    if (t.fluxoPausado || fl.pausado) {
      return h('div', { class: 'fila-motivo' }, t.fluxoPausado ? '⏸ Fluxo automático pausado neste cartão (⋯ → Retomar).' : '⏸ Fluxo automático pausado no projeto (⛓ Fluxo).');
    }
    return null;
  }
  async function confirmarEtapa(t, et, prox) {
    const ok = await api.confirm({
      message: `Confirmar que a etapa de ${et.nome} deu certo?`,
      detail: (t.fluxoParada ? `O fluxo parou: ${t.fluxoParada.motivo}.\n\n` : '')
        + (prox ? `O cartão passa para ${prox.nome}, que abre numa sessão nova na mesma worktree quando houver vaga.` : 'Esta é a última etapa: o cartão fica esperando a sua revisão.')
        + ' Fica registrado no histórico que foi você quem confirmou.',
      ok: 'Confirmar',
    });
    if (ok) cmd('confirmarEtapa', t.id).catch(() => {});
  }

  // cria Programador, Testador e Revisor e liga um ao outro
  async function comecarEmFluxo(proj) {
    if (!await salvarAgentes(proj, MODELOS_AGENTE.slice(0, 3))) return;
    const ags = agentesDe(proj.id);
    try { await api.fila.cmd('definirFluxo', proj.id, { conexoes: ags.slice(0, -1).map((a, i) => ({ de: a.id, para: ags[i + 1].id, testes: true })) }); }
    catch (e) { toast(limpo(e), true, 8000); return; }
    await atualizarJa();
    toast('Fluxo criado: Programador → Testador → Revisor. Ponha um cartão no Programador e chame-o.', false, 7000);
  }

  // editar as conexões: para cada agente, para quem ele passa o cartão
  function fluxoDialog(proj) {
    const ags = agentesDe(proj.id);
    const fl = fluxoDe(proj.id);
    const testesDef = temTestes(proj.id);
    const nome = (id) => { const a = ags.find(x => x.id === id); return a ? `${a.icone} ${a.nome}` : '?'; };
    const linhas = ags.map(a => {
      const c = fl.conexoes.find(x => x.de === a.id);
      const sel = h('select', null, h('option', { value: '' }, '— ninguém (fim do fluxo)'),
        ags.filter(b => b.id !== a.id).map(b => h('option', { value: b.id, selected: c?.para === b.id }, `${b.icone} ${b.nome}`)));
      const testes = h('input', { type: 'checkbox', checked: c ? c.testes !== false : true });
      const lbl = h('label', { class: 'check', title: testesDef ? 'Roda os testes do projeto (🧪 Testes) na worktree antes de passar; se falharem, o fluxo para' : 'O projeto ainda não tem testes definidos (🧪 Testes): nada a rodar' }, testes, '🧪 testes antes');
      const el = h('div', { class: 'kb-fluxo-linha' }, h('span', { class: 'kb-fluxo-de' }, `${a.icone} ${a.nome}`), h('span', { class: 'muted' }, 'passa para'), sel, lbl);
      el.ler = () => ({ de: a.id, para: sel.value, testes: testes.checked });
      el.pintar = () => { testes.disabled = !sel.value; lbl.classList.toggle('muted', !sel.value); };
      el.definir = (para) => { sel.value = para || ''; };
      sel.addEventListener('change', desenhar); testes.addEventListener('change', desenhar);
      return el;
    });
    const pausado = h('input', { type: 'checkbox', checked: fl.pausado });
    const previa = h('div', { class: 'kb-fluxo-previa' });
    const erro = h('div', { class: 'fila-aviso err hidden' });
    const salvarBtn = h('button', { class: 'primary' }, 'Salvar');
    const ler = () => linhas.map(l => l.ler()).filter(c => c.para);
    function desenhar() {
      const cons = ler();
      const prox = new Map(cons.map(c => [c.de, c]));
      // ciclo: seguir a corrente volta para quem já passou
      let ciclo = null;
      for (const ini of prox.keys()) {
        const visto = [ini];
        let x = prox.get(ini)?.para;
        while (x && !ciclo) { if (visto.includes(x)) ciclo = [...visto.slice(visto.indexOf(x)), x]; visto.push(x); x = prox.get(x)?.para; }
        if (ciclo) break;
      }
      linhas.forEach(l => l.pintar());
      previa.classList.toggle('hidden', !!ciclo);
      erro.classList.toggle('hidden', !ciclo);
      erro.textContent = ciclo ? `Isto forma um ciclo (${ciclo.map(nome).join(' → ')}): o cartão nunca sairia do fluxo. Escolha “fim do fluxo” em um deles.` : '';
      salvarBtn.disabled = !!ciclo;
      // prévia: cada corrente que começa num agente que ninguém alimenta
      const recebem = new Set(cons.map(c => c.para));
      const inicios = ags.filter(a => prox.has(a.id) && !recebem.has(a.id));
      const correntes = ciclo ? [] : inicios.map(a => {
        const passos = [h('span', { class: 'kb-fluxo-no' }, nome(a.id))];
        let c = prox.get(a.id);
        while (c) {
          passos.push(h('span', { class: 'kb-fluxo-liga', title: c.testes && testesDef ? 'com os testes do projeto antes' : '' }, c.testes && testesDef ? ' ─🧪➜ ' : ' ──➜ '), h('span', { class: 'kb-fluxo-no' }, nome(c.para)));
          c = prox.get(c.para);
        }
        passos.push(h('span', { class: 'kb-fluxo-liga' }, ' ──➜ '), h('span', { class: 'kb-fluxo-no fim' }, '🔍 sua revisão'));
        return h('div', null, passos);
      });
      setKids(previa, correntes.length ? correntes : h('span', { class: 'muted' }, ciclo ? '' : 'Nenhuma conexão: cada agente só trabalha quando você chama (como antes).'));
    }
    salvarBtn.onclick = async () => {
      try { await api.fila.cmd('definirFluxo', proj.id, { conexoes: ler(), pausado: pausado.checked }); }
      catch (e) { toast(limpo(e), true, 9000); return; }
      m.close(); await atualizarJa();
      toast(ler().length ? (pausado.checked ? 'Fluxo salvo (pausado)' : 'Fluxo salvo') : 'Fluxo desligado');
    };
    const m = openModal({
      title: `⛓ Fluxo automático · ${proj.name}`,
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } },
          'Ligue os agentes para o cartão passar sozinho de um para o outro, na mesma worktree. Quando a etapa de um agente termina ',
          h('b', null, 'com sucesso'), ' (ele escreve o código da etapa seguido de :OK e para de trabalhar; se marcado, os testes do projeto passam), o cartão vai para o próximo e entra na fila: ',
          'a sessão nova começa quando houver vaga, respeitando o limite de agentes, as dependências e a pausa da fila.'),
        previa,
        h('div', { class: 'kb-fluxo-linhas' }, linhas),
        h('div', { class: 'fila-opcoes', style: { marginTop: '8px' } },
          h('button', { class: 'small', title: 'Cada lista passa para a da direita, na ordem do quadro', onclick: () => { linhas.forEach((l, i) => l.definir(ags[i + 1]?.id)); desenhar(); } }, '⇉ Ligar em sequência (ordem das listas)'),
          h('button', { class: 'small', onclick: () => { linhas.forEach(l => l.definir('')); desenhar(); } }, 'Desligar tudo')),
        erro,
        h('label', { class: 'check', style: { marginTop: '10px' } }, pausado, 'Pausar o fluxo deste projeto (os cartões terminam a etapa atual e esperam você retomar)'),
        h('div', { class: 'fila-nota' }, 'O fluxo para e mostra o motivo no cartão quando o agente informa falha ou dúvida, para sem informar o resultado, a sessão cai, o app reinicia no meio, os testes falham ou aparece um conflito. ',
          'Nunca faz commit, merge, push nem publica nada, e não conclui o cartão: a aprovação final é sempre sua, na revisão.'),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'), salvarBtn],
    });
    desenhar();
  }

  // ---------------- agentes (listas)
  async function salvarAgentes(proj, lista) {
    try { await api.fila.cmd('definirAgentes', proj.id, lista); }
    catch (e) { toast(limpo(e), true, 8000); return false; }
    await atualizarJa();
    return true;
  }
  const outrosComAgentes = (proj) => state.projects.filter(p => p.id !== proj.id && agentesDe(p.id).length);
  function copiarDeMenu(ev, proj) {
    showMenu(ev, outrosComAgentes(proj).map(p => ({
      label: `⧉  ${p.name} (${agentesDe(p.id).map(a => a.nome).join(', ')})`,
      action: () => salvarAgentes(proj, [...agentesDe(proj.id), ...agentesDe(p.id).map(({ id, ...a }) => a)]
        .filter((a, i, l) => l.findIndex(x => x.nome.toLowerCase() === a.nome.toLowerCase()) === i)),
    })));
  }

  function menuAgente(ev, proj, ag) {
    const lista = agentesDe(proj.id);
    const i = lista.findIndex(a => a.id === ag.id);
    const trocar = (j) => { const l = [...lista]; [l[i], l[j]] = [l[j], l[i]]; salvarAgentes(proj, l); };
    showMenu(ev, [
      { label: '✎  Editar o agente (o que faz, como se comporta)', action: () => agenteDialog(proj, ag) },
      i > 0 ? { label: '◀  Mover a lista para a esquerda', action: () => trocar(i - 1) } : null,
      i < lista.length - 1 ? { label: '▶  Mover a lista para a direita', action: () => trocar(i + 1) } : null,
      { label: '⧉  Duplicar', action: () => { const { id, ...resto } = ag; let n = 2; while (lista.some(a => a.nome.toLowerCase() === `${ag.nome} ${n}`.toLowerCase())) n++; salvarAgentes(proj, [...lista.slice(0, i + 1), { ...resto, nome: `${ag.nome} ${n}` }, ...lista.slice(i + 1)]); } },
      '-',
      { label: '🗑  Remover o agente', danger: true, action: async () => {
        const n = tarefas().filter(t => t.projectId === proj.id && colunaDe(t) === ag.id).length;
        if (!await api.confirm({ message: `Remover o agente “${ag.nome}”?`, detail: n ? `${n} cartão(ões) desta lista voltam para a Entrada. Nada é apagado: worktrees, branches e histórico ficam.` : 'A lista sai do quadro deste projeto.', ok: 'Remover' })) return;
        salvarAgentes(proj, lista.filter(a => a.id !== ag.id));
      } },
    ].filter(Boolean));
  }

  function agenteDialog(proj, ag) {
    const d = ag || { nome: '', icone: '🤖', cor: Object.keys(CORES_AG)[agentesDe(proj.id).length % 7], ferramenta: proj.defaultAgent === 'codex' ? 'codex' : 'claude', modelo: '', esforco: '', instrucoes: '', podeEditar: true, autoIniciar: false };
    const nome = h('input', { type: 'text', value: d.nome, placeholder: 'Ex.: Programador, Testador, Revisor…', maxlength: 40 });
    const icone = h('input', { type: 'text', value: d.icone, class: 'kb-icone-in', maxlength: 4, title: 'Um emoji para reconhecer a lista' });
    const cor = h('select', null, Object.keys(CORES_AG).map(c => h('option', { value: c, selected: d.cor === c }, c)));
    const ferramenta = h('select', null,
      h('option', { value: 'claude', selected: d.ferramenta !== 'codex' }, 'Claude Code'),
      h('option', { value: 'codex', selected: d.ferramenta === 'codex' }, 'Codex'));
    const pick = modelPicker({ proj, agent: ferramenta.value, initial: { model: d.modelo, effort: d.esforco } });
    ferramenta.addEventListener('change', () => pick.setAgent(ferramenta.value));
    const instrucoes = h('textarea', { class: 'mono', rows: 10, value: d.instrucoes, placeholder: 'O que este agente faz e como deve se comportar. Ex.: “Você é o QA: não corrija nada, rode os testes, descreva cada falha com passos, esperado e obtido…”' });
    const podeEditar = h('input', { type: 'checkbox', checked: d.podeEditar !== false });
    const auto = h('input', { type: 'checkbox', checked: !!d.autoIniciar });
    const amostra = h('span', { class: 'kb-amostra' });
    const pintar = () => { amostra.style.setProperty('--ag', CORES_AG[cor.value]); amostra.textContent = `${icone.value || '🤖'} ${nome.value || 'Agente'}`; };
    [nome, icone].forEach(x => x.addEventListener('input', pintar)); cor.addEventListener('change', pintar); pintar();
    const usarModelo = (mdl) => {
      nome.value = mdl.nome; icone.value = mdl.icone; cor.value = mdl.cor; instrucoes.value = mdl.instrucoes; podeEditar.checked = mdl.podeEditar; pintar();
    };

    const salvar = async () => {
      if (!nome.value.trim()) { toast('Dê um nome ao agente', true); nome.focus(); return; }
      if (pick.error()) { toast(pick.error(), true); return; }
      const novo = { id: ag?.id, nome: nome.value.trim(), icone: icone.value.trim(), cor: cor.value, ferramenta: ferramenta.value,
        modelo: pick.value.model, esforco: pick.value.effort, instrucoes: instrucoes.value, podeEditar: podeEditar.checked, autoIniciar: auto.checked };
      const lista = agentesDe(proj.id);
      if (await salvarAgentes(proj, ag ? lista.map(a => (a.id === ag.id ? novo : a)) : [...lista, novo])) {
        m.close(); aberta = true; aba = 'tarefas'; trocarVista('quadro');
        toast(ag ? 'Agente salvo' : `Lista “${novo.nome}” criada`);
      }
    };
    const m = openModal({
      title: ag ? `Agente · ${ag.nome}` : `Novo agente em ${proj.name}`,
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } }, 'Cada agente é uma lista do quadro deste projeto. Quando você chama o agente num cartão, ele abre numa aba, na worktree do cartão, com estas instruções e o texto do cartão. ',
          'Ele nunca faz commit, merge, push nem instala dependências.'),
        !ag ? h('div', { class: 'kb-modelos' }, h('span', { class: 'muted' }, 'Começar de um modelo: '), MODELOS_AGENTE.map(mdl => h('button', { class: 'small', onclick: () => usarModelo(mdl) }, `${mdl.icone} ${mdl.nome}`))) : null,
        h('div', { class: 'row3 even', style: { marginTop: '4px' } },
          h('div', null, h('label', null, 'Nome'), nome),
          h('div', null, h('label', null, 'Ícone e cor'), h('div', { class: 'kb-icone-cor' }, icone, cor)),
          h('div', null, h('label', null, 'Como fica'), amostra)),
        h('div', { class: 'row3 even' },
          h('div', null, h('label', null, 'Ferramenta'), ferramenta),
          h('div', null, h('label', null, 'Modelo'), pick.modelEl),
          h('div', null, h('label', null, 'Esforço'), pick.effortEl)),
        h('label', null, 'Instruções: o que ele faz e como se comporta'), instrucoes,
        h('label', { class: 'check', style: { marginTop: '10px' } }, podeEditar, 'Pode alterar arquivos (desmarcado: só lê, roda comandos e relata; no Claude as ferramentas de edição ficam bloqueadas, no Codex o sandbox fica só leitura)'),
        h('label', { class: 'check' }, auto, 'Começar sozinho quando um cartão for arrastado para esta lista'),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'), h('button', { class: 'primary', onclick: salvar }, ag ? 'Salvar' : 'Criar agente')],
    });
    setTimeout(() => nome.focus(), 30);
  }

  // ---------------- integração com a branch de destino (vem do Git, não de "Concluída")
  // Selo com forma própria (cantos retos, ⇄) para não se confundir com o estado da tarefa (pílula)
  // nem com o lugar (⎇ tracejado).
  const INT_UI = {
    mesclada: { cls: 'ok', ico: '✓', txt: 'mesclada' },
    pendente: { cls: 'pend', ico: '↑', txt: 'pendente' },
    conflito: { cls: 'conf', ico: '✕', txt: 'conflito' },
    sem_mudancas: { cls: 'nada', ico: '∅', txt: 'nada a mesclar' },
    desconhecido: { cls: 'desc', ico: '?', txt: 'desconhecido' },
  };
  const RI = (k) => dados?.rotulos?.integracao?.[k] || k;
  const RM = (k) => dados?.rotulos?.metodo?.[k] || k;
  const hora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
  const verificadaEm = (t) => dados?.integracaoVerificadaEm?.[t.id] || t.integracao?.em || null;
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  function textoIntegracao(t) {
    const i = t.integracao;
    if (!i) return 'Integração ainda não verificada.';
    const L = [];
    L.push(`Integração com ${i.destino ? `“${i.destino}”${i.destinoSha ? ` (${i.destinoSha.slice(0, 7)})` : ''}` : '(sem branch de destino)'}: ${RI(i.estado)}`);
    if (i.metodo) L.push('Prova: ' + RM(i.metodo));
    if (i.motivo) L.push('Motivo: ' + i.motivo);
    if (i.arquivos) L.push(`${plural(i.arquivos, 'arquivo alterado', 'arquivos alterados')} pela tarefa · ${i.noDestino || 0} já no destino · ${(i.pendentes || []).length} fora dele`);
    if ((i.conflitantes || []).length) L.push('Daria conflito em: ' + i.conflitantes.join(', '));
    if (i.naoCommitadas) L.push(`${plural(i.naoCommitadas, 'alteração não commitada', 'alterações não commitadas')} na worktree (precisam de commit antes de mesclar)`);
    if (i.origem) L.push('Comparado pela ' + ({ worktree: 'pasta da worktree', branch: 'branch da tarefa (worktree removida)', commit_registrado: 'último commit registrado (worktree e branch removidas)' }[i.origem] || i.origem));
    for (const a of i.avisos || []) L.push('⚠ ' + a);
    if (i.ultimoConhecido) L.push(`Último estado comprovado: ${RI(i.ultimoConhecido.estado)}${i.ultimoConhecido.destino ? ` em “${i.ultimoConhecido.destino}”` : ''} (${hora(i.ultimoConhecido.em)})`);
    if (verificadaEm(t)) L.push('Verificado em ' + hora(verificadaEm(t)));
    return L.join('\n');
  }

  function integracaoChip(t) {
    if (!t.worktree) return null;
    const i = t.integracao;
    const ui = i ? INT_UI[i.estado] || INT_UI.desconhecido : null;
    const rotulo = !i ? '⇄ verificando…'
      : i.estado === 'desconhecido' ? `⇄ ? ${i.destino ? i.destino + ': ' : ''}desconhecido`
      : i.estado === 'sem_mudancas' ? `⇄ ${ui.ico} nada a mesclar`
      : `⇄ ${i.destino}: ${ui.ico} ${ui.txt}`;
    return h('span', {
      class: `kb-int i-${ui ? ui.cls : 'nada'}`,
      title: textoIntegracao(t) + '\n\nConcluir ou aprovar a revisão não mescla nada: este selo vem do estado real do Git.\nClique para verificar de novo, ver detalhes ou trocar a branch de destino.',
      onclick: (e) => { e.stopPropagation(); menuIntegracao(e, t); },
    }, rotulo);
  }

  function menuIntegracao(ev, t) {
    const alvo = ev.currentTarget; // depois que o menu fecha, o evento não guarda mais o botão
    showMenu(ev, [
      { label: '↻  Verificar agora', action: () => verificarAgora(t) },
      { label: '📋  Detalhes da integração', action: () => detalhesIntegracao(t) },
      { label: '⇄  Trocar a branch de destino…', action: () => escolherDestino(alvo, t) },
    ]);
  }
  async function verificarAgora(t) {
    try { await api.fila.cmd('verificarIntegracao', t.id); } catch (e) { toast(limpo(e), true); return; }
    await atualizarJa();
    const i = porId(t.id)?.integracao;
    if (i) toast(`#${t.numero}: ${RI(i.estado)}${i.destino ? ` em ${i.destino}` : ''}`);
  }
  async function escolherDestino(alvo, t) {
    let r;
    try { r = await api.fila.cmd('branchesDestino', t.id); } catch (e) { toast(limpo(e), true); return; }
    const falso = { stopPropagation() {}, currentTarget: alvo && alvo.isConnected ? alvo : document.querySelector('#btn-fila') };
    showMenu(falso, r.branches.length ? r.branches.slice(0, 25).map(b => ({
      label: `${b === r.destino ? '●' : '○'}  ${b}${b === r.sugerido ? '  (de onde a worktree nasceu)' : ''}${b === r.atual ? '  (aberta no projeto)' : ''}`,
      action: async () => {
        try { await api.fila.cmd('definirDestino', t.id, b); } catch (e) { toast(limpo(e), true); return; }
        await atualizarJa(); toast(`Destino de #${t.numero}: ${b}`);
      },
    })) : [{ label: 'Nenhuma outra branch local', action: () => {} }]);
  }
  function detalhesIntegracao(t) {
    const i = t.integracao;
    const lista = (titulo, itens, cls) => (itens || []).length ? [h('div', { class: 'fila-sec' }, titulo), h('ul', { class: 'fila-res' }, itens.map(f => h('li', { class: cls }, h('span', null, f))))] : null;
    const m = openModal({
      title: `Integração · #${t.numero} ${t.titulo}`,
      body: [
        h('pre', { class: 'fila-log small' }, textoIntegracao(t)),
        i ? lista('Daria conflito', i.conflitantes, 'sit-falhou') : null,
        i ? lista('Ainda não estão no destino', (i.pendentes || []).filter(f => !(i.conflitantes || []).includes(f)), 'sit-pendente') : null,
        i ? lista('Não deu para simular (binário)', i.incertos, 'sit-desatualizado') : null,
        h('div', { class: 'fila-nota' }, 'O app só lê o Git: não mescla, não commita, não faz push e não remove worktree. Para integrar, commite na worktree e mescle pelo ⎇ Git ou pelo terminal; o selo atualiza sozinho.'),
      ],
      foot: [h('button', { onclick: () => { m.close(); verificarAgora(t); } }, '↻ Verificar agora'), h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Fechar')],
    });
  }
  // a janela voltou ao foco (talvez você tenha mesclado no terminal): reverifica, no máximo a cada 15 s
  let ultimaPorFoco = 0;
  function verificarIntegracoes() {
    if (!dados || Date.now() - ultimaPorFoco < 15000) return;
    ultimaPorFoco = Date.now();
    api.fila.cmd('verificarIntegracao').then(() => atualizarJa()).catch(() => {});
  }
  window.addEventListener('focus', verificarIntegracoes);

  // para as abas do terminal e a lista de projetos: a sessão é de um cartão com worktree?
  function sessaoWorktree(s) {
    if (!s?.taskId) return null;
    const t = porId(s.taskId);
    if (!t?.worktree || t.worktree.removidaEm) return null;
    const ag = t.agenteColuna ? agentesDe(t.projectId).find(a => a.id === t.agenteColuna) : null;
    const i = t.integracao;
    return { numero: t.numero, titulo: t.titulo, branch: t.worktree.branch, pasta: t.worktree.pasta, agente: ag?.nome || '',
      integracao: i ? `${RI(i.estado)}${i.destino ? ` (destino: ${i.destino})` : ''}` : 'ainda não verificada' };
  }
  const worktreesAtivas = (pid) => tarefas().filter(t => t.projectId === pid && !FINAIS.includes(t.estado) && t.worktree && !t.worktree.removidaEm).length;

  async function confirmarExterna(t) {
    if (!await api.confirm({ message: `Iniciar a tarefa #${t.numero} agora?`, detail: 'Ela foi marcada como tendo efeitos externos (deploy, SSH, e-mail, APIs…). O agente vai trabalhar na worktree, mas o que ele fizer fora desta máquina não tem volta.', ok: 'Iniciar' })) return;
    cmd('confirmarExecucao', t.id);
  }
  async function parar(t) {
    if (!await api.confirm({ message: `Parar a tarefa #${t.numero}?`, detail: 'O agente recebe Esc (interrompe o que está fazendo) e os testes em andamento são encerrados. A worktree e a sessão continuam abertas; depois dá para repetir.', ok: 'Parar' })) return;
    cmd('parar', t.id);
  }
  async function cancelar(t) {
    if (!await api.confirm({ message: `Cancelar a tarefa #${t.numero}?`, detail: 'Ela sai da fila. A worktree, a branch e a aba da sessão são mantidas: nada é apagado.', ok: 'Cancelar tarefa', cancel: 'Voltar' })) return;
    cmd('cancelar', t.id);
  }
  async function removerWorktree(t) {
    if (!await api.confirm({ message: `Remover a worktree da tarefa #${t.numero}?`, detail: `${t.worktree.pasta}\n\nSó funciona se ela não tiver nenhuma alteração (o Git recusa). A branch ${t.worktree.branch} continua existindo.`, ok: 'Remover' })) return;
    cmd('removerWorktree', t.id).then(() => toast('Worktree removida (a branch ficou)')).catch(() => {});
  }

  function repetirMenu(ev, t) {
    const temWt = t.worktree && !t.worktree.removidaEm;
    const conf = async (msg, detail, fn) => { if (await api.confirm({ message: msg, detail, ok: 'Repetir' })) fn(); };
    showMenu(ev, [
      temWt ? { label: '↻  Continuar a conversa do agente (mesma worktree)', action: () => conf(`Continuar a tarefa #${t.numero}?`, 'Abre uma sessão nova do agente na worktree, continuando a última conversa (--continue / resume).', () => cmd('repetir', t.id, 'continuar')) } : null,
      { label: '▶  Mandar a tarefa de novo' + (temWt ? ' (mesma worktree)' : ''), action: () => conf(`Mandar a tarefa #${t.numero} de novo?`, 'Volta para a fila e abre uma sessão nova do agente com o texto da tarefa.' + (temWt ? ' As alterações que já estão na worktree continuam lá.' : ''), () => cmd('repetir', t.id, 'fila')) },
      { label: '✦  Recomeçar numa worktree nova', action: () => conf(`Recomeçar a tarefa #${t.numero} do zero?`, 'Cria outra worktree e outra branch. A atual fica guardada como está (nada é apagado).', () => cmd('repetir', t.id, 'nova_worktree')) },
      temWt ? { label: '🧪  Só rodar os testes', action: () => conf(`Rodar os testes da tarefa #${t.numero}?`, 'Os testes rodam no estado atual da worktree.', () => cmd('repetir', t.id, 'testes')) } : null,
    ].filter(Boolean));
  }

  // ------------------------------------------------------------------ testes de interface
  function listaInterface(lista) {
    const desk = (dados?.bloqueios || []).find(b => /^desktop:/.test(b.nome));
    const ord = { executando: 0, na_fila: 1, aguardando_liberacao: 2 };
    const ativos = lista.filter(e => e.estado in ord).sort((a, b) => ord[a.estado] - ord[b.estado] || (a.criadaEm < b.criadaEm ? -1 : 1));
    const fim = lista.filter(e => !(e.estado in ord)).sort((a, b) => (a.fimEm < b.fimEm ? 1 : -1)).slice(0, 15);
    const linha = (e) => {
      const t = porId(e.tarefaId);
      return h('li', { class: 'fila-ui t-' + e.estado },
        h('div', { class: 'card-top' },
          h('span', { class: 'card-title' }, `🖱 ${e.nome}`),
          h('span', { class: 'fila-pill' }, RE(e.estado))),
        h('div', { class: 'card-meta' }, t ? `tarefa #${t.numero} · ${t.titulo}` : '', ` · até ${e.timeoutMin} min`, e.motivo ? ` · ${e.motivo}` : ''),
        h('div', { class: 'card-actions' },
          e.estado === 'aguardando_liberacao' ? h('button', { class: 'small primary', onclick: () => liberar(e) }, '🖱 Liberar a área de trabalho') : null,
          ['aguardando_liberacao', 'na_fila', 'executando'].includes(e.estado) ? h('button', { class: 'small danger', onclick: () => cmd('cancelarExecucao', e.id) }, e.estado === 'executando' ? '⏹ Parar' : '✕ Cancelar') : null,
          e.log || e.estado === 'executando' ? h('button', { class: 'small', onclick: () => verLog(e) }, '📄 Log') : null));
    };
    return h('div', null,
      h('div', { class: 'fila-nota' }, 'Testes que usam mouse, teclado ou o foco das janelas rodam ', h('b', null, 'um por vez'),
        ' e só depois que você libera a área de trabalho. Enquanto um roda, não use o computador.',
        desk ? h('div', { class: 'fila-desk' }, `● Área de trabalho em uso: ${desk.dono?.teste || desk.dono?.descricao || desk.nome}${desk.dono?.tarefa ? ` (tarefa #${desk.dono.tarefa})` : ''}`) : null),
      ativos.length ? h('ul', { class: 'fila-list' }, ativos.map(linha)) : h('div', { class: 'empty-list' }, 'Nenhum teste de interface esperando.'),
      fim.length ? [h('div', { class: 'fila-sec' }, 'Últimos resultados'), h('ul', { class: 'fila-list' }, fim.map(linha))] : null);
  }
  async function liberar(e) {
    const ok = await api.confirm({
      message: `Liberar a área de trabalho para “${e.nome}”?`,
      detail: `O teste vai usar o mouse, o teclado e o foco das janelas por até ${e.timeoutMin} min. Salve o que estiver fazendo e não use o computador enquanto ele roda. Ele começa assim que nenhum outro teste de interface estiver rodando.`,
      ok: 'Liberar',
    });
    if (ok) cmd('liberarExecucao', e.id);
  }

  // ------------------------------------------------------------------ logs e histórico
  async function verLog(e) {
    const pre = h('pre', { class: 'fila-log' }, 'Carregando…');
    let timer = null;
    const carregar = async () => {
      const r = await api.fila.cmd('log', e.id).catch(err => ({ texto: limpo(err) }));
      const fim = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 20;
      pre.textContent = (r.cortado ? '…(início cortado)\n' : '') + (semAnsi(r.texto) || '(sem saída ainda)');
      if (fim) pre.scrollTop = pre.scrollHeight;
      const atual = execucoes().find(x => x.id === e.id);
      if (atual?.estado === 'executando') timer = setTimeout(carregar, 2000);
    };
    const m = openModal({
      title: `Log · ${e.nome}`, body: [h('div', { class: 'hint' }, `${RE(e.estado)}${e.codigo != null ? ` · código ${e.codigo}` : ''}${e.motivo ? ' · ' + e.motivo : ''}`), pre],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => { m.close(); clearTimeout(timer); } }, 'Fechar')],
      onEsc: () => { m.close(); clearTimeout(timer); },
    });
    await carregar();
    pre.scrollTop = pre.scrollHeight;
  }

  async function historico(t) {
    const evs = await api.fila.cmd('eventos', t.id).catch(() => []);
    const linhas = (t.historico || []).map(x => h('tr', null, h('td', null, fmtDate(x.em)), h('td', null, x.de ? `${RT(x.de)} → ${RT(x.para)}` : RT(x.para)), h('td', null, x.motivo || '')));
    const extra = evs.filter(x => x.tipo !== 'tarefa' || x.acao).map(x => h('tr', null, h('td', null, fmtDate(x.em)), h('td', null, x.tipo), h('td', null, x.acao || x.texto || x.escolha || x.branch || x.pasta || '')));
    const m = openModal({
      title: `Histórico · #${t.numero} ${t.titulo}`,
      body: [
        h('div', { class: 'hint' }, 'Texto da tarefa:'), h('pre', { class: 'fila-log small' }, t.prompt),
        t.worktree ? h('div', { class: 'hint' }, `Worktree: ${t.worktree.pasta} · branch ${t.worktree.branch} · base ${(t.worktree.baseRef || '')} ${t.worktree.baseSha.slice(0, 7)}${t.worktree.removidaEm ? ' · removida' : ''}`) : null,
        (t.worktreesAnteriores || []).length ? h('div', { class: 'hint' }, 'Worktrees anteriores (guardadas): ', t.worktreesAnteriores.map(w => `${w.branch} em ${w.pasta}`).join('; ')) : null,
        (t.avisos || []).length ? h('div', { class: 'fila-motivo' }, t.avisos.join(' ')) : null,
        tabelaEtapas(t),
        h('table', { class: 'fila-hist' }, linhas, extra),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Fechar')],
    });
  }

  // ------------------------------------------------------------------ nova / editar tarefa
  // quadro: o cartão nasce numa lista (Entrada ou um agente) e quem roda é o agente da lista
  async function novaTarefa({ prompt = null, tarefa = null, quadro = vista === 'quadro' && !tarefa, coluna = 'entrada' }) {
    const proj = tarefa ? state.projects.find(p => p.id === tarefa.projectId) : prompt ? state.projects.find(p => p.id === prompt.projectId) : currentProject();
    if (!proj) { toast('Escolha um projeto', true); return; }
    if (!dados && !erroInicio) { try { dados = await api.fila.iniciar(); } catch (e) { erroInicio = limpo(e); } }
    if (erroInicio) { toast('A fila não abriu: ' + erroInicio, true); return; }
    const agColuna = quadro ? agentesDe(proj.id).find(a => a.id === coluna) || null : null;
    const d = tarefa || {
      titulo: prompt?.title || '', prompt: prompt?.body || '', agente: prompt?.agent || proj.defaultAgent || 'claude',
      modelo: prompt?.model || '', esforco: prompt?.effort || '', base: 'HEAD', dependeDe: [], efeitosExternos: false,
    };
    const titulo = h('input', { type: 'text', value: d.titulo, placeholder: 'Ex.: Corrigir o cadastro de clientes' });
    const texto = h('textarea', { class: 'mono', rows: 10, value: d.prompt, placeholder: 'O que o agente deve fazer nesta tarefa…' });
    const agente = h('select', null,
      h('option', { value: 'claude', selected: d.agente !== 'codex' }, 'Claude Code'),
      h('option', { value: 'codex', selected: d.agente === 'codex' }, 'Codex'));
    const pick = modelPicker({ proj, agent: agente.value, initial: { model: d.modelo, effort: d.esforco } });
    agente.addEventListener('change', () => pick.setAgent(agente.value));
    const base = h('input', { type: 'text', value: d.base || 'HEAD', placeholder: 'HEAD, main, um commit…' });
    const externos = h('input', { type: 'checkbox', checked: !!d.efeitosExternos });
    const outras = tarefas().filter(x => x.projectId === proj.id && x.id !== d.id && x.estado !== 'cancelada').sort((a, b) => b.numero - a.numero);
    const depChecks = outras.map(o => ({ o, el: h('input', { type: 'checkbox', checked: (d.dependeDe || []).includes(o.id) }) }));
    const verif = h('div', { class: 'fila-verif' }, 'Verificando o repositório…');
    let podeCriar = true;
    const verificar = async () => {
      const v = await api.fila.cmd('preVerificar', proj.id, base.value.trim() || 'HEAD').catch(e => ({ ok: false, erros: [limpo(e)], avisos: [] }));
      podeCriar = v.ok;
      setKids(verif,
        v.ok ? h('div', { class: 'ok' }, `✓ A worktree vai nascer de ${v.baseRef ? v.baseRef + ' ' : ''}${(v.baseSha || '').slice(0, 7)}.`) : null,
        v.erros.map(x => h('div', { class: 'err' }, '✕ ' + x)), v.avisos.map(x => h('div', { class: 'warn' }, '⚠ ' + x)));
    };
    base.addEventListener('change', verificar);
    verificar();

    const salvar = async (enfileirar, chamarAgora = false) => {
      if (!texto.value.trim()) { toast(quadro ? 'Escreva o que precisa ser feito' : 'O texto da tarefa está vazio', true); texto.focus(); return; }
      if (!quadro && pick.error()) { toast(pick.error(), true); return; }
      if ((enfileirar || chamarAgora) && !podeCriar) { toast('Corrija o que impede criar a worktree antes (veja acima).', true); return; }
      const campos = { titulo: titulo.value, prompt: texto.value, base: base.value.trim() || 'HEAD', efeitosExternos: externos.checked,
        ...(quadro ? {} : { agente: agente.value, modelo: pick.value.model, esforco: pick.value.effort }) };
      const deps = depChecks.filter(x => x.el.checked).map(x => x.o.id);
      let nova = null;
      try {
        if (tarefa) {
          await api.fila.cmd('editar', tarefa.id, campos);
          await api.fila.cmd('dependencias', tarefa.id, deps);
          if (enfileirar && tarefa.estado === 'rascunho') await api.fila.cmd('enfileirar', tarefa.id);
        } else {
          nova = await api.fila.cmd('criar', { agente: agente.value, ...campos, projectId: proj.id, promptId: prompt?.id || null, dependeDe: deps,
            enfileirar: quadro ? false : enfileirar, ...(quadro ? { coluna } : {}) });
        }
      } catch (e) { toast(limpo(e), true, 9000); return; }
      m.close();
      aberta = true; aba = 'tarefas';
      if (quadro) { vista = 'quadro'; localStorage.setItem('fila.vista', 'quadro'); }
      if (state.currentProjectId !== proj.id) selectProject(proj.id);
      await atualizarJa();
      if (chamarAgora && nova && agColuna) { chamar(porId(nova.id) || nova, agColuna); return; }
      toast(quadro ? (tarefa ? 'Cartão salvo' : `Cartão #${nova?.numero ?? ''} criado em ${agColuna ? agColuna.nome : 'Entrada'}`) : enfileirar ? 'Tarefa na fila' : 'Tarefa salva como rascunho');
    };

    const footQuadro = () => [
      h('span', { class: 'spacer' }),
      h('button', { onclick: () => m.close() }, 'Cancelar'),
      tarefa ? h('button', { class: 'primary', onclick: () => salvar(false) }, 'Salvar') : [
        h('button', { class: agColuna ? '' : 'primary', onclick: () => salvar(false) }, agColuna ? `Criar em ${agColuna.nome}` : 'Criar cartão'),
        agColuna ? h('button', { class: 'primary', onclick: () => salvar(false, true) }, `Criar e chamar ${agColuna.icone} ${agColuna.nome}`) : null,
      ],
    ];
    const m = openModal({
      title: quadro ? (tarefa ? `Editar cartão #${tarefa.numero}` : `Novo cartão · ${agColuna ? agColuna.icone + ' ' + agColuna.nome : '📥 Entrada'}`)
        : tarefa ? `Editar tarefa #${tarefa.numero}` : 'Nova tarefa na fila',
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } }, quadro
          ? `Projeto: ${proj.name}. Cada agente que você chamar neste cartão recebe este texto junto com as instruções dele. Tudo roda numa worktree Git própria do cartão (pasta e branch 2m/… separadas); a pasta do projeto não é tocada.`
          : `Projeto: ${proj.name}. A tarefa roda numa worktree Git própria (pasta e branch 2m/… separadas); a pasta do projeto não é tocada.`),
        h('label', null, 'Título'), titulo,
        h('label', null, quadro ? 'O que precisa ser feito (objetivo, detalhes, critérios de aceite)' : 'Tarefa (o texto que o agente recebe)'), texto,
        quadro ? null : h('div', { class: 'row3 even', style: { marginTop: '4px' } },
          h('div', null, h('label', null, 'Rodar com'), agente),
          h('div', null, h('label', null, 'Modelo'), pick.modelEl),
          h('div', null, h('label', null, 'Esforço'), pick.effortEl)),
        h('label', null, 'Base da worktree'), base,
        verif,
        outras.length ? [h('label', null, 'Depende de (só começa quando estas estiverem concluídas)'),
          h('div', { class: 'fila-deps' }, depChecks.map(x => h('label', { class: 'check' }, x.el, `#${x.o.numero} ${x.o.titulo}`, h('span', { class: 'muted' }, ` · ${RT(x.o.estado)}`))))] : null,
        h('label', { class: 'check', style: { marginTop: '10px' } }, externos, 'Tem efeitos externos (deploy, SSH, e-mail, APIs…): pedir confirmação a cada execução'),
      ],
      foot: quadro ? footQuadro() : [
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => m.close() }, 'Cancelar'),
        !tarefa || tarefa.estado === 'rascunho' ? h('button', { onclick: () => salvar(false) }, 'Salvar como rascunho') : null,
        h('button', { class: 'primary', onclick: () => salvar(!tarefa || tarefa.estado === 'rascunho' ? true : false) }, !tarefa || tarefa.estado === 'rascunho' ? 'Enfileirar' : 'Salvar'),
      ],
    });
    setTimeout(() => (d.prompt ? titulo : texto).focus(), 30);
  }

  // ------------------------------------------------------------------ prompts ativos → Entrada
  // Leva de uma vez para a Entrada do quadro os prompts ativos (os que não estão como “Usado”) do projeto.
  // Antes mostra a prévia: o que vira cartão e o que fica de fora por já ter cartão. Os cartões nascem
  // parados (rascunho na Entrada): nenhum agente começa sozinho. O texto e o status dos prompts não mudam.
  const promptParaEnvio = (p, proj) => ({ id: p.id, projectId: p.projectId, title: p.title, body: p.body, status: p.status,
    agent: p.agent || proj.defaultAgent || 'claude', model: p.model || '', effort: p.effort || '' });
  const umaLinha = (s, max = 140) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

  async function enviarPromptsAtivos(proj = currentProject()) {
    if (!proj) { toast('Escolha um projeto', true); return; }
    if (!dados && !erroInicio) { try { dados = await api.fila.iniciar(); } catch (e) { erroInicio = limpo(e); } }
    if (erroInicio) { toast('A fila não abriu: ' + erroInicio, true); return; }
    const ativos = projectPrompts(proj.id).filter(p => p.status !== 'usado');
    if (!ativos.length) { toast('Este projeto não tem prompts ativos: os que existem já estão como “Usado”.'); return; }
    const envio = ativos.map(p => promptParaEnvio(p, proj));
    let previa;
    try { previa = await api.fila.cmd('previaPrompts', proj.id, envio); } catch (e) { toast(limpo(e), true, 9000); return; }
    const original = new Map(ativos.map(p => [p.id, p]));
    const porIdEnvio = new Map(envio.map(p => [p.id, p]));

    const criarBtn = h('button', { class: 'primary' });
    const checks = previa.novos.map(p => ({ p, el: h('input', { type: 'checkbox', checked: true, onchange: () => contar() }) }));
    const marcados = () => checks.filter(x => x.el.checked);
    function contar() {
      const n = marcados().length;
      criarBtn.textContent = n ? `Criar ${n} cartão${n > 1 ? 'ões' : ''} na Entrada` : 'Nenhum selecionado';
      criarBtn.disabled = !n;
    }
    const marcarTodos = (v) => { for (const x of checks) x.el.checked = v; contar(); };
    const statusChip = (s) => h('span', { class: `chip st-${s}`, style: { cursor: 'default' } }, ST[s]?.label || s);
    const linhaNovo = ({ p, el }) => {
      const nota = original.get(p.id)?.note;
      return h('label', { class: 'check fila-envio-item', title: p.texto },
        el,
        h('div', { class: 'fila-envio-txt' },
          h('div', null, h('b', null, p.titulo || '(sem título)'), ' ', statusChip(p.status)),
          h('div', { class: 'muted' }, umaLinha(p.texto)),
          p.status === 'espera' && nota ? h('div', { class: 'fila-envio-nota' }, '⏳ ', nota) : null));
    };
    const linhaFora = (x) => h('li', { title: x.prompt.texto },
      h('b', null, x.prompt.titulo || '(sem título)'), ' — ',
      x.cartao ? `${x.motivo}: #${x.cartao.numero} ${x.cartao.titulo} (${RT(x.cartao.estado)}${x.cartao.coluna !== 'entrada' ? ' · ' + nomeColunaUi(proj.id, x.cartao.coluna) : ''})` : x.motivo);

    const enviar = async () => {
      const sel = marcados().map(x => porIdEnvio.get(x.p.id)).filter(Boolean);
      if (!sel.length) return;
      criarBtn.disabled = true;
      let r;
      try { r = await api.fila.cmd('criarDePrompts', proj.id, sel); }
      catch (e) { toast(limpo(e), true, 9000); contar(); return; }
      m.close();
      aberta = true; aba = 'tarefas'; vista = 'quadro'; localStorage.setItem('fila.vista', 'quadro');
      if (state.currentProjectId !== proj.id) selectProject(proj.id);
      await atualizarJa();
      const n = r.criadas.length, fora = r.repetidos.length;
      toast(n ? `${n} cartão${n > 1 ? 'ões' : ''} criado${n > 1 ? 's' : ''} na Entrada (#${r.criadas.map(t => t.numero).join(', #')}). Nenhum agente foi iniciado: revise as dependências e chame quando quiser.`
        + (fora ? ` ${fora} já tinha${fora > 1 ? 'm' : ''} cartão e ficou de fora.` : '')
        : 'Nenhum cartão novo: todos já estavam no quadro.', false, 9000);
    };

    const fora = [...previa.repetidos, ...previa.ignorados];
    const m = openModal({
      title: `Prompts ativos → 📥 Entrada · ${proj.name}`,
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } },
          'Cada prompt marcado vira um cartão na Entrada do quadro, com o mesmo texto. Os cartões ficam parados: nenhum agente começa sozinho. ',
          'Depois, ajuste as dependências (✎ no cartão) e arraste para um agente quando quiser começar. O texto e o status dos prompts não mudam.'),
        previa.novos.length ? [
          h('div', { class: 'fila-envio-cab' },
            h('b', null, `Vão virar cartão (${previa.novos.length})`), h('span', { class: 'spacer' }),
            h('button', { class: 'small ghost', onclick: () => marcarTodos(true) }, 'Todos'),
            h('button', { class: 'small ghost', onclick: () => marcarTodos(false) }, 'Nenhum')),
          h('div', { class: 'fila-envio' }, checks.map(linhaNovo)),
        ] : h('div', { class: 'fila-aviso', style: { margin: '10px 0' } }, 'Todos os prompts ativos deste projeto já têm cartão no quadro. Nada a criar.'),
        fora.length ? [
          h('div', { class: 'fila-envio-cab' }, h('b', null, `Ficam de fora (${fora.length})`), h('span', { class: 'muted' }, ' · para não duplicar cartões')),
          h('ul', { class: 'fila-envio-fora' }, fora.map(linhaFora)),
        ] : null,
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, previa.novos.length ? 'Cancelar' : 'Fechar'),
        previa.novos.length ? criarBtn : null],
    });
    criarBtn.onclick = enviar;
    contar();
  }
  const nomeColunaUi = (pid, coluna) => coluna === 'concluido' ? nomeConcluido(pid) : agentesDe(pid).find(a => a.id === coluna)?.nome || 'Entrada';

  // ------------------------------------------------------------------ limite de agentes do projeto
  // Um limite por projeto, sem teto somando todos: 10 aqui e 10 em outro projeto rodam juntos.
  function limiteBtn(proj) {
    const l = dados?.limites?.[proj.id];
    if (!l) return null;
    const esperando = tarefas().filter(t => t.projectId === proj.id && t.estado === 'na_fila').length;
    return h('button', { class: 'small fila-lim' + (l.ativos > l.limite ? ' acima' : ''),
      title: `Agentes trabalhando neste projeto agora: ${l.ativos} de no máximo ${l.limite}${l.personalizado ? '' : ' (padrão)'}.\nClique para mudar o limite deste projeto.`,
      onclick: () => limiteDialog(proj) }, `👥 ${l.ativos}/${l.limite}`,
      !l.livre && esperando ? h('span', { class: 'muted' }, ` · ${esperando} esperando vaga`) : null);
  }
  // avisos conforme o número: sem teto, mas sem esconder o preço
  function avisosLimite(n, ativos, atual = n, esperando = 0) {
    const A = [];
    if (n > atual && n > ativos && esperando) A.push(['info', `Ao salvar, até ${Math.min(esperando, n - ativos)} tarefa(s) da fila que já podem começar começam na hora.`]);
    if (n < ativos) A.push(['info', `Há ${ativos} agentes trabalhando agora. Nenhum é parado: o projeto só não começa tarefas novas até ficar abaixo de ${n}.`]);
    if (n >= 4) A.push(['custo', `Custo e cota: cada agente consome tokens por conta própria. Com ${n} ao mesmo tempo, o gasto (ou o consumo do limite do seu plano) pode chegar a ${n}× o de um agente, e os limites de uso por minuto ou por janela de horas são atingidos mais rápido; quando isso acontece, os agentes ficam esperando ou param com erro.`]);
    if (n >= 6) A.push(['desempenho', `Desempenho: cada agente é um terminal com o Claude ou Codex rodando, e cada tarefa tem a sua worktree (uma cópia dos arquivos do projeto no disco) e roda os testes do projeto. Com ${n}, espere mais uso de memória, CPU e disco, e o computador mais lento, principalmente se os testes forem pesados.`]);
    if (n >= 6) A.push(['conflito', 'Conflitos: mais tarefas em paralelo no mesmo projeto significa mais chance de duas mexerem nos mesmos arquivos. O app continua avisando conflitos antes de concluir, mas resolvê-los (e revisar tudo) é trabalho seu: o gargalo passa a ser a revisão.']);
    if (n >= 15) A.push(['alto', `${n} agentes é muito para uma máquina só e para uma pessoa revisar. Funciona, mas confira se é isso mesmo.`]);
    A.push(['info', 'Testes de interface (mouse e teclado) continuam rodando um por vez, e os testes sem interface seguem o limite da máquina (🧪 Testes), qualquer que seja este número. Outros projetos não são afetados.']);
    return A;
  }
  function limiteDialog(proj) {
    const l = dados?.limites?.[proj.id] || { ativos: 0, limite: dados?.limitePadrao || 3, personalizado: false };
    const padrao = dados?.limitePadrao || 3;
    const num = h('input', { type: 'number', min: 1, step: 1, value: l.limite, inputmode: 'numeric', style: { width: '90px' } });
    const usarPadrao = h('input', { type: 'checkbox', checked: !l.personalizado });
    const erro = h('div', { class: 'fila-aviso err', style: { display: 'none' } });
    const avisos = h('div', { class: 'fila-lim-avisos' });
    const salvar = h('button', { class: 'primary' }, 'Salvar');
    const ler = () => {
      if (usarPadrao.checked) return { ok: true, n: padrao };
      const t = String(num.value).trim();
      if (!/^\d+$/.test(t) || Number(t) < 1 || !Number.isSafeInteger(Number(t))) return { ok: false, msg: 'Use um número inteiro, de 1 para cima.' };
      return { ok: true, n: Number(t) };
    };
    const desenhar = () => {
      if (usarPadrao.checked) num.value = padrao;
      const r = ler();
      erro.style.display = r.ok ? 'none' : ''; erro.textContent = r.ok ? '' : r.msg;
      salvar.disabled = !r.ok;
      avisos.replaceChildren(...(r.ok ? avisosLimite(r.n, l.ativos, l.limite, tarefas().filter(t => t.projectId === proj.id && t.estado === 'na_fila').length) : []).map(([tipo, txt]) => h('div', { class: 'fila-lim-aviso t-' + tipo }, h('b', null, { info: 'ℹ', custo: '💲', desempenho: '🖥', conflito: '⚠', alto: '⚠' }[tipo] + ' '), txt)));
    };
    // digitar um número já é escolher um limite próprio
    num.addEventListener('input', () => { usarPadrao.checked = false; desenhar(); });
    usarPadrao.addEventListener('change', desenhar);
    salvar.onclick = async () => {
      const r = ler(); if (!r.ok) return;
      try { await api.fila.cmd('definirLimite', proj.id, usarPadrao.checked ? null : r.n); } catch (e) { toast(limpo(e), true, 8000); return; }
      m.close(); await atualizarJa(); toast(`${proj.name}: até ${r.n} agente(s) ao mesmo tempo`);
    };
    const m = openModal({
      title: `Agentes ao mesmo tempo · ${proj.name}`,
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } }, `Quantos agentes podem trabalhar ao mesmo tempo neste projeto. Cada projeto tem o seu limite: um não espera pelo outro. Trabalhando agora: ${l.ativos}.`),
        h('div', { class: 'fila-lim-campo' }, h('label', null, 'Limite'), num,
          h('label', { class: 'check' }, usarPadrao, `usar o padrão (${padrao})`)),
        erro, avisos,
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'), salvar],
    });
    desenhar();
    setTimeout(() => { num.focus(); num.select(); }, 30);
  }

  // ------------------------------------------------------------------ testes do projeto
  async function testesDialog(proj) {
    const lista = ((dados?.testesPorProjeto || {})[proj.id] || []).map(x => ({ ...x }));
    const rows = h('div', { class: 'fila-testes-edit' });
    const cfg = { maxTestesSemInterface: 2, ...(dados?.config || {}) };
    const maxT = h('input', { type: 'number', min: 1, max: 8, value: cfg.maxTestesSemInterface });
    const linha = (x) => {
      const nome = h('input', { type: 'text', value: x.nome || '', placeholder: 'nome' });
      const comando = h('input', { type: 'text', class: 'mono', value: x.comando || '', placeholder: 'comando (roda na pasta da worktree)' });
      const tipo = h('select', null, h('option', { value: 'sem-interface', selected: x.tipo !== 'interface' }, 'sem interface'), h('option', { value: 'interface', selected: x.tipo === 'interface' }, 'usa mouse/teclado'));
      const obrig = h('input', { type: 'checkbox', checked: x.obrigatorio !== false });
      const timeout = h('input', { type: 'number', min: 1, max: 240, value: x.timeoutMin || 15, title: 'Tempo máximo (min)' });
      const bl = h('input', { type: 'text', value: (x.bloqueios || []).join(', '), placeholder: 'bloqueios (ex.: banco:clientes)', title: 'Testes com o mesmo bloqueio não rodam ao mesmo tempo' });
      const el = h('div', { class: 'fila-teste-row' }, nome, comando, tipo, h('label', { class: 'check', title: 'Obrigatório para concluir' }, obrig, 'obrig.'), timeout, bl,
        h('button', { class: 'small ghost', title: 'Remover', onclick: () => { el.remove(); } }, '×'));
      el.ler = () => ({ id: x.id, nome: nome.value, comando: comando.value, tipo: tipo.value, obrigatorio: obrig.checked, timeoutMin: Number(timeout.value), bloqueios: bl.value });
      return el;
    };
    for (const x of lista) rows.append(linha(x));
    const sugerir = async () => {
      const scripts = projType(proj) === 'node' ? await api.nodeScripts(proj.path) : null;
      if (scripts?.test) rows.append(linha({ nome: 'npm test', comando: 'npm test', tipo: 'sem-interface' }));
      else if (projType(proj) === 'django') rows.append(linha({ nome: 'django test', comando: 'python manage.py test', tipo: 'sem-interface' }));
      else rows.append(linha({}));
    };
    if (!lista.length) await sugerir();
    const m = openModal({
      title: `Testes de ${proj.name}`,
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } }, 'Cada tarefa só pode ser concluída quando os testes obrigatórios passam no estado exato dos arquivos da worktree. ',
          'Os comandos rodam na pasta da worktree, com TEMP, PD_DATA_DIR e PORT próprios (variáveis FILA_WORKTREE e FILA_REPO_PRINCIPAL também ficam disponíveis). ',
          'Testes “usa mouse/teclado” vão para a fila de interface: um por vez e só depois que você libera.'),
        rows,
        h('button', { class: 'small', style: { marginTop: '6px' }, onclick: () => rows.append(linha({})) }, '＋ Teste'),
        h('div', { class: 'fila-sec' }, 'Limite da máquina (vale para todos os projetos)'),
        h('div', { class: 'row3 even' },
          h('div', null, h('label', null, 'Testes sem interface ao mesmo tempo'), maxT),
          h('div', { class: 'hint', style: { gridColumn: 'span 2' } }, 'Os testes dividem a mesma CPU e memória, por isso este limite é um só. O de agentes é de cada projeto: botão 👥 na barra da fila.')),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'primary', onclick: async () => {
          const novos = [...rows.children].map(el => el.ler()).filter(x => x.nome.trim() || x.comando.trim());
          try {
            await api.fila.cmd('definirTestes', proj.id, novos);
            await api.fila.cmd('configurar', { maxTestesSemInterface: maxT.value });
          } catch (e) { toast(limpo(e), true, 8000); return; }
          m.close(); atualizar(); toast('Testes salvos');
        } }, 'Salvar')],
    });
  }

  // ------------------------------------------------------------------ revisão
  async function revisar(t0) {
    let r;
    try { r = await api.fila.cmd('revisao', t0.id); } catch (e) { toast(limpo(e), true); return; }
    const t = r.tarefa;
    const proj = state.projects.find(p => p.id === t.projectId);
    const diffBox = h('div', { class: 'fila-diff' }, h('div', { class: 'hint' }, 'Clique num arquivo para ver o que mudou.'));
    const verDiff = async (f, li) => {
      for (const x of li.parentNode.children) x.classList.remove('sel');
      li.classList.add('sel');
      setKids(diffBox, h('div', { class: 'hint' }, 'Carregando…'));
      const txt = await api.fila.cmd('diff', t.id, f.path).catch(e => limpo(e));
      setKids(diffBox, colorDiff(txt));
    };
    const ST = { M: 'modificado', A: 'adicionado', D: 'apagado', N: 'novo', R: 'renomeado', T: 'tipo alterado' };
    const arquivos = r.arquivos.length ? h('ul', { class: 'git-files fila-files' }, r.arquivos.map(f => {
      const li = h('li', { onclick: () => verDiff(f, li), title: ST[f.status] || f.status }, h('span', { class: 'fila-st st-' + f.status }, f.status), ' ', f.path);
      return li;
    })) : h('div', { class: 'hint' }, r.worktreeExiste ? 'Nenhum arquivo alterado em relação à base.' : 'A worktree não existe mais.');

    const SIT = { passou: '✓ passou', falhou: '✕ falhou', pendente: '… rodando / na fila', desatualizado: '⟳ passou numa versão anterior', nao_rodou: '— não rodou' };
    const testes = r.testes.length ? h('ul', { class: 'fila-res' }, r.testes.map(x => h('li', { class: 'sit-' + x.situacao },
      h('span', null, (x.teste.tipo === 'interface' ? '🖱 ' : '') + x.teste.nome), h('span', { class: 'muted' }, ' · ' + SIT[x.situacao]),
      x.execucao ? h('button', { class: 'small ghost', onclick: () => verLog(x.execucao) }, '📄 log') : null))) : null;
    const opcionais = execucoes().filter(e => e.tarefaId === t.id && !e.obrigatorio && e.rodada === t.rodadaTestes);

    const semTestes = h('input', { type: 'checkbox', checked: !!t.semTestesObrigatorios, disabled: !!t.semTestesObrigatorios });
    const aprovo = h('input', { type: 'checkbox' });
    const motivosEl = h('ul', { class: 'fila-motivos' });
    const concluirBtn = h('button', { class: 'primary' }, '✓ Concluir');
    const motivos = () => r.avaliacao.motivos.filter(x => !(semTestes.checked && /não tem testes obrigatórios/.test(x)));
    const atualizarMotivos = () => {
      const ms = motivos();
      setKids(motivosEl, ms.map(x => h('li', null, x)));
      motivosEl.classList.toggle('hidden', !ms.length);
      concluirBtn.disabled = !!ms.length || !aprovo.checked || FINAIS.includes(t.estado);
    };
    semTestes.onchange = atualizarMotivos; aprovo.onchange = atualizarMotivos;
    concluirBtn.onclick = async () => {
      try { await api.fila.cmd('concluir', t.id, { semTestes: semTestes.checked }); }
      catch (e) { toast(limpo(e), true, 9000); return; }
      // o prompt que originou a tarefa vira "Usado", como no ▶ Usar
      const p = t.promptId && state.prompts.find(x => x.id === t.promptId);
      if (p) {
        p.runs = p.runs || [];
        p.runs.push({ at: now(), agent: t.agente, model: t.modelo, effort: t.esforco, dest: 'fila', tarefa: t.numero });
        if (state.settings.markUsed) p.status = 'usado';
        save(); renderAll();
      }
      m.close(); atualizar();
      toast(`Tarefa #${t.numero} concluída. Integre a branch ${t.worktree.branch} pelo Git quando quiser.`, false, 8000);
    };

    const conflitos = (t.conflitos || []);
    const confEl = h('div', null,
      conflitos.length ? h('ul', { class: 'fila-res' }, conflitos.map(c => h('li', { class: c.simulacao === 'sem_conflito' ? 'sit-passou' : 'sit-falhou' },
        c.arquivo, h('span', { class: 'muted' }, ` · ${c.com} · ${c.simulacao === 'sem_conflito' ? 'mescla sem conflito' : c.simulacao === 'conflita' ? 'CONFLITA' : 'não deu para simular'}${c.aceito ? ' · você decidiu seguir' : ''}`))))
        : h('div', { class: 'hint' }, t.conflitosEm ? `Nenhum arquivo em comum com outras tarefas, alterações locais ou commits novos (verificado ${fmtDate(t.conflitosEm)}).` : 'Ainda não verificado.'),
      h('button', { class: 'small', style: { marginTop: '6px' }, onclick: async () => { await cmd('verificarConflitos', t.id).catch(() => {}); m.close(); revisar(t); } }, '↻ Verificar conflitos'));

    const m = openModal({
      title: `Revisão · #${t.numero} ${t.titulo}`,
      body: [
        h('div', { class: 'fila-rev-info' },
          h('span', { class: `fila-pill c-${COR[t.estado]}` }, RT(t.estado)),
          t.worktree ? [' ⎇ ', h('b', null, t.worktree.branch), ` · base ${t.worktree.baseRef ? t.worktree.baseRef + ' ' : ''}${t.worktree.baseSha.slice(0, 7)} · `,
            h('a', { href: '#', onclick: (e) => { e.preventDefault(); api.openFolder(t.worktree.pasta); } }, t.worktree.pasta)] : ' (sem worktree)',
          proj ? ` · ${proj.name}` : ''),
        pendentes(t).map(d => h('div', { class: 'fila-decisao' }, h('div', null, '⚖ ', d.texto),
          h('div', { class: 'fila-opcoes' }, d.opcoes.map(o => h('button', { class: 'small', onclick: async () => { await cmd('resolverDecisao', t.id, d.id, o.id).catch(() => {}); m.close(); revisar(t); } }, o.rotulo))))),
        h('div', { class: 'fila-rev' },
          h('div', { class: 'fila-rev-files' }, h('div', { class: 'fila-sec' }, `Arquivos alterados (${r.arquivos.length})`), arquivos),
          diffBox),
        h('div', { class: 'fila-sec' }, 'Testes obrigatórios'),
        testes || h('div', { class: 'hint' }, 'O projeto não tem testes obrigatórios definidos (⇶ Fila → 🧪 Testes).'),
        opcionais.length ? h('div', { class: 'hint' }, 'Opcionais: ', opcionais.map(e => `${e.nome}: ${RE(e.estado)}`).join(' · ')) : null,
        r.semTestesDefinidos && !FINAIS.includes(t.estado) ? h('label', { class: 'check' }, semTestes, 'Esta tarefa não precisa de testes obrigatórios (fica registrado no histórico)') : null,
        h('div', { class: 'fila-sec' }, 'Integração com a branch de destino'),
        h('div', { class: 'fila-rev-int' }, integracaoChip(t),
          h('button', { class: 'small', onclick: async () => { await verificarAgora(t); m.close(); revisar(t); } }, '↻ Verificar agora'),
          h('button', { class: 'small', onclick: (e) => escolherDestino(e.currentTarget, t) }, '⇄ Trocar destino'),
          h('button', { class: 'small', onclick: () => detalhesIntegracao(porId(t.id) || t) }, '📋 Detalhes')),
        h('div', { class: 'hint' }, (t.integracao ? textoIntegracao(t).split('\n').slice(0, 3).join(' · ') : 'Ainda não verificado.') + ' Concluir não muda isto: só um merge de verdade.'),
        h('div', { class: 'fila-sec' }, 'Conflitos de arquivos'), confEl,
        !FINAIS.includes(t.estado) ? [h('div', { class: 'fila-sec' }, 'Para concluir'), motivosEl,
          h('label', { class: 'check' }, aprovo, 'Revisei as mudanças e aprovo esta tarefa')] : null,
        h('div', { class: 'fila-nota' }, `Concluir só registra a sua aprovação. Não faz commit, merge nem push: as mudanças ficam na branch ${t.worktree?.branch || ''} até você integrar.`),
      ],
      foot: [
        t.worktree && !t.worktree.removidaEm ? h('button', { onclick: () => api.openFolder(t.worktree.pasta) }, '📂 Pasta') : null,
        ['agente_terminou', 'testes_falharam', 'aguardando_revisao'].includes(t.estado) ? h('button', { onclick: async () => { await cmd('rodarTestes', t.id).catch(() => {}); m.close(); } }, '🧪 Rodar testes') : null,
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => m.close() }, 'Fechar'),
        !FINAIS.includes(t.estado) ? concluirBtn : null,
      ],
    });
    $('#modal-root').lastElementChild?.querySelector('.modal')?.classList.add('wide');
    atualizarMotivos();
  }

  return { init, render, novaTarefa, enviarPromptsAtivos, atualizar, abrir: () => alternar(true), sessaoWorktree, worktreesAtivas,
    verificarIntegracoes: () => { ultimaPorFoco = 0; verificarIntegracoes(); } };
})();
