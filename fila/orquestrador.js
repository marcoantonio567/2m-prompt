// Orquestrador da fila: aplica o que fila/estados.js decide.
// Roda no processo principal. Agentes e testes rodam como sessões do pty-host (o mesmo processo
// dos terminais), então continuam vivos quando o app reinicia; ao abrir de novo, reconciliar()
// reata o que ainda roda e marca como "Interrompida" o que perdeu o processo — sem repetir nada.
//
// O que ele nunca faz: commit, merge, push, reset, checkout, instalar dependências, apagar
// worktree com alterações ou apagar branch. Concluir só registra a aprovação: integrar é com você.
'use strict';
const fs = require('fs');
const path = require('path');
const F = require('./estados');
const { criarStore } = require('./store');
const { criarBloqueios, pidVivo } = require('./bloqueios');
const { criarWorktrees, criarGit } = require('./worktree');
const I = require('./integracao');

const APP_ID = '2m-prompt';
const ID_SEGURO = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PENDENTE = 256 * 1024;

function criarOrquestrador(opts) {
  const {
    dirFila, pastaWorktrees,
    lerApp,              // () => { projects, settings } (somente leitura)
    pty,                 // { criar(o) -> {id,pid}, escrever(id,d), matar(id), listar() }
    comandoAgente,       // (tarefa, projeto, { pasta, branch, baseTxt, continuar }) -> { file, args, env, colarDepois }
    ambienteTeste,       // async ({ pasta, top, execucao, dirExec }) -> env
    matarArvore,         // async (pid)
    aoMudar = () => {},  // algo mudou: a interface redesenha
    aoSessao = () => {}, // sessão de agente criada: a interface abre a aba
    gitBin,
    log = () => {},
    vigiarGit = true,              // reverificar a integração quando refs/branches mudam (merge feito fora do app)
    intervaloIntegracao = 60000,   // e de tempos em tempos (alterações nos arquivos da worktree não passam pelo .git)
  } = opts;

  const store = criarStore(dirFila);
  const W = criarWorktrees({ git: criarGit({ bin: gitBin || 'git' }) });
  const bloq = criarBloqueios(path.join(dirFila, 'bloqueios'), {
    estaVivo: (info) => {
      if (info?.dono?.app === APP_ID) {
        const e = F.acharExecucao(store.estado, info.dono.execId);
        return !!e && e.estado === 'executando';
      }
      return pidVivo(info?.dono?.pid ?? info?.pid);
    },
  });

  let avisos = [];
  let iniciado = false;
  const porPty = new Map();   // ptyId -> { tipo: 'agente'|'teste', tarefaId, execId }
  const timers = new Map();   // execId -> timeout
  let criando = 0;            // sessões sendo criadas: guarda dados que chegam antes do registro
  const pendentes = new Map(); // ptyId -> { dados: [], tamanho, saida }

  const aplicar = (fn) => { const r = store.aplicar(fn); mudou(); return r; };
  let mudouT = null;
  function mudou() { clearTimeout(mudouT); mudouT = setTimeout(() => { try { aoMudar(); } catch {} }, 120); }
  const tarefa = (id) => F.acharTarefa(store.estado, id);
  const exigir = (id) => { const t = tarefa(id); if (!t) throw new F.ErroFila('Tarefa não encontrada.'); return t; };
  const projeto = (pid) => (lerApp().projects || []).find(p => p.id === pid) || null;
  const aviso = (txt) => { avisos = [...avisos.slice(-19), { em: new Date().toISOString(), texto: txt }]; mudou(); };

  // eventos sem mudança de estado (avisos, erros de Git) também vão para o diário
  const anotar = (ev) => { try { store.registrar({ em: new Date().toISOString(), ...ev }); } catch {} };

  // ------------------------------------------------------------------ ciclo
  let rodando = false, denovo = false;
  function ciclo() {
    if (!iniciado || store.somenteLeitura) return;
    if (rodando) { denovo = true; return; }
    rodando = true;
    try {
      const feitos = new Set();
      const ocupados = new Set();
      for (let volta = 0; volta < 30; volta++) {
        const acoes = F.planejar(store.estado, { bloqueiosOcupados: [...ocupados] })
          .filter(a => !feitos.has(chave(a)))
          // o fluxo não segue enquanto os conflitos do cartão estão sendo conferidos
          .filter(a => !(a.etapaId && a.tipo !== 'parar_fluxo' && verificando.has(a.tarefaId)));
        if (!acoes.length) break;
        for (const a of acoes) {
          feitos.add(chave(a));
          try { executar(a, ocupados); } catch (e) { aviso(`Fila: ${e.message}`); }
        }
      }
    } finally {
      rodando = false;
      if (denovo) { denovo = false; setImmediate(ciclo); }
    }
  }
  const chave = (a) => `${a.tipo}:${a.tarefaId || a.execucaoId}`;

  function executar(a, ocupados) {
    switch (a.tipo) {
      case 'bloquear': aplicar(e => F.transicionar(e, a.tarefaId, 'bloqueada', { motivo: a.motivo })); break;
      case 'desbloquear': aplicar(e => F.transicionar(e, a.tarefaId, 'na_fila', { motivo: a.motivo })); break;
      case 'pedir_decisao':
        aplicar(e => F.transicionar(e, a.tarefaId, 'conflito', { motivo: a.motivo }));
        aplicar(e => F.pedirDecisao(e, a.tarefaId, {
          tipo: 'dependencia', texto: a.motivo[0].toUpperCase() + a.motivo.slice(1) + '. O que fazer com esta tarefa?',
          opcoes: [{ id: 'remover', rotulo: 'Tirar essa dependência e seguir' }, { id: 'cancelar', rotulo: 'Cancelar esta tarefa' }],
        }));
        break;
      case 'pedir_confirmacao':
        if (!tarefa(a.tarefaId).aguardaConfirmacao) aplicar(e => F.atualizarTarefa(e, a.tarefaId, { aguardaConfirmacao: true }));
        break;
      case 'iniciar_tarefa': iniciarTarefa(a.tarefaId, {}); break;
      case 'iniciar_execucao':
        if (!iniciarExecucao(a.execucaoId, a.bloqueios)) for (const b of a.bloqueios) if (bloq.consultar(b)) ocupados.add(b);
        break;
      case 'parar_execucao': encerrarExecucao(a.execucaoId, 'cancelada', a.motivo); break;
      case 'fim_testes': fimTestes(a.tarefaId, a.passou); break;
      // fluxo automático entre agentes (decidido por F.decidirFluxo)
      case 'parar_fluxo': aplicar(e => F.pararFluxo(e, a.tarefaId, a)); break;
      case 'fim_fluxo': aplicar(e => F.fimFluxo(e, a.tarefaId, a.etapaId)); break;
      case 'testar_fluxo': testarFluxo(a.tarefaId, a.etapaId); break;
      case 'avancar_fluxo': aplicar(e => F.avancarFluxo(e, a.tarefaId, a.etapaId)); break;
    }
  }

  // ------------------------------------------------------------------ fluxo automático
  const testesFluxo = new Set(); // cartões com testes do fluxo sendo preparados (não pedir duas vezes)
  function testarFluxo(id, etapaId) {
    if (testesFluxo.has(id)) return;
    testesFluxo.add(id);
    rodarTestes(id, {})
      .catch(err => { if (tarefa(id)) aplicar(e => F.pararFluxo(e, id, { etapaId, causa: 'falha', motivo: 'os testes da etapa não começaram: ' + err.message })); })
      .finally(() => { testesFluxo.delete(id); ciclo(); });
  }

  // a etapa faz parte de um fluxo? (o agente passa para alguém ou foi chamado pelo fluxo)
  const emFluxo = (t, e) => !!e && (e.automatico || !!F.conexaoDe(store.estado, t.projectId, e.agenteId));

  // o agente escreve o resultado da etapa na tela: CODIGO:OK / CODIGO:FALHOU … / CODIGO:DUVIDA …
  const telas = new Map(); // ptyId -> fim recente da saída do agente
  function lerResultado(ptyId, m, d) {
    const t = tarefa(m.tarefaId);
    const e = t && F.etapaAtual(t);
    if (!e || e.id !== m.etapaId || e.desfecho) { telas.delete(ptyId); return; }
    const txt = ((telas.get(ptyId) || '') + d).slice(-6000);
    telas.set(ptyId, txt);
    let novas = 0;
    for (const mk of F.acharMarcas(txt, e.codigo)) {
      const atual = F.etapaAtual(tarefa(m.tarefaId));
      if (atual?.id !== e.id || (atual.marcas || []).includes(`${mk.resultado}|${mk.resumo}`)) continue;
      aplicar(s => F.registrarResultado(s, m.tarefaId, e.id, mk));
      novas++;
    }
    if (novas) ciclo();
  }

  // ------------------------------------------------------------------ tarefas: preparar e abrir o agente
  function pastaDaTarefa(t, proj) {
    const pdir = `${F.slug(proj.name, 16)}-${String(proj.id).slice(-4)}`;
    return path.join(pastaWorktrees, pdir, String(t.numero) + (t.tentativa > 1 ? `-${t.tentativa}` : ''));
  }
  const nomeBranchTentativa = (t) => F.nomeBranch(t) + (t.tentativa > 1 ? `-${t.tentativa}` : '');
  const aindaEm = (id, estado) => tarefa(id)?.estado === estado;

  // começa (ou recomeça) a tarefa: worktree, dependências do projeto, sessão do agente
  function iniciarTarefa(id, { confirmado = false } = {}) {
    const t = exigir(id);
    aplicar(e => F.transicionar(e, id, 'preparando', { confirmado, motivo: '', patch: { aguardaConfirmacao: false } }));
    preparar(id).catch(err => {
      if (!aindaEm(id, 'preparando')) return;
      aplicar(e => F.transicionar(e, id, 'erro', { motivo: err.message }));
      anotar({ tipo: 'erro', id, numero: t.numero, texto: err.message });
    });
  }

  async function preparar(id) {
    let t = exigir(id);
    const proj = projeto(t.projectId);
    if (!proj) throw new Error('O projeto desta tarefa não existe mais no app.');
    const top = await W.topo(proj.path);
    if (!top) throw new Error(`A pasta do projeto não é um repositório Git: ${proj.path}`);

    // dependências: as mudanças delas já estão na base?
    if (t.dependeDe.length && F.escolhaFeita(t, 'integracao') !== 'comecar_sem' && !t.worktree) {
      const faltam = [];
      for (const d of t.dependeDe) {
        const dt = tarefa(d);
        if (!dt?.worktree || !(await W.existe(dt.worktree.pasta))) continue;
        const r = await W.mudancasPresentes({ pasta: dt.worktree.pasta, baseSha: dt.worktree.baseSha, top, ref: t.base || 'HEAD' });
        if (!r.integrada) faltam.push(`#${dt.numero} (${r.faltando.slice(0, 5).join(', ')}${r.faltando.length > 5 ? '…' : ''})`);
      }
      if (!aindaEm(id, 'preparando')) return;
      if (faltam.length) {
        aplicar(e => F.transicionar(e, id, 'conflito', { motivo: 'mudanças das dependências ainda não integradas' }));
        aplicar(e => F.pedirDecisao(e, id, {
          tipo: 'integracao',
          texto: `As mudanças de ${faltam.join('; ')} ainda não estão em “${t.base}”. A worktree nasce de lá, então não teria essas mudanças. Integre pelo Git (o app não faz merge) ou escolha seguir sem elas.`,
          opcoes: [{ id: 'verificar', rotulo: 'Já integrei: verificar de novo' }, { id: 'comecar_sem', rotulo: 'Começar sem essas mudanças' }, { id: 'cancelar', rotulo: 'Cancelar esta tarefa' }],
        }));
        return;
      }
    }

    // worktree: reaproveita a da tarefa (repetição) ou cria uma nova
    let wt = t.worktree;
    if (wt && !(await W.existe(wt.pasta))) throw new Error(`A pasta da worktree desta tarefa sumiu: ${wt.pasta}. Use “Repetir em worktree nova”.`);
    if (!wt) {
      const pasta = pastaDaTarefa(t, proj);
      const branch = nomeBranchTentativa(t);
      wt = await W.criar({ repo: top, base: t.base || 'HEAD', branch, pasta });
      if (!tarefa(id)) return;
      aplicar(e => F.atualizarTarefa(e, id, { worktree: { pasta: wt.pasta, branch: wt.branch, baseSha: wt.baseSha, baseRef: wt.baseRef, top: wt.top, criadaEm: wt.criadaEm }, avisos: [...(t.avisos || []), ...wt.avisos] }));
      anotar({ tipo: 'worktree', id, numero: t.numero, pasta: wt.pasta, branch: wt.branch, baseSha: wt.baseSha });
    }
    if (!aindaEm(id, 'preparando')) return; // parada/cancelada enquanto o Git trabalhava: a worktree fica

    t = tarefa(id);
    if (!t.depsDecididas) {
      const dep = await W.ligarDependencias({ top: wt.top || top, pasta: wt.pasta });
      if (dep.pendencias.length) {
        if (!aindaEm(id, 'preparando')) return;
        aplicar(e => F.transicionar(e, id, 'conflito', { motivo: 'dependências do projeto' }));
        aplicar(e => F.pedirDecisao(e, id, {
          tipo: 'dependencias_projeto',
          texto: dep.pendencias.join(' ') + ' O app não instala nada sozinho. Você pode instalar na pasta da worktree e seguir, ou seguir assim mesmo.',
          opcoes: [{ id: 'seguir', rotulo: 'Seguir (já instalei ou não precisa)' }, { id: 'cancelar', rotulo: 'Cancelar esta tarefa' }],
        }));
        return;
      }
      if (dep.ligados.length) aplicar(e => F.atualizarTarefa(e, id, { depsDecididas: true, ligados: dep.ligados }));
    }
    if (!aindaEm(id, 'preparando')) return;
    await abrirAgente(id, { continuar: false });
  }

  async function abrirAgente(id, { continuar }) {
    let t = exigir(id);
    const proj = projeto(t.projectId);
    if (!proj) throw new Error('O projeto desta tarefa não existe mais no app.');
    const wt = t.worktree;
    // agente do quadro: as instruções dele e quem já trabalhou antes nesta pasta
    const papel = t.agenteColuna ? F.acharAgente(store.estado, t.projectId, t.agenteColuna) : null;
    // etapa atual: a sessão nova é dela. Começar a conversa do zero ganha um código novo (o de antes
    // pode estar na tela antiga); continuar a conversa mantém o código que o agente já conhece.
    let etapa = papel ? F.etapaAtual(t) : null;
    if (etapa && etapa.agenteId !== papel.id) etapa = null;
    if (etapa && !etapa.desfecho) {
      const renovar = !continuar && (etapa.sessoes || []).length > 0;
      aplicar(e => F.atualizarTarefa(e, id, {
        fluxoParada: null,
        trabalhos: (tarefa(id).trabalhos || []).map(x => (x.id === etapa.id ? { ...x, resultado: null, resumo: '', resultadoEm: null, resultadoPor: null,
          ...(renovar ? { codigo: F.novoCodigo(), marcas: [] } : {}) } : x)),
      }));
      t = tarefa(id);
      etapa = F.etapaAtual(t);
    }
    const anteriores = [];
    for (const x of (t.trabalhos || []).slice(0, -1)) if (anteriores[anteriores.length - 1] !== x.nome) anteriores.push(x.nome);
    const con = etapa ? F.conexaoDe(store.estado, t.projectId, etapa.agenteId) : null;
    const infoEtapa = etapa ? { codigo: etapa.codigo, automatico: !!etapa.automatico,
      proximo: con ? F.acharAgente(store.estado, t.projectId, con.para)?.nome || null : null, testes: !!con?.testes } : null;
    const cmd = comandoAgente(t, proj, { pasta: wt.pasta, branch: wt.branch, baseTxt: wt.baseRef || wt.baseSha.slice(0, 7), continuar, papel, anteriores, etapa: infoEtapa });
    const curto = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
    const titulo = papel ? `⇶ #${t.numero}${etapa?.automatico ? ' ⛓' : ''} ${papel.icone} ${curto(papel.nome, 18)}` : `⇶ #${t.numero} ${curto(t.titulo, 24)}`;
    const meta = { projectId: t.projectId, kind: t.agente, title: titulo, model: t.modelo, effort: t.esforco, taskId: t.id,
      agenteNome: papel?.nome || '', etapaId: etapa?.id || null, worktree: { pasta: wt.pasta, branch: wt.branch } };
    criando++;
    let r;
    try { r = await pty.criar({ file: cmd.file, args: cmd.args, cwd: wt.pasta, env: cmd.env, meta }); }
    finally { criando--; }
    porPty.set(r.id, { tipo: 'agente', tarefaId: id, etapaId: etapa?.id || null });
    if (etapa) aplicar(e => F.ligarSessaoEtapa(e, id, etapa.id, r.id));
    const de = tarefa(id)?.estado;
    if (de === 'preparando' || TAREFA_REABRE.includes(de)) {
      aplicar(e => F.transicionar(e, id, 'agente', { confirmado: true, motivo: continuar ? 'continuando a conversa' : '', patch: { sessao: { ptyId: r.id, pid: r.pid } } }));
    } else {
      aplicar(e => F.atualizarTarefa(e, id, { sessao: { ptyId: r.id, pid: r.pid } }));
    }
    if (cmd.colarDepois) setTimeout(() => {
      pty.escrever(r.id, '\x1b[200~' + cmd.colarDepois.replace(/\r\n/g, '\n') + '\x1b[201~');
      setTimeout(() => pty.escrever(r.id, '\r'), 1500);
    }, 5000);
    descarregarPendente(r.id);
    try { aoSessao({ id: r.id, pid: r.pid, meta }); } catch {}
  }
  const TAREFA_REABRE = ['parada', 'interrompida', 'erro', 'agente_terminou', 'testes_falharam', 'aguardando_revisao'];

  // ------------------------------------------------------------------ testes
  async function rodarTestes(id, { confirmado = false } = {}) {
    const t = exigir(id);
    if (!t.worktree) throw new F.ErroFila('Esta tarefa ainda não tem worktree.');
    if (!(await W.existe(t.worktree.pasta))) throw new F.ErroFila(`A pasta da worktree sumiu: ${t.worktree.pasta}`);
    const testes = F.testesDoProjeto(store.estado, t.projectId);
    const impressao = await W.impressao(t.worktree.pasta);
    aplicar(e => F.transicionar(e, id, 'testando', { confirmado, motivo: testes.length ? '' : 'o projeto não tem testes definidos' }));
    if (!testes.length) {
      aplicar(e => F.transicionar(e, id, 'aguardando_revisao', { motivo: 'sem testes definidos no projeto' }));
      verificarConflitos(id).catch(() => {});
      return;
    }
    for (const teste of testes) aplicar(e => F.criarExecucao(e, { tarefaId: id, teste, impressao, ambiente: 'local' }));
    ciclo();
  }

  function iniciarExecucao(execId, bloqueios) {
    const ex = F.acharExecucao(store.estado, execId);
    const t = tarefa(ex.tarefaId);
    const tokens = [];
    for (const nome of bloqueios) {
      const r = bloq.adquirir(nome, { app: APP_ID, execId, tarefa: t.numero, teste: ex.nome, pid: process.pid });
      if (!r.ok) { for (const k of tokens) bloq.liberar(k.nome, k.token); return false; }
      tokens.push({ nome, token: r.token });
    }
    aplicar(e => F.transicionarExecucao(e, execId, 'executando', { patch: { bloqueiosTokens: tokens } }));
    lancarTeste(execId).catch(err => {
      const atual = F.acharExecucao(store.estado, execId);
      if (atual?.estado !== 'executando') return;
      liberarBloqueios(atual);
      aplicar(e => F.transicionarExecucao(e, execId, 'erro', { motivo: err.message }));
      ciclo();
    });
    return true;
  }

  async function lancarTeste(execId) {
    const ex = F.acharExecucao(store.estado, execId);
    const t = tarefa(ex.tarefaId);
    if (!ID_SEGURO.test(execId)) throw new Error('Identificador de execução inválido.');
    const dirExec = path.join(dirFila, 'execucoes', execId);
    fs.mkdirSync(path.join(dirExec, 'tmp'), { recursive: true });
    const env = await ambienteTeste({ pasta: t.worktree.pasta, top: t.worktree.top, execucao: ex, dirExec });
    const esc = (s) => String(s).replace(/%/g, '%%');
    const script = path.join(dirExec, 'rodar.cmd');
    fs.writeFileSync(script, ['@echo off', 'chcp 65001 >nul', `cd /d "${esc(t.worktree.pasta)}"`, `call ${ex.comando}`, 'exit /b %ERRORLEVEL%', ''].join('\r\n'), 'utf8');
    const cabecalho = `── 2M Prompt · tarefa #${t.numero} · ${ex.nome} · ${new Date().toLocaleString('pt-BR')}\r\n── pasta: ${t.worktree.pasta}\r\n── comando: ${ex.comando}\r\n\r\n`;
    const logFile = store.anexarLog(t.id, execId, cabecalho);
    aplicar(e => F.atualizarExecucao(e, execId, { log: logFile }));
    criando++;
    let r;
    try {
      r = await pty.criar({ file: 'cmd.exe', args: ['/d', '/c', script], cwd: t.worktree.pasta, env, cols: 160, rows: 40,
        meta: { fila: true, execId, taskId: t.id, title: `teste ${ex.nome}` } });
    } finally { criando--; }
    porPty.set(r.id, { tipo: 'teste', tarefaId: t.id, execId });
    aplicar(e => F.atualizarExecucao(e, execId, { sessao: { ptyId: r.id, pid: r.pid } }));
    armarTimeout(F.acharExecucao(store.estado, execId));
    descarregarPendente(r.id);
  }

  function armarTimeout(ex) {
    clearTimeout(timers.get(ex.id));
    const limite = new Date(ex.inicioEm).getTime() + ex.timeoutMin * 60000;
    const tm = setTimeout(() => encerrarExecucao(ex.id, 'tempo_esgotado', `passou de ${ex.timeoutMin} min`), Math.max(1000, limite - Date.now()));
    tm.unref?.();
    timers.set(ex.id, tm);
  }

  function liberarBloqueios(ex) {
    for (const k of ex?.bloqueiosTokens || []) { try { bloq.liberar(k.nome, k.token); } catch {} }
  }

  // parar/cancelar/tempo esgotado: marca primeiro (a saída do processo depois é ignorada) e encerra a árvore
  function encerrarExecucao(execId, para, motivo) {
    const ex = F.acharExecucao(store.estado, execId);
    if (!ex) return;
    if (ex.estado === 'executando') {
      clearTimeout(timers.get(execId)); timers.delete(execId);
      aplicar(e => F.transicionarExecucao(e, execId, para, { motivo }));
      liberarBloqueios(ex);
      if (ex.log) { try { store.anexarLog(ex.tarefaId, execId, `\r\n── ${F.EXECUCAO[para]}: ${motivo}\r\n`); } catch {} }
      if (ex.sessao) {
        Promise.resolve(ex.sessao.pid ? matarArvore(ex.sessao.pid) : null).catch(() => {}).finally(() => { try { pty.matar(ex.sessao.ptyId); } catch {} });
      }
    } else if (['na_fila', 'aguardando_liberacao'].includes(ex.estado)) {
      aplicar(e => F.transicionarExecucao(e, execId, 'cancelada', { motivo }));
    }
    ciclo();
  }

  async function terminouTeste(execId, codigo) {
    clearTimeout(timers.get(execId)); timers.delete(execId);
    const ex = F.acharExecucao(store.estado, execId);
    if (!ex || ex.estado !== 'executando') return;
    const t = tarefa(ex.tarefaId);
    let impressaoFim = null;
    try { impressaoFim = await W.impressao(t.worktree.pasta); } catch {}
    const atual = F.acharExecucao(store.estado, execId);
    if (!atual || atual.estado !== 'executando') return;
    liberarBloqueios(atual);
    const mudou = impressaoFim && impressaoFim !== atual.impressao;
    try { store.anexarLog(ex.tarefaId, execId, `\r\n── terminou com código ${codigo}${mudou ? ' · ATENÇÃO: arquivos da worktree mudaram durante o teste; o resultado não vale para concluir' : ''}\r\n`); } catch {}
    aplicar(e => F.transicionarExecucao(e, execId, codigo === 0 ? 'passou' : 'falhou', { motivo: mudou ? 'os arquivos mudaram durante o teste' : '', patch: { codigo, impressaoFim } }));
    ciclo();
  }

  function fimTestes(id, passou) {
    aplicar(e => F.transicionar(e, id, passou ? 'aguardando_revisao' : 'testes_falharam', { motivo: passou ? 'testes obrigatórios passaram' : 'algum teste obrigatório falhou' }));
    // o fluxo tinha parado porque os testes falharam e agora eles passaram: segue sozinho
    if (passou && tarefa(id)?.fluxoParada?.causa === 'testes') aplicar(e => F.atualizarTarefa(e, id, { fluxoParada: null }));
    if (passou) verificarConflitos(id).catch(() => {});
    agendarIntegracao();
  }

  // ------------------------------------------------------------------ eventos do pty-host
  function aoDados(ptyId, d) {
    const m = porPty.get(ptyId);
    if (m) {
      if (m.tipo === 'teste') { try { store.anexarLog(m.tarefaId, m.execId, d); } catch {} }
      else if (m.etapaId) lerResultado(ptyId, m, d);
      return;
    }
    if (criando <= 0) return;
    const p = pendentes.get(ptyId) || { dados: [], tamanho: 0, saida: null };
    if (p.tamanho < MAX_PENDENTE) { p.dados.push(d); p.tamanho += d.length; }
    pendentes.set(ptyId, p);
  }
  function aoSair(ptyId, codigo) {
    const m = porPty.get(ptyId);
    if (!m) {
      if (criando > 0) { const p = pendentes.get(ptyId) || { dados: [], tamanho: 0, saida: null }; p.saida = codigo; pendentes.set(ptyId, p); }
      return;
    }
    porPty.delete(ptyId);
    telas.delete(ptyId);
    if (m.tipo === 'teste') { terminouTeste(m.execId, codigo).catch(e => aviso(e.message)); return; }
    const t = tarefa(m.tarefaId);
    if (t && t.sessao?.ptyId === ptyId && ['agente', 'esperando_voce'].includes(t.estado)) {
      aplicar(e => F.transicionar(e, t.id, 'agente_terminou', { motivo: `a sessão do agente foi encerrada (código ${codigo})` }));
      // encerramento não é sucesso: só segue se o agente disse OK antes e a sessão saiu sem erro
      const e = F.etapaAtual(tarefa(t.id));
      if (e && e.id === m.etapaId && !e.desfecho && emFluxo(t, e) && !(e.resultado === 'ok' && codigo === 0)) {
        aplicar(s => F.pararFluxo(s, t.id, { etapaId: e.id, causa: 'falha',
          motivo: `a sessão de ${e.nome} foi encerrada (código ${codigo})${e.resultado === 'ok' ? '' : ' sem informar o resultado da etapa'}` }));
      }
      verificarConflitos(t.id).catch(() => {});
      agendarIntegracao();
    }
  }
  function descarregarPendente(ptyId) {
    const p = pendentes.get(ptyId);
    pendentes.delete(ptyId);
    if (criando <= 0) pendentes.clear();
    if (!p) return;
    for (const d of p.dados) aoDados(ptyId, d);
    if (p.saida != null) aoSair(ptyId, p.saida);
  }

  // a interface percebeu, pela tela do terminal, o que o agente está fazendo
  // ptyId: a aba que percebeu. Abas antigas do mesmo cartão (etapas anteriores) não mudam o estado.
  function atividade(id, tipo, ptyId) {
    const t = tarefa(id);
    if (!t) return;
    if (ptyId != null && t.sessao && t.sessao.ptyId !== ptyId) return;
    if (tipo === 'trabalhando' && ['esperando_voce', 'agente_terminou', 'testes_falharam', 'aguardando_revisao'].includes(t.estado)) {
      aplicar(e => F.transicionar(e, id, 'agente', { motivo: 'o agente voltou a trabalhar' }));
    } else if (tipo === 'esperando' && t.estado === 'agente') {
      aplicar(e => F.transicionar(e, id, 'esperando_voce', { motivo: 'o agente está pedindo uma resposta ou permissão' }));
    } else if (tipo === 'terminou' && ['agente', 'esperando_voce'].includes(t.estado)) {
      aplicar(e => F.transicionar(e, id, 'agente_terminou', { motivo: 'o agente parou de trabalhar' }));
      verificarConflitos(id).catch(() => {});
      agendarIntegracao();
    }
    ciclo();
  }

  // ------------------------------------------------------------------ conflitos
  // Compara os arquivos da tarefa com: outras tarefas do projeto, alterações locais do projeto
  // principal e commits novos na branch base. Sobreposição: simula a mesclagem do arquivo.
  // enquanto confere os conflitos, o fluxo automático do cartão espera (um conflito vira decisão sua)
  const verificando = new Set();
  async function verificarConflitos(id) {
    verificando.add(id);
    try { return await verificarConflitosJa(id); }
    finally { verificando.delete(id); ciclo(); }
  }
  async function verificarConflitosJa(id) {
    const t = exigir(id);
    if (!t.worktree || !(await W.existe(t.worktree.pasta))) return [];
    const { pasta, baseSha, baseRef } = t.worktree;
    const top = t.worktree.top || (await W.topo(projeto(t.projectId)?.path));
    if (!top) return [];
    const meus = await W.arquivosAlterados(pasta, baseSha);
    const meusSet = new Set(meus.map(f => f.path));
    const conflitos = [];
    const simular = async (arquivo, com, nosso) => {
      const base = await W.conteudoNoCommit(top, baseSha, arquivo);
      const deles = W.lerArquivo(pasta, arquivo);
      conflitos.push({ arquivo, com, simulacao: await W.simularArquivo({ cwd: top, base, nosso, deles }) });
    };
    for (const o of store.estado.tarefas) {
      if (o.id === id || o.projectId !== t.projectId || o.estado === 'cancelada' || !o.worktree?.pasta) continue;
      if (!(await W.existe(o.worktree.pasta))) continue;
      for (const f of await W.arquivosAlterados(o.worktree.pasta, o.worktree.baseSha)) {
        if (meusSet.has(f.path)) await simular(f.path, `tarefa #${o.numero}`, W.lerArquivo(o.worktree.pasta, f.path));
      }
    }
    try {
      for (const f of await W.status(top)) {
        if (meusSet.has(f.path)) await simular(f.path, 'alterações locais do projeto principal', W.lerArquivo(top, f.path));
      }
    } catch {}
    if (baseRef) {
      const r = await W.git(top, ['rev-parse', '--verify', '--quiet', baseRef]);
      const ponta = r.code === 0 ? r.stdout.trim() : null;
      if (ponta && ponta !== baseSha) {
        for (const f of await W.mudouEntre(top, baseSha, ponta)) {
          if (meusSet.has(f)) await simular(f, `commits novos em ${baseRef}`, await W.conteudoNoCommit(top, ponta, f));
        }
      }
    }
    const anterior = tarefa(id)?.conflitos || [];
    const aceito = (c) => anterior.some(a => a.aceito && a.arquivo === c.arquivo && a.com === c.com && a.simulacao === c.simulacao);
    const lista = conflitos.map(c => ({ ...c, aceito: aceito(c) }));
    aplicar(e => F.atualizarTarefa(e, id, { conflitos: lista, conflitosEm: new Date().toISOString() }));
    const serios = lista.filter(c => c.simulacao !== 'sem_conflito' && !c.aceito);
    if (serios.length) {
      aplicar(e => F.pedirDecisao(e, id, {
        tipo: 'conflito',
        texto: `Conflito de arquivos: ${serios.map(c => `${c.arquivo} (${c.com}${c.simulacao === 'desconhecido' ? ', não deu para simular' : ''})`).join('; ')}. O app não mescla nada: decida como seguir.`,
        opcoes: [{ id: 'seguir', rotulo: 'Estou ciente: resolvo ao integrar' }, { id: 'esperar', rotulo: 'Deixar pendente' }],
      }));
    }
    return lista;
  }

  // ------------------------------------------------------------------ integração com a branch de destino
  // Só lê o Git (fila/integracao.js). Concluir/aprovar não conta como mesclar: o estado vem do repositório.
  const verificadas = new Map(); // id -> quando foi verificada pela última vez (não vai para o disco)
  const destinoDe = (t) => t.destino || t.worktree?.baseRef || null;
  const temIntegracao = (t) => !!t.worktree && t.estado !== 'preparando';

  async function verificarIntegracao(id) {
    const t = tarefa(id);
    if (!t || !temIntegracao(t)) return null;
    const wt = t.worktree;
    let r;
    try {
      const top = wt.top || (await W.topo(projeto(t.projectId)?.path));
      r = await I.verificarIntegracao(W, {
        top, pasta: wt.removidaEm ? null : wt.pasta, branch: wt.branch, baseSha: wt.baseSha,
        destino: destinoDe(t), pontaConhecida: t.integracao?.pontaRegistrada || null,
      });
    } catch (e) {
      r = { estado: 'desconhecido', destino: destinoDe(t), motivo: 'erro ao consultar o Git: ' + e.message, avisos: [], pendentes: [], conflitantes: [], incertos: [] };
    }
    const atual = tarefa(id);
    if (!atual) return null;
    // compara com o que está gravado agora: outra verificação do mesmo cartão pode ter terminado
    // enquanto esta consultava o Git (senão as duas anotam a mesma mudança no diário)
    const anterior = atual.integracao || null;
    // lembra o último commit da tarefa (serve para provar o merge depois que a branch for apagada)
    r.pontaRegistrada = r.ponta || anterior?.pontaRegistrada || null;
    if (r.estado === 'desconhecido' && anterior) {
      r.ultimoConhecido = anterior.estado !== 'desconhecido'
        ? { estado: anterior.estado, destino: anterior.destino, metodo: anterior.metodo || null, em: anterior.em }
        : anterior.ultimoConhecido || null;
    }
    const agora = new Date().toISOString();
    verificadas.set(id, agora);
    if (I.mesmoResultado(anterior, r)) { mudou(); return anterior; }
    r.em = agora;
    aplicar(e => F.atualizarTarefa(e, id, { integracao: r }));
    if (anterior?.estado !== r.estado) {
      anotar({ tipo: 'integracao', id, numero: atual.numero, de: anterior?.estado || null, para: r.estado, destino: r.destino, metodo: r.metodo || null, motivo: r.motivo || '' });
    }
    return r;
  }

  // todas, uma por vez (cada uma roda vários comandos Git)
  // Quem pede espera uma passada que COMEÇOU depois do pedido (se uma já está rodando, ela
  // pode ter lido o Git antes da mudança que motivou o pedido).
  let passadaAtual = null, proximaPassada = null;
  function verificarTodasIntegracoes() {
    if (!passadaAtual) {
      passadaAtual = (async () => {
        for (const t of [...store.estado.tarefas]) {
          if (!temIntegracao(t)) continue;
          try { await verificarIntegracao(t.id); } catch {}
        }
        vigiarRepositorios().catch(() => {});
      })().finally(() => { passadaAtual = null; });
      return passadaAtual;
    }
    if (!proximaPassada) proximaPassada = passadaAtual.then(() => { proximaPassada = null; return verificarTodasIntegracoes(); });
    return proximaPassada;
  }
  let agendada = null;
  function agendarIntegracao(ms = 1500) {
    clearTimeout(agendada);
    agendada = setTimeout(() => verificarTodasIntegracoes().catch(() => {}), ms);
    agendada.unref?.();
  }

  // merge, commit, branch apagada… mudam arquivos dentro do .git comum: reverifica logo
  const vigias = new Map();
  async function vigiarRepositorios() {
    if (!vigiarGit) return;
    const tops = new Set(store.estado.tarefas.filter(t => t.worktree?.top).map(t => t.worktree.top));
    for (const top of tops) {
      const x = await W.git(top, ['rev-parse', '--git-common-dir']);
      if (x.code !== 0) continue;
      const dir = path.resolve(top, x.stdout.trim());
      if (vigias.has(dir)) continue;
      try {
        const w = fs.watch(dir, { recursive: true }, (_ev, nome) => {
          const n = String(nome || '').replace(/\\/g, '/');
          if (/^(refs\/(heads|remotes)\/|packed-refs$|HEAD$|ORIG_HEAD$|MERGE_HEAD$|worktrees\/[^/]+\/HEAD$)/.test(n)) agendarIntegracao(2000);
        });
        w.on('error', () => { try { w.close(); } catch {} vigias.delete(dir); });
        w.unref?.(); // não segura o processo aberto
        vigias.set(dir, w);
      } catch {}
    }
  }

  // ------------------------------------------------------------------ comandos da interface
  const cmds = {
    estado: () => publico(),

    criar: (dados) => {
      const r = aplicar(e => F.criarTarefa(e, dados));
      ciclo();
      return r.tarefa;
    },
    // prompts ativos do projeto → cartões na Entrada (rascunho: nenhum agente começa; ver estados.js)
    previaPrompts: (projectId, prompts) => F.previaPromptsParaQuadro(store.estado, projectId, prompts),
    criarDePrompts: (projectId, prompts) => {
      const r = aplicar(e => F.criarCartoesDePrompts(e, projectId, prompts));
      const curto = (t) => ({ id: t.id, numero: t.numero, titulo: t.titulo });
      return { criadas: r.criadas.map(curto), repetidos: r.repetidos, ignorados: r.ignorados };
    },
    editar: (id, campos) => aplicar(e => F.editarTarefa(e, id, campos)).tarefa,
    dependencias: (id, deps) => { const r = aplicar(e => F.definirDependencias(e, id, deps)); ciclo(); return r.tarefa; },
    enfileirar: (id) => { aplicar(e => F.transicionar(e, id, 'na_fila', { motivo: 'enfileirada' })); ciclo(); },
    rascunho: (id) => aplicar(e => F.transicionar(e, id, 'rascunho', { motivo: 'voltou para rascunho' })).tarefa,

    confirmarExecucao: (id) => {
      const t = exigir(id);
      if (t.estado !== 'na_fila') throw new F.ErroFila('A tarefa não está na fila.');
      const v = F.vagaNoProjeto(store.estado, t.projectId);
      if (!v.livre) throw new F.ErroFila(`Este projeto já tem ${v.ativos} agente(s) trabalhando, o limite dele (${v.limite}). Tente quando um terminar ou aumente o limite no botão 👥 da fila.`);
      iniciarTarefa(id, { confirmado: true });
    },

    parar: (id) => {
      const t = exigir(id);
      if (['agente', 'esperando_voce'].includes(t.estado) && t.sessao) pty.escrever(t.sessao.ptyId, '\x1b');
      if (t.estado === 'testando') for (const e of store.estado.execucoes) if (e.tarefaId === id) encerrarExecucao(e.id, 'cancelada', 'tarefa parada');
      aplicar(e => F.transicionar(e, id, 'parada', { motivo: 'parada por você' }));
      ciclo();
    },
    cancelar: (id) => {
      const t = exigir(id);
      if (['agente', 'esperando_voce'].includes(t.estado) && t.sessao) pty.escrever(t.sessao.ptyId, '\x1b');
      for (const e of store.estado.execucoes) if (e.tarefaId === id && e.estado === 'executando') encerrarExecucao(e.id, 'cancelada', 'tarefa cancelada');
      aplicar(e => F.transicionar(e, id, 'cancelada', { motivo: 'cancelada por você (worktree e branch foram mantidas)' }));
      ciclo();
    },

    // modo: 'fila' (prepara de novo na mesma worktree) | 'continuar' (continua a conversa do agente)
    //       | 'nova_worktree' (recomeça do zero; a antiga fica guardada) | 'testes'
    repetir: async (id, modo) => {
      const t = exigir(id);
      if (modo === 'testes') return rodarTestes(id, { confirmado: true });
      if (modo === 'continuar') {
        if (!t.worktree) throw new F.ErroFila('Esta tarefa ainda não tem worktree para continuar.');
        if (!(await W.existe(t.worktree.pasta))) throw new F.ErroFila(`A pasta da worktree sumiu: ${t.worktree.pasta}`);
        if (['agente', 'esperando_voce'].includes(t.estado)) throw new F.ErroFila('O agente desta tarefa ainda está trabalhando.');
        await abrirAgente(id, { continuar: true });
        return;
      }
      if (modo === 'nova_worktree') {
        const anteriores = [...(t.worktreesAnteriores || []), ...(t.worktree ? [t.worktree] : [])];
        aplicar(e => F.transicionar(e, id, 'na_fila', { confirmado: true, motivo: 'repetir em worktree nova',
          patch: { worktree: null, sessao: null, worktreesAnteriores: anteriores, tentativa: (t.tentativa || 1) + 1, depsDecididas: false, conflitos: [] } }));
      } else {
        aplicar(e => F.transicionar(e, id, 'na_fila', { confirmado: true, motivo: 'repetir', patch: { sessao: null } }));
      }
      ciclo();
    },

    agenteTerminou: (id) => { const t = exigir(id); if (['agente', 'esperando_voce'].includes(t.estado)) atividade(id, 'terminou'); },
    agenteTrabalhando: (id) => aplicar(e => F.transicionar(e, id, 'agente', { motivo: 'marcado por você: o agente ainda está trabalhando' })).tarefa,
    atividade: (id, tipo, ptyId) => atividade(id, tipo, ptyId),

    rodarTestes: (id) => rodarTestes(id, { confirmado: ['parada', 'interrompida', 'erro'].includes(tarefa(id)?.estado) }),
    liberarExecucao: (execId) => { aplicar(e => F.transicionarExecucao(e, execId, 'na_fila', { confirmado: true, motivo: 'área de trabalho liberada por você' })); ciclo(); },
    cancelarExecucao: (execId) => encerrarExecucao(execId, 'cancelada', 'cancelado por você'),
    definirTestes: (projectId, lista) => { aplicar(e => ({ estado: F.definirTestes(e, projectId, lista), evento: { em: new Date().toISOString(), tipo: 'testes', projectId, nomes: (lista || []).map(x => x.nome) } })); },

    // ---------------- quadro: listas de agentes por projeto
    definirAgentes: (projectId, lista) => {
      aplicar(e => ({ estado: F.definirAgentes(e, projectId, lista), evento: { em: new Date().toISOString(), tipo: 'agentes', projectId, nomes: (lista || []).map(x => x.nome) } }));
      return F.agentesDoProjeto(store.estado, projectId);
    },
    mover: (id, coluna) => aplicar(e => F.moverTarefa(e, id, String(coluna))).tarefa,

    // ---------------- quadro: modelo pré-definido (ver estados.js)
    // o quadro do projeto foi aberto: na primeira vez, se estiver vazio, nasce com o modelo
    iniciarQuadro: (projectId) => {
      if (store.somenteLeitura || F.quadroDoProjeto(store.estado, projectId)?.iniciadoEm) return { criado: false, resumo: null };
      const r = aplicar(e => F.iniciarQuadro(e, projectId));
      return { criado: r.criado, resumo: r.resumo };
    },
    // o que “Restaurar modelo” acrescentaria agora (nada é gravado)
    previaModelo: (projectId) => {
      const r = F.restaurarModeloQuadro(store.estado, projectId);
      return { resumo: r.resumo, nada: r.nada };
    },
    restaurarModelo: (projectId) => {
      const r = aplicar(e => F.restaurarModeloQuadro(e, projectId));
      ciclo();
      return { resumo: r.resumo, nada: r.nada };
    },
    fecharAvisoModelo: (projectId) => { aplicar(e => F.fecharAvisoModelo(e, projectId)); },
    nomeConcluido: (projectId, nome) => { aplicar(e => F.definirNomeConcluido(e, projectId, nome)); return F.nomeConcluido(store.estado, projectId); },

    // ---------------- fluxo automático entre agentes
    // dados: { conexoes: [{ de, para, testes }], pausado }
    definirFluxo: (projectId, dados) => { const r = aplicar(e => F.definirFluxo(e, projectId, dados || {})); ciclo(); return r.fluxo; },
    pausarFluxo: (projectId, sim) => { const r = aplicar(e => F.definirFluxo(e, projectId, { pausado: !!sim })); ciclo(); return r.fluxo; },
    pausarFluxoCartao: (id, sim) => { const r = aplicar(e => F.pausarFluxoCartao(e, id, !!sim)); ciclo(); return r.tarefa; },
    // você confere e diz que a etapa atual deu certo (o agente não escreveu o código, ou a sessão caiu depois do trabalho feito)
    confirmarEtapa: (id) => {
      const t = exigir(id);
      const e = F.etapaAtual(t);
      if (!e || e.desfecho) throw new F.ErroFila('Este cartão não tem uma etapa em aberto.');
      if (t.estado === 'testes_falharam') throw new F.ErroFila('Os testes falharam: rode de novo, chame um agente para corrigir ou mova o cartão à mão.');
      if (['agente', 'esperando_voce'].includes(t.estado)) atividade(id, 'terminou');
      else if (['parada', 'interrompida', 'erro'].includes(t.estado)) aplicar(s => F.transicionar(s, id, 'agente_terminou', { confirmado: true, motivo: 'você confirmou que a etapa terminou' }));
      aplicar(s => F.registrarResultado(s, id, e.id, { resultado: 'ok', resumo: 'confirmado por você' }, { por: 'voce' }));
      ciclo();
      return tarefa(id);
    },

    // chama o agente da lista em que o cartão está. Sem worktree: entra na fila (o planejador cria a
    // worktree e abre o agente, respeitando o limite e as dependências). Com worktree: abre uma sessão
    // nova do agente nela, com as instruções dele; o trabalho dos agentes anteriores continua lá.
    chamarAgente: async (id, { confirmado = false } = {}) => {
      const t = exigir(id);
      const { agente: ag } = F.chamarAgente(store.estado, id); // só valida (nada é gravado ainda)
      if (t.worktree?.removidaEm) throw new F.ErroFila('A worktree deste cartão foi removida: use ⋯ → Repetir → recomeçar numa worktree nova.');
      if (['parada', 'interrompida', 'erro'].includes(t.estado) && !confirmado) throw new F.ErroFila(`Chamar de novo o cartão #${t.numero} precisa da sua confirmação.`, 'confirmacao');
      const reabrir = !!t.worktree && F.TAREFA_CHAMAR_DE_NOVO.includes(t.estado);
      if (reabrir) {
        if (t.efeitosExternos && !confirmado) throw new F.ErroFila(`O cartão #${t.numero} tem efeitos externos: confirme antes de cada execução.`, 'confirmacao');
        const v = F.vagaNoProjeto(store.estado, t.projectId);
        if (!v.livre) throw new F.ErroFila(`Este projeto já tem ${v.ativos} agente(s) trabalhando, o limite dele (${v.limite}). Tente quando um terminar ou aumente o limite no botão 👥 da fila.`);
        if (!(await W.existe(t.worktree.pasta))) throw new F.ErroFila(`A pasta da worktree sumiu: ${t.worktree.pasta}`);
      }
      aplicar(e => F.chamarAgente(e, id));
      if (reabrir) { await abrirAgente(id, { continuar: false }); return tarefa(id); }
      aplicar(e => F.transicionar(e, id, 'na_fila', { confirmado: true, motivo: `chamar ${ag.nome}` }));
      ciclo();
      return tarefa(id);
    },

    resolverDecisao: (id, decisaoId, escolha) => {
      const t = exigir(id);
      const d = (t.decisoes || []).find(x => x.id === decisaoId);
      aplicar(e => F.resolverDecisao(e, id, decisaoId, escolha));
      if (escolha === 'cancelar') return cmds.cancelar(id);
      if (d?.tipo === 'dependencia' && escolha === 'remover') {
        const ok = t.dependeDe.filter(x => { const dt = tarefa(x); return dt && dt.estado !== 'cancelada'; });
        aplicar(e => F.definirDependencias(e, id, ok));
        aplicar(e => F.transicionar(e, id, 'na_fila', { motivo: 'dependência removida por você' }));
      } else if (d?.tipo === 'integracao') {
        aplicar(e => F.transicionar(e, id, 'na_fila', { motivo: escolha === 'comecar_sem' ? 'começar sem as mudanças das dependências' : 'verificar a integração de novo' }));
      } else if (d?.tipo === 'dependencias_projeto' && escolha === 'seguir') {
        aplicar(e => F.transicionar(e, id, 'na_fila', { motivo: 'seguir com as dependências como estão', patch: { depsDecididas: true } }));
      } else if (d?.tipo === 'conflito' && escolha === 'seguir') {
        aplicar(e => F.atualizarTarefa(e, id, { conflitos: (tarefa(id).conflitos || []).map(c => ({ ...c, aceito: true })) }));
      }
      ciclo();
    },

    revisao: async (id) => {
      const t = exigir(id);
      const tem = t.worktree && await W.existe(t.worktree.pasta);
      const impressaoAtual = tem ? await W.impressao(t.worktree.pasta).catch(() => null) : null;
      const arquivos = tem ? await W.arquivosAlterados(t.worktree.pasta, t.worktree.baseSha).catch(() => []) : [];
      const testes = F.resumoTestes(store.estado, t, { impressaoAtual });
      const atual = tarefa(id);
      const av = F.avaliarConclusao(store.estado, atual, { impressaoAtual, aprovado: true });
      const semTestes = !F.testesDoProjeto(store.estado, t.projectId).some(x => x.obrigatorio);
      return { tarefa: atual, worktreeExiste: !!tem, impressaoAtual, arquivos, testes, avaliacao: av, semTestesDefinidos: semTestes };
    },
    diff: async (id, arquivo) => {
      const t = exigir(id);
      if (!t.worktree) return '';
      return W.diffArquivo(t.worktree.pasta, t.worktree.baseSha, String(arquivo));
    },
    verificarConflitos: (id) => verificarConflitos(id),

    concluir: async (id, { semTestes = false } = {}) => {
      const t = exigir(id);
      if (!t.worktree || !(await W.existe(t.worktree.pasta))) throw new F.ErroFila('A worktree desta tarefa não existe: não há como conferir os arquivos.');
      if (semTestes && !t.semTestesObrigatorios) aplicar(e => ({ ...F.atualizarTarefa(e, id, { semTestesObrigatorios: true }), evento: { em: new Date().toISOString(), tipo: 'tarefa', id, numero: t.numero, acao: 'confirmado: não precisa de testes obrigatórios' } }));
      const impressaoAtual = await W.impressao(t.worktree.pasta);
      aplicar(e => F.transicionar(e, id, 'concluida', { impressaoAtual, aprovado: true, motivo: 'aprovada por você na revisão' }));
      // concluir NÃO mescla: o estado de integração continua vindo do Git
      await verificarIntegracao(id).catch(() => {});
      return tarefa(id);
    },

    removerWorktree: async (id) => {
      const t = exigir(id);
      if (!t.worktree) throw new F.ErroFila('Esta tarefa não tem worktree.');
      if (!['concluida', 'cancelada', 'parada', 'interrompida', 'erro'].includes(t.estado)) throw new F.ErroFila('Só dá para remover a worktree de uma tarefa parada, cancelada ou concluída.');
      const r = await W.remover({ top: t.worktree.top, pasta: t.worktree.pasta });
      if (!r.ok) throw new F.ErroFila(r.log || 'O Git não removeu a worktree.');
      aplicar(e => ({ ...F.atualizarTarefa(e, id, { worktree: { ...t.worktree, removidaEm: new Date().toISOString() } }), evento: { em: new Date().toISOString(), tipo: 'worktree', id, numero: t.numero, acao: 'removida (a branch foi mantida)' } }));
      await verificarIntegracao(id).catch(() => {}); // passa a comparar pela branch
      return r;
    },

    preVerificar: async (projectId, base) => {
      const proj = projeto(projectId);
      if (!proj) return { ok: false, erros: ['Projeto não encontrado.'], avisos: [] };
      const v = await W.verificarAntes({ repo: proj.path, base: base || 'HEAD' });
      return { ok: v.ok, erros: v.erros, avisos: v.avisos, baseRef: v.baseRef, baseSha: v.baseSha };
    },

    pausar: (sim) => { aplicar(e => ({ estado: { ...e, pausada: !!sim }, evento: { em: new Date().toISOString(), tipo: 'fila', acao: sim ? 'pausada' : 'retomada' } })); ciclo(); },
    configurar: (patch) => {
      const n = (v, min, max) => Math.max(min, Math.min(max, Math.round(Number(v)) || min));
      const cfg = F.configDe(store.estado);
      if ('maxTestesSemInterface' in patch) cfg.maxTestesSemInterface = n(patch.maxTestesSemInterface, 1, 8);
      aplicar(e => ({ estado: { ...e, config: cfg } }));
      ciclo();
    },
    log: (execId) => { const ex = F.acharExecucao(store.estado, execId); if (!ex) return { texto: '' }; return store.lerLog(ex.tarefaId, execId); },
    eventos: (id) => store.lerEventos({ ultimos: 300, filtro: id ? (e => e.id === id) : null }),
    descartarAviso: () => { avisos = []; mudou(); },

    // limite de agentes do projeto (valor vazio/null volta ao padrão). Não encerra nada: reduzir só
    // segura as próximas; aumentar libera na hora as tarefas elegíveis da fila.
    definirLimite: (projectId, valor) => {
      const r = aplicar(e => F.definirLimiteProjeto(e, projectId, valor));
      ciclo();
      return F.vagaNoProjeto(store.estado, projectId);
    },

    // ---------------- integração (só leitura do Git)
    verificarIntegracao: async (id) => { if (id) return verificarIntegracao(id); await verificarTodasIntegracoes(); return null; },
    // branches que podem ser destino da tarefa (as locais; a atual do projeto principal vem primeiro)
    branchesDestino: async (id) => {
      const t = exigir(id);
      const top = t.worktree?.top || (await W.topo(projeto(t.projectId)?.path));
      if (!top) throw new F.ErroFila('O repositório do projeto não foi encontrado.');
      const r = await W.git(top, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
      const cur = await W.git(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const atual = cur.code === 0 ? cur.stdout.trim() : null;
      const todas = r.stdout.split(/\r?\n/).filter(Boolean).filter(b => b !== t.worktree?.branch);
      return { destino: destinoDe(t), sugerido: t.worktree?.baseRef || null, atual,
        branches: [...todas.filter(b => b === atual), ...todas.filter(b => b !== atual && !b.startsWith('2m/')), ...todas.filter(b => b !== atual && b.startsWith('2m/'))] };
    },
    definirDestino: async (id, branch) => {
      const t = exigir(id);
      const b = String(branch || '').trim();
      const top = t.worktree?.top || (await W.topo(projeto(t.projectId)?.path));
      if (!top) throw new F.ErroFila('O repositório do projeto não foi encontrado.');
      if (!b) throw new F.ErroFila('Escolha a branch de destino.');
      if (b === t.worktree?.branch) throw new F.ErroFila('A branch de destino não pode ser a própria branch da tarefa.');
      const ok = await W.git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}^{commit}`]);
      if (ok.code !== 0) throw new F.ErroFila(`A branch “${b}” não existe neste repositório.`);
      aplicar(e => ({ ...F.atualizarTarefa(e, id, { destino: b }), evento: { em: new Date().toISOString(), tipo: 'tarefa', id, numero: t.numero, acao: `branch de destino: ${b}` } }));
      return verificarIntegracao(id);
    },
  };

  function publico() {
    return {
      ...store.estado,
      rotulos: { tarefa: F.TAREFA, execucao: F.EXECUCAO, integracao: I.INTEGRACAO, metodo: I.METODO },
      integracaoVerificadaEm: Object.fromEntries(verificadas),
      limites: Object.fromEntries((lerApp().projects || []).map(p => [p.id, { ...F.vagaNoProjeto(store.estado, p.id), personalizado: p.id in F.configDe(store.estado).limitesPorProjeto }])),
      limitePadrao: F.configDe(store.estado).limitePadrao,
      bloqueios: bloq.listar(),
      avisos, somenteLeitura: store.somenteLeitura, pastaWorktrees, iniciado,
    };
  }

  // ------------------------------------------------------------------ início e recuperação
  async function iniciar() {
    if (iniciado) return publico();
    const r = store.carregar();
    avisos = r.avisos.map(texto => ({ em: new Date().toISOString(), texto }));
    let sessoes = [];
    try { sessoes = await pty.listar(); } catch (e) { avisos.push({ em: new Date().toISOString(), texto: 'Não consegui ver as sessões abertas: ' + e.message }); }
    if (!store.somenteLeitura) {
      const antes = store.estado;
      const rec = F.reconciliar(antes, sessoes);
      // configuração de uma versão antiga: grava já convertida (o arquivo anterior fica no .bak)
      if (rec.estado !== antes || store.migrada) store.salvar(rec.estado);
      if (store.migrada) store.registrar({ em: new Date().toISOString(), tipo: 'config', acao: 'limite de agentes por projeto', limiteGlobalAntigo: rec.estado.config.limiteGlobalAntigo ?? null, limitePadrao: rec.estado.config.limitePadrao });
      store.registrar(rec.eventos);
      if (rec.eventos.length) avisos.push({ em: new Date().toISOString(), texto: `Fila recuperada depois do reinício: ${rec.eventos.length} mudança(s). O que perdeu o processo ficou como “Interrompida” e não roda de novo sozinho.` });
      // bloqueios de execuções que acabaram
      for (const e of store.estado.execucoes) if (F.EXECUCAO_FINAL.includes(e.estado) && e.bloqueiosTokens?.length) {
        liberarBloqueios(e);
        store.aplicar(s => F.atualizarExecucao(s, e.id, { bloqueiosTokens: [] }));
      }
    }
    // reata o que continua rodando
    for (const t of store.estado.tarefas) {
      if (!['agente', 'esperando_voce'].includes(t.estado) || !t.sessao) continue;
      const e = F.etapaAtual(t);
      const m = { tipo: 'agente', tarefaId: t.id, etapaId: e && e.ptyId === t.sessao.ptyId ? e.id : null };
      porPty.set(t.sessao.ptyId, m);
      // o resultado pode ter sido escrito enquanto o app estava fechado
      const s = sessoes.find(x => x.id === t.sessao.ptyId);
      if (m.etapaId && s?.buf) lerResultado(t.sessao.ptyId, m, s.buf);
    }
    for (const e of store.estado.execucoes) {
      if (e.estado !== 'executando' || !e.sessao) continue;
      porPty.set(e.sessao.ptyId, { tipo: 'teste', tarefaId: e.tarefaId, execId: e.id });
      armarTimeout(e);
      const s = sessoes.find(x => x.id === e.sessao.ptyId);
      if (s?.buf) { try { store.anexarLog(e.tarefaId, e.id, '\r\n── o app reiniciou: abaixo, o que o terminal guardou (pode repetir um trecho) ──\r\n' + s.buf); } catch {} }
    }
    iniciado = true;
    setInterval(ciclo, 15000).unref?.();
    if (intervaloIntegracao > 0) setInterval(() => agendarIntegracao(0), intervaloIntegracao).unref?.();
    agendarIntegracao(500);
    ciclo();
    mudou();
    return publico();
  }

  // chamada da interface: só nomes conhecidos
  async function comando(nome, ...args) {
    if (!Object.prototype.hasOwnProperty.call(cmds, nome)) throw new Error('Comando da fila desconhecido: ' + nome);
    if (!iniciado && nome !== 'estado') await iniciar();
    try { return await cmds[nome](...args); }
    catch (e) { if (e instanceof F.ErroFila) throw new Error(e.message); throw e; }
  }

  const ehTeste = (ptyId) => porPty.get(ptyId)?.tipo === 'teste';
  return { iniciar, comando, aoDados, aoSair, ehTeste, publico, _store: store };
}

module.exports = { criarOrquestrador, APP_ID };
