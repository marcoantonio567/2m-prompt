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
    try { dados = await api.fila.iniciar(); erroInicio = null; }
    catch (e) { erroInicio = limpo(e); }
    render();
  }

  let atualizando = null;
  function atualizar() {
    clearTimeout(atualizando);
    atualizando = setTimeout(async () => {
      try { dados = await api.fila.cmd('estado'); erroInicio = null; } catch (e) { erroInicio = limpo(e); }
      render();
    }, 80);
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
  function render() {
    const proj = currentProject();
    const btn = $('#btn-fila');
    if (btn) {
      const minhas = tarefas().filter(t => t.projectId === proj?.id && !FINAIS.includes(t.estado));
      const voce = minhas.filter(precisaDeVoce).length;
      btn.textContent = minhas.length ? `⇶ Fila · ${minhas.length}` : '⇶ Fila';
      btn.classList.toggle('attn', voce > 0);
      btn.title = voce ? `Fila de tarefas: ${voce} precisa(m) de você` : 'Fila de tarefas paralelas: cada tarefa numa worktree própria, com testes e revisão';
    }
    const panel = $('#prompts-panel');
    const view = $('#fila-view');
    panel.classList.toggle('fila-aberta', aberta && !!proj);
    view.classList.toggle('hidden', !(aberta && proj));
    if (!aberta || !proj) return;

    const escopo = tarefas().filter(t => todos || t.projectId === proj.id);
    const ativas = escopo.filter(t => !FINAIS.includes(t.estado)).sort((a, b) => b.numero - a.numero);
    const encerradas = escopo.filter(t => FINAIS.includes(t.estado)).sort((a, b) => b.numero - a.numero);
    const execUi = execucoes().filter(e => e.tipo === 'interface' && (todos || e.projectId === proj.id));
    const uiEsperando = execUi.filter(e => ['aguardando_liberacao', 'na_fila', 'executando'].includes(e.estado));

    const cab = h('div', { class: 'fila-head' },
      h('div', { class: 'fila-title' },
        h('h1', null, '⇶ Fila de tarefas'),
        h('div', { class: 'fila-sub' }, todos ? 'todos os projetos' : proj.name, dados?.pausada ? h('span', { class: 'fila-pausada' }, ' · ⏸ pausada') : null)),
      h('div', { class: 'proj-actions' },
        h('button', { class: 'small', title: 'Voltar para os prompts', onclick: () => alternar(false) }, '← Prompts'),
        h('button', { class: 'primary small', onclick: () => novaTarefa({}) }, '＋ Tarefa'))
    );
    const barra = h('div', { class: 'fila-bar' },
      h('div', { class: 'tabs' },
        tabBtn('tarefas', 'Tarefas', ativas.length),
        tabBtn('interface', 'Testes de interface', uiEsperando.length),
        tabBtn('encerradas', 'Encerradas', encerradas.length)),
      h('span', { class: 'spacer' }),
      h('label', { class: 'check fila-todos', title: 'Mostrar as tarefas de todos os projetos' },
        h('input', { type: 'checkbox', checked: todos, onchange: (e) => { todos = e.target.checked; render(); } }), 'todos'),
      h('button', { class: 'small', title: 'Testes que cada tarefa precisa passar antes de concluir', onclick: () => testesDialog(proj) }, '🧪 Testes'),
      h('button', { class: 'small', title: dados?.pausada ? 'Voltar a começar tarefas da fila' : 'Não começar tarefas novas (as que estão rodando continuam)',
        onclick: () => cmd('pausar', !dados?.pausada) }, dados?.pausada ? '▶ Retomar' : '⏸ Pausar'),
    );

    let corpo;
    if (erroInicio) corpo = h('div', { class: 'fila-aviso err' }, 'A fila não abriu: ', erroInicio);
    else if (!dados) corpo = h('div', { class: 'empty-list' }, 'Carregando a fila…');
    else if (aba === 'interface') corpo = listaInterface(execUi);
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
    const rodada = execsDaRodada(t);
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
        t.efeitosExternos ? ' · ⚠ efeitos externos' : ''),
      t.motivo ? h('div', { class: 'fila-motivo' }, t.motivo) : null,
      t.aguardaConfirmacao && e === 'na_fila' ? h('div', { class: 'fila-decisao' },
        h('div', null, '⚠ Esta tarefa tem efeitos externos e só começa com a sua confirmação, a cada execução.'),
        h('div', { class: 'fila-opcoes' }, btn('Confirmar e iniciar agora', () => confirmarExterna(t), { primary: true }))) : null,
      pendentes(t).map(d => h('div', { class: 'fila-decisao' },
        h('div', null, '⚖ ', d.texto),
        h('div', { class: 'fila-opcoes' }, d.opcoes.map(o => btn(o.rotulo, () => cmd('resolverDecisao', t.id, d.id, o.id)))))),
      serios.length ? h('div', { class: 'fila-conflito' }, `⚠ ${serios.length} conflito(s) de arquivo: `, serios.slice(0, 4).map(c => `${c.arquivo} (${c.com})`).join('; '),
        serios.every(c => c.aceito) ? ' — você decidiu seguir' : '') : null,
      !serios.length && sobreposicoes.length ? h('div', { class: 'fila-motivo' }, `ℹ ${sobreposicoes.length} arquivo(s) também mudaram em outro lugar, sem conflito na simulação.`) : null,
      rodada.length ? h('div', { class: 'fila-testes' }, rodada.map(x => h('span', {
        class: 'fila-teste t-' + x.estado, title: `${x.nome}: ${RE(x.estado)}${x.motivo ? ' — ' + x.motivo : ''}${x.obrigatorio ? '' : ' (opcional)'}`,
        onclick: () => verLog(x),
      }, (x.tipo === 'interface' ? '🖱 ' : '') + x.nome))) : null,
      h('div', { class: 'card-foot' }, h('span', { class: 'card-meta' }, fmtDate(t.criadaEm)), h('div', { class: 'card-actions' }, acoes)),
    );
  }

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
        h('table', { class: 'fila-hist' }, linhas, extra),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Fechar')],
    });
  }

  // ------------------------------------------------------------------ nova / editar tarefa
  async function novaTarefa({ prompt = null, tarefa = null }) {
    const proj = tarefa ? state.projects.find(p => p.id === tarefa.projectId) : prompt ? state.projects.find(p => p.id === prompt.projectId) : currentProject();
    if (!proj) { toast('Escolha um projeto', true); return; }
    if (!dados && !erroInicio) { try { dados = await api.fila.iniciar(); } catch (e) { erroInicio = limpo(e); } }
    if (erroInicio) { toast('A fila não abriu: ' + erroInicio, true); return; }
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

    const salvar = async (enfileirar) => {
      if (!texto.value.trim()) { toast('O texto da tarefa está vazio', true); texto.focus(); return; }
      if (pick.error()) { toast(pick.error(), true); return; }
      if (enfileirar && !podeCriar) { toast('Corrija o que impede criar a worktree antes de enfileirar (veja acima).', true); return; }
      const campos = { titulo: titulo.value, prompt: texto.value, agente: agente.value, modelo: pick.value.model, esforco: pick.value.effort, base: base.value.trim() || 'HEAD', efeitosExternos: externos.checked };
      const deps = depChecks.filter(x => x.el.checked).map(x => x.o.id);
      try {
        if (tarefa) {
          await api.fila.cmd('editar', tarefa.id, campos);
          await api.fila.cmd('dependencias', tarefa.id, deps);
          if (enfileirar && tarefa.estado === 'rascunho') await api.fila.cmd('enfileirar', tarefa.id);
        } else {
          await api.fila.cmd('criar', { ...campos, projectId: proj.id, promptId: prompt?.id || null, dependeDe: deps, enfileirar });
        }
      } catch (e) { toast(limpo(e), true, 9000); return; }
      m.close();
      aberta = true; aba = 'tarefas';
      if (state.currentProjectId !== proj.id) selectProject(proj.id);
      atualizar();
      toast(enfileirar ? 'Tarefa na fila' : 'Tarefa salva como rascunho');
    };

    const m = openModal({
      title: tarefa ? `Editar tarefa #${tarefa.numero}` : 'Nova tarefa na fila',
      body: [
        h('div', { class: 'hint', style: { marginTop: 0 } }, `Projeto: ${proj.name}. A tarefa roda numa worktree Git própria (pasta e branch 2m/… separadas); a pasta do projeto não é tocada.`),
        h('label', null, 'Título'), titulo,
        h('label', null, 'Tarefa (o texto que o agente recebe)'), texto,
        h('div', { class: 'row3 even', style: { marginTop: '4px' } },
          h('div', null, h('label', null, 'Rodar com'), agente),
          h('div', null, h('label', null, 'Modelo'), pick.modelEl),
          h('div', null, h('label', null, 'Esforço'), pick.effortEl)),
        h('label', null, 'Base da worktree'), base,
        verif,
        outras.length ? [h('label', null, 'Depende de (só começa quando estas estiverem concluídas)'),
          h('div', { class: 'fila-deps' }, depChecks.map(x => h('label', { class: 'check' }, x.el, `#${x.o.numero} ${x.o.titulo}`, h('span', { class: 'muted' }, ` · ${RT(x.o.estado)}`))))] : null,
        h('label', { class: 'check', style: { marginTop: '10px' } }, externos, 'Tem efeitos externos (deploy, SSH, e-mail, APIs…): pedir confirmação a cada execução'),
      ],
      foot: [
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => m.close() }, 'Cancelar'),
        !tarefa || tarefa.estado === 'rascunho' ? h('button', { onclick: () => salvar(false) }, 'Salvar como rascunho') : null,
        h('button', { class: 'primary', onclick: () => salvar(!tarefa || tarefa.estado === 'rascunho' ? true : false) }, !tarefa || tarefa.estado === 'rascunho' ? 'Enfileirar' : 'Salvar'),
      ],
    });
    setTimeout(() => (d.prompt ? titulo : texto).focus(), 30);
  }

  // ------------------------------------------------------------------ testes do projeto
  async function testesDialog(proj) {
    const lista = ((dados?.testesPorProjeto || {})[proj.id] || []).map(x => ({ ...x }));
    const rows = h('div', { class: 'fila-testes-edit' });
    const cfg = { maxAgentes: 2, maxTestesSemInterface: 2, ...(dados?.config || {}) };
    const maxA = h('input', { type: 'number', min: 1, max: 6, value: cfg.maxAgentes });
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
        h('div', { class: 'fila-sec' }, 'Limites (todos os projetos)'),
        h('div', { class: 'row3 even' },
          h('div', null, h('label', null, 'Agentes ao mesmo tempo'), maxA),
          h('div', null, h('label', null, 'Testes sem interface ao mesmo tempo'), maxT),
          h('div', null)),
      ],
      foot: [h('span', { class: 'spacer' }), h('button', { onclick: () => m.close() }, 'Cancelar'),
        h('button', { class: 'primary', onclick: async () => {
          const novos = [...rows.children].map(el => el.ler()).filter(x => x.nome.trim() || x.comando.trim());
          try {
            await api.fila.cmd('definirTestes', proj.id, novos);
            await api.fila.cmd('configurar', { maxAgentes: maxA.value, maxTestesSemInterface: maxT.value });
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

  return { init, render, novaTarefa, atualizar, abrir: () => alternar(true) };
})();
