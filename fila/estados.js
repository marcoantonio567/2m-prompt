// Fila de tarefas paralelas: estados, transições, dependências, o que pode começar e a recuperação
// depois de reiniciar o app. Lógica pura (sem disco, sem Git, sem processos): quem executa as ações
// é o fila/orquestrador.js. Testado em test/fila-estados.test.js.
//
// Regras que valem aqui, para qualquer interface:
// - nenhuma tarefa fica "Concluída" sem os testes obrigatórios passando no estado exato dos arquivos
//   (impressão digital) e sem a aprovação de uma pessoa;
// - nada que foi interrompido volta a rodar sozinho: repetir pede confirmação;
// - tarefa com efeitos externos (deploy, SSH, e-mail…) pede confirmação a cada execução.
'use strict';

const TAREFA = {
  rascunho: 'Rascunho',
  na_fila: 'Na fila',
  bloqueada: 'Esperando dependências',
  preparando: 'Preparando worktree',
  agente: 'Agente trabalhando',
  esperando_voce: 'Esperando você',
  agente_terminou: 'Agente terminou',
  testando: 'Testando',
  testes_falharam: 'Testes falharam',
  aguardando_revisao: 'Aguardando revisão',
  concluida: 'Concluída',
  parada: 'Parada',
  cancelada: 'Cancelada',
  interrompida: 'Interrompida',
  conflito: 'Decisão sua',
  erro: 'Erro',
};

const TAREFA_TRANSICOES = {
  rascunho: ['na_fila', 'cancelada'],
  na_fila: ['rascunho', 'bloqueada', 'preparando', 'conflito', 'cancelada'],
  bloqueada: ['na_fila', 'rascunho', 'conflito', 'cancelada'],
  preparando: ['agente', 'conflito', 'erro', 'parada', 'interrompida', 'cancelada'],
  agente: ['esperando_voce', 'agente_terminou', 'parada', 'erro', 'interrompida', 'cancelada'],
  esperando_voce: ['agente', 'agente_terminou', 'parada', 'interrompida', 'cancelada'],
  agente_terminou: ['agente', 'testando', 'conflito', 'parada', 'cancelada'],
  testando: ['testes_falharam', 'aguardando_revisao', 'agente', 'parada', 'interrompida', 'erro', 'cancelada'],
  testes_falharam: ['testando', 'agente', 'agente_terminou', 'parada', 'cancelada'],
  aguardando_revisao: ['concluida', 'testando', 'agente', 'agente_terminou', 'conflito', 'cancelada'],
  conflito: ['na_fila', 'agente_terminou', 'aguardando_revisao', 'testes_falharam', 'parada', 'cancelada'],
  parada: ['na_fila', 'agente', 'agente_terminou', 'testando', 'cancelada'],
  interrompida: ['na_fila', 'agente', 'agente_terminou', 'testando', 'cancelada'],
  erro: ['na_fila', 'agente', 'agente_terminou', 'testando', 'cancelada'],
  concluida: [],
  cancelada: [],
};

// estados com um processo do app trabalhando na tarefa (contam no limite de agentes)
const TAREFA_COM_AGENTE = ['preparando', 'agente', 'esperando_voce'];
// estados que não andam mais
const TAREFA_FINAL = ['concluida', 'cancelada'];
// sair destes estados para trabalhar de novo é "repetir": só com confirmação de uma pessoa
const TAREFA_REPETIR = ['parada', 'interrompida', 'erro'];
const PARA_TRABALHAR = ['na_fila', 'agente', 'testando'];

const EXECUCAO = {
  aguardando_liberacao: 'Esperando você liberar a área de trabalho',
  na_fila: 'Na fila',
  executando: 'Rodando',
  passou: 'Passou',
  falhou: 'Falhou',
  tempo_esgotado: 'Tempo esgotado',
  cancelada: 'Cancelada',
  interrompida: 'Interrompida',
  erro: 'Erro',
};
const EXECUCAO_TRANSICOES = {
  aguardando_liberacao: ['na_fila', 'cancelada'],
  na_fila: ['executando', 'cancelada'],
  executando: ['passou', 'falhou', 'tempo_esgotado', 'cancelada', 'interrompida', 'erro'],
  passou: [], falhou: [], tempo_esgotado: [], cancelada: [], interrompida: [], erro: [],
};
const EXECUCAO_FINAL = ['passou', 'falhou', 'tempo_esgotado', 'cancelada', 'interrompida', 'erro'];

const TIPOS_TESTE = ['sem-interface', 'interface'];
// Limite de agentes: um por projeto, sem teto global (um projeto não espera pelo outro).
// Os testes sem interface continuam com um limite da máquina toda (dividem a mesma CPU), e os testes
// de interface com o bloqueio da área de trabalho (um mouse e um teclado para todos).
const LIMITE_PADRAO_PROJETO = 3;
const LIMITE_ANTIGO_PADRAO = 2; // padrão do limite global antigo (config.maxAgentes)
const CONFIG_VERSAO = 2;
const CONFIG_PADRAO = { maxTestesSemInterface: 2, limitePadrao: LIMITE_PADRAO_PROJETO, limitesPorProjeto: {}, versaoConfig: CONFIG_VERSAO };

// inteiro de 1 para cima; sem teto (valores altos só trazem avisos na interface)
function validarLimite(valor) {
  const txt = typeof valor === 'string' ? valor.trim() : valor;
  const n = typeof txt === 'number' ? txt : (/^\d+$/.test(String(txt ?? '')) ? Number(txt) : NaN);
  if (!Number.isSafeInteger(n) || n < 1) throw new ErroFila('O limite de agentes precisa ser um número inteiro, de 1 para cima.', 'invalido');
  return n;
}
const limiteOk = (v) => { try { validarLimite(v); return true; } catch { return false; } };

// Converte configurações gravadas por versões anteriores. Nunca perde dados:
// - formato 1 tinha "maxAgentes", um limite para TODOS os projetos. Como o padrão (2) ia gravado
//   junto, não dá para saber se foi escolha sua: 2 vira o novo padrão (3); outro valor foi mudado
//   por você e vira o padrão de cada projeto. O valor antigo fica registrado em "limiteGlobalAntigo".
// - entradas inválidas em limitesPorProjeto são descartadas (o projeto volta ao padrão).
function migrarConfig(config) {
  const c = { ...(config && typeof config === 'object' ? config : {}) };
  let migrou = false;
  if (!(Number(c.versaoConfig) >= CONFIG_VERSAO)) {
    const antigo = Number(c.maxAgentes);
    const temAntigo = 'maxAgentes' in c;
    c.limitePadrao = temAntigo && limiteOk(antigo) && antigo !== LIMITE_ANTIGO_PADRAO ? antigo : LIMITE_PADRAO_PROJETO;
    if (temAntigo) c.limiteGlobalAntigo = c.maxAgentes;
    delete c.maxAgentes;
    c.versaoConfig = CONFIG_VERSAO;
    migrou = temAntigo;
  }
  if (!limiteOk(c.limitePadrao)) c.limitePadrao = LIMITE_PADRAO_PROJETO;
  const lim = {};
  for (const [pid, v] of Object.entries(c.limitesPorProjeto && typeof c.limitesPorProjeto === 'object' ? c.limitesPorProjeto : {})) if (limiteOk(v)) lim[pid] = Number(v);
  c.limitesPorProjeto = lim;
  if (!limiteOk(c.maxTestesSemInterface)) c.maxTestesSemInterface = CONFIG_PADRAO.maxTestesSemInterface;
  return { config: c, migrou };
}
const configDe = (estado) => migrarConfig(estado?.config).config;
const limiteDoProjeto = (estado, projectId) => { const c = configDe(estado); return c.limitesPorProjeto[projectId] ?? c.limitePadrao; };
const agentesAtivos = (estado, projectId) => estado.tarefas.filter(t => t.projectId === projectId && TAREFA_COM_AGENTE.includes(t.estado)).length;
function vagaNoProjeto(estado, projectId) {
  const ativos = agentesAtivos(estado, projectId), limite = limiteDoProjeto(estado, projectId);
  return { ativos, limite, livre: ativos < limite };
}
// valor null/'' volta ao padrão
function definirLimiteProjeto(estado, projectId, valor, { agora = agoraIso() } = {}) {
  if (!projectId) throw new ErroFila('Projeto não informado.');
  const c = configDe(estado);
  const antes = limiteDoProjeto(estado, projectId);
  const lim = { ...c.limitesPorProjeto };
  if (valor == null || valor === '') delete lim[projectId];
  else lim[projectId] = validarLimite(valor);
  const novo = { ...estado, config: { ...c, limitesPorProjeto: lim } };
  const depois = limiteDoProjeto(novo, projectId);
  return { estado: novo, limite: depois, evento: { em: agora, tipo: 'limite', projectId, de: antes, para: depois, padrao: !(projectId in lim) } };
}
const MAX_HISTORICO = 200;

class ErroFila extends Error {
  constructor(msg, codigo = 'invalido') { super(msg); this.codigo = codigo; }
}

const agoraIso = () => new Date().toISOString();
const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function novoEstado() {
  return { versao: 1, proximoNumero: 1, pausada: false, config: { ...CONFIG_PADRAO, limitesPorProjeto: {} }, tarefas: [], execucoes: [], testesPorProjeto: {}, agentesPorProjeto: {} };
}

const acharTarefa = (estado, id) => estado.tarefas.find(t => t.id === id) || null;
const acharExecucao = (estado, id) => estado.execucoes.find(e => e.id === id) || null;
function exigirTarefa(estado, id) {
  const t = acharTarefa(estado, id);
  if (!t) throw new ErroFila(`Tarefa ${id} não encontrada.`, 'nao_encontrada');
  return t;
}
const rotulo = (t) => `#${t.numero}`;

function trocarTarefa(estado, nova) {
  return { ...estado, tarefas: estado.tarefas.map(t => (t.id === nova.id ? nova : t)) };
}
function trocarExecucao(estado, nova) {
  return { ...estado, execucoes: estado.execucoes.map(e => (e.id === nova.id ? nova : e)) };
}
function comHistorico(t, item) {
  const historico = [...(t.historico || []), item];
  return historico.length > MAX_HISTORICO ? historico.slice(-MAX_HISTORICO) : historico;
}

// ------------------------------------------------------------ tarefas
function criarTarefa(estado, dados, { agora = agoraIso(), id = novoId() } = {}) {
  const titulo = String(dados.titulo || '').trim();
  const prompt = String(dados.prompt || '');
  if (!dados.projectId) throw new ErroFila('Escolha o projeto da tarefa.');
  if (!prompt.trim()) throw new ErroFila('O texto da tarefa está vazio.');
  const numero = estado.proximoNumero || 1;
  const enfileirar = dados.enfileirar !== false;
  const tarefa = {
    id, numero,
    projectId: dados.projectId,
    promptId: dados.promptId || null,
    titulo: titulo || `Tarefa #${numero}`,
    prompt,
    agente: dados.agente === 'codex' ? 'codex' : 'claude',
    modelo: dados.modelo || '', esforco: dados.esforco || '',
    base: String(dados.base || '').trim() || 'HEAD',
    dependeDe: [],
    efeitosExternos: !!dados.efeitosExternos,
    semTestesObrigatorios: false,
    estado: enfileirar ? 'na_fila' : 'rascunho',
    coluna: String(dados.coluna || COLUNA_ENTRADA), // lista do quadro: 'entrada' ou o id de um agente
    agenteColuna: null,  // o agente do quadro que roda (ou rodou por último) neste cartão
    trabalhos: [],       // [{ agenteId, nome, em }] agentes do quadro chamados neste cartão
    motivo: '',
    criadaEm: agora, atualizadaEm: agora,
    worktree: null,      // { pasta, branch, baseSha, baseRef, criadaEm }
    sessao: null,        // { ptyId, pid } da sessão do agente
    rodadaTestes: 0,
    conflitos: [],       // [{ arquivo, com, simulacao }]
    decisoes: [],        // [{ id, tipo, texto, opcoes, criadaEm, escolha, resolvidaEm }]
    avisos: [],
    aprovacao: null,     // { em, impressao }
    historico: [{ em: agora, de: null, para: enfileirar ? 'na_fila' : 'rascunho', motivo: 'criada' }],
  };
  let novo = { ...estado, proximoNumero: numero + 1, tarefas: [...estado.tarefas, tarefa] };
  if (dados.dependeDe?.length) novo = definirDependencias(novo, id, dados.dependeDe, { agora }).estado;
  const final = acharTarefa(novo, id);
  return { estado: novo, tarefa: final, evento: { em: agora, tipo: 'tarefa', id, numero, de: null, para: final.estado, motivo: 'criada' } };
}

// muda campos que não são de estado (título, texto, agente…); só antes de começar
const EDITAVEIS = ['titulo', 'prompt', 'agente', 'modelo', 'esforco', 'base', 'efeitosExternos'];
function editarTarefa(estado, id, campos, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  if (!['rascunho', 'na_fila', 'bloqueada', 'conflito'].includes(t.estado) || t.worktree) {
    throw new ErroFila(`A tarefa ${rotulo(t)} já começou: o texto e o agente não mudam mais.`, 'estado');
  }
  const nova = { ...t, atualizadaEm: agora };
  for (const k of EDITAVEIS) if (k in campos) nova[k] = k === 'efeitosExternos' ? !!campos[k] : String(campos[k] ?? '');
  if (!nova.prompt.trim()) throw new ErroFila('O texto da tarefa está vazio.');
  if (!nova.titulo.trim()) nova.titulo = `Tarefa #${t.numero}`;
  if (nova.agente !== 'codex') nova.agente = 'claude';
  if (!nova.base.trim()) nova.base = 'HEAD';
  return { estado: trocarTarefa(estado, nova), tarefa: nova, evento: { em: agora, tipo: 'tarefa', id, numero: t.numero, acao: 'editada' } };
}

// ciclo: seguir as dependências a partir de "id" volta para "id"?
function temCiclo(estado, id, deps) {
  const grafo = new Map(estado.tarefas.map(t => [t.id, t.dependeDe || []]));
  grafo.set(id, deps);
  const visto = new Set();
  const pilha = [...deps];
  while (pilha.length) {
    const x = pilha.pop();
    if (x === id) return true;
    if (visto.has(x)) continue;
    visto.add(x);
    pilha.push(...(grafo.get(x) || []));
  }
  return false;
}

function definirDependencias(estado, id, deps, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  const lista = [...new Set((deps || []).filter(Boolean))];
  for (const d of lista) {
    if (d === id) throw new ErroFila('Uma tarefa não pode depender dela mesma.');
    const dt = acharTarefa(estado, d);
    if (!dt) throw new ErroFila(`A tarefa ${d} não existe.`);
    if (dt.projectId !== t.projectId) throw new ErroFila(`A tarefa ${rotulo(dt)} é de outro projeto.`);
  }
  if (temCiclo(estado, id, lista)) throw new ErroFila('Essas dependências formam um ciclo (uma tarefa acabaria esperando por ela mesma).');
  const nova = { ...t, dependeDe: lista, atualizadaEm: agora };
  return { estado: trocarTarefa(estado, nova), tarefa: nova, evento: { em: agora, tipo: 'tarefa', id, numero: t.numero, acao: 'dependencias', dependeDe: lista } };
}

// { prontas, pendentes: [tarefas], problemas: [{ tarefa|id, motivo }] }
function situacaoDependencias(estado, tarefa) {
  const r = { prontas: true, pendentes: [], problemas: [] };
  for (const d of tarefa.dependeDe || []) {
    const dt = acharTarefa(estado, d);
    if (!dt) { r.problemas.push({ id: d, motivo: 'a tarefa da qual esta depende não existe mais' }); continue; }
    if (dt.estado === 'concluida') continue;
    if (dt.estado === 'cancelada') r.problemas.push({ id: d, motivo: `a tarefa ${rotulo(dt)} da qual esta depende foi cancelada` });
    else r.pendentes.push(dt);
  }
  r.prontas = !r.pendentes.length && !r.problemas.length;
  return r;
}

const decisoesPendentes = (t) => (t.decisoes || []).filter(d => !d.resolvidaEm);

// ctx: { agora, motivo, confirmado, aprovado, impressaoAtual, testesObrigatorios, patch }
function transicionar(estado, id, para, ctx = {}) {
  const t = exigirTarefa(estado, id);
  const agora = ctx.agora || agoraIso();
  if (!TAREFA[para]) throw new ErroFila(`Estado desconhecido: ${para}`);
  if (t.estado === para && !ctx.patch) return { estado, tarefa: t, evento: null };
  if (t.estado !== para && !(TAREFA_TRANSICOES[t.estado] || []).includes(para)) {
    throw new ErroFila(`A tarefa ${rotulo(t)} está em “${TAREFA[t.estado]}” e não pode ir para “${TAREFA[para]}”.`, 'transicao');
  }
  if (TAREFA_REPETIR.includes(t.estado) && PARA_TRABALHAR.includes(para) && ctx.confirmado !== true) {
    throw new ErroFila(`Repetir a tarefa ${rotulo(t)} precisa da sua confirmação.`, 'confirmacao');
  }
  if (para === 'preparando' && t.efeitosExternos && ctx.confirmado !== true) {
    throw new ErroFila(`A tarefa ${rotulo(t)} tem efeitos externos: confirme antes de cada execução.`, 'confirmacao');
  }
  if (para === 'concluida') {
    const av = avaliarConclusao(estado, t, ctx);
    if (!av.pode) throw new ErroFila(`Ainda não dá para concluir ${rotulo(t)}: ${av.motivos.join('; ')}.`, 'conclusao');
  }
  const nova = { ...t, ...(ctx.patch || {}), estado: para, motivo: ctx.motivo || '', atualizadaEm: agora };
  if (t.estado !== para) nova.historico = comHistorico(t, { em: agora, de: t.estado, para, motivo: ctx.motivo || '' });
  if (para === 'testando' && t.estado !== 'testando') nova.rodadaTestes = (t.rodadaTestes || 0) + 1;
  if (para === 'concluida') nova.aprovacao = { em: agora, impressao: ctx.impressaoAtual };
  let novo = trocarTarefa(estado, nova);
  // cancelar leva junto os testes que ainda nem começaram
  if (para === 'cancelada') {
    novo = { ...novo, execucoes: novo.execucoes.map(e => (e.tarefaId === id && ['na_fila', 'aguardando_liberacao'].includes(e.estado)
      ? { ...e, estado: 'cancelada', motivo: 'tarefa cancelada', fimEm: agora } : e)) };
  }
  return { estado: novo, tarefa: nova, evento: { em: agora, tipo: 'tarefa', id, numero: t.numero, de: t.estado, para, motivo: ctx.motivo || '' } };
}

function atualizarTarefa(estado, id, patch, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  const nova = { ...t, ...patch, atualizadaEm: agora };
  return { estado: trocarTarefa(estado, nova), tarefa: nova };
}

// ------------------------------------------------------------ decisões humanas
function pedirDecisao(estado, id, { tipo, texto, opcoes }, { agora = agoraIso(), decisaoId = novoId() } = {}) {
  const t = exigirTarefa(estado, id);
  // a mesma pergunta ainda aberta não repete
  const aberta = decisoesPendentes(t).find(d => d.tipo === tipo && d.texto === texto);
  if (aberta) return { estado, tarefa: t, decisao: aberta, evento: null };
  const decisao = { id: decisaoId, tipo, texto, opcoes: opcoes || [], criadaEm: agora, escolha: null, resolvidaEm: null };
  const nova = { ...t, decisoes: [...(t.decisoes || []), decisao], atualizadaEm: agora };
  return { estado: trocarTarefa(estado, nova), tarefa: nova, decisao, evento: { em: agora, tipo: 'decisao', id, numero: t.numero, decisao: decisao.id, texto } };
}

function resolverDecisao(estado, id, decisaoId, escolha, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  const d = (t.decisoes || []).find(x => x.id === decisaoId);
  if (!d) throw new ErroFila('Decisão não encontrada.');
  if (d.resolvidaEm) throw new ErroFila('Essa decisão já foi tomada.');
  if (d.opcoes.length && !d.opcoes.some(o => o.id === escolha)) throw new ErroFila('Opção inválida.');
  const nova = { ...t, atualizadaEm: agora, decisoes: t.decisoes.map(x => (x.id === decisaoId ? { ...x, escolha, resolvidaEm: agora } : x)) };
  return { estado: trocarTarefa(estado, nova), tarefa: nova, evento: { em: agora, tipo: 'decisao', id, numero: t.numero, decisao: decisaoId, escolha } };
}
// a última escolha feita para um tipo de decisão (ex.: 'dependencias' → 'comecar_sem')
const escolhaFeita = (t, tipo) => [...(t.decisoes || [])].reverse().find(d => d.tipo === tipo && d.resolvidaEm)?.escolha || null;

// ------------------------------------------------------------ testes
function normalizarTeste(x, i = 0) {
  const nome = String(x?.nome || '').trim();
  const comando = String(x?.comando || '').trim();
  if (!nome) throw new ErroFila(`Teste ${i + 1}: falta o nome.`);
  if (!comando) throw new ErroFila(`Teste “${nome}”: falta o comando.`);
  const tipo = TIPOS_TESTE.includes(x.tipo) ? x.tipo : 'sem-interface';
  const timeoutMin = Math.max(1, Math.min(240, Number(x.timeoutMin) || 15));
  const bloqueios = [...new Set((Array.isArray(x.bloqueios) ? x.bloqueios : String(x.bloqueios || '').split(','))
    .map(s => String(s).trim()).filter(Boolean))];
  if (bloqueios.some(b => /^desktop:/i.test(b))) throw new ErroFila(`Teste “${nome}”: o bloqueio da área de trabalho é automático nos testes de interface.`);
  return { id: x.id || novoId(), nome, comando, tipo, obrigatorio: x.obrigatorio !== false, timeoutMin, bloqueios };
}

function definirTestes(estado, projectId, lista) {
  const testes = (lista || []).map(normalizarTeste);
  const nomes = new Set();
  for (const t of testes) {
    if (nomes.has(t.nome.toLowerCase())) throw new ErroFila(`Há dois testes chamados “${t.nome}”.`);
    nomes.add(t.nome.toLowerCase());
  }
  return { ...estado, testesPorProjeto: { ...(estado.testesPorProjeto || {}), [projectId]: testes } };
}
const testesDoProjeto = (estado, projectId) => (estado.testesPorProjeto || {})[projectId] || [];

// uma execução de teste, ligada à rodada de testes da tarefa e à impressão digital dos arquivos
function criarExecucao(estado, dados, { agora = agoraIso(), id = novoId() } = {}) {
  const t = exigirTarefa(estado, dados.tarefaId);
  const teste = dados.teste;
  const ui = teste.tipo === 'interface';
  const ex = {
    id, tarefaId: t.id, projectId: t.projectId, rodada: t.rodadaTestes,
    testeId: teste.id, nome: teste.nome, comando: teste.comando, tipo: teste.tipo, obrigatorio: teste.obrigatorio,
    timeoutMin: teste.timeoutMin, bloqueios: teste.bloqueios || [],
    ambiente: dados.ambiente || 'local',
    impressao: dados.impressao || null, impressaoFim: null,
    estado: ui ? 'aguardando_liberacao' : 'na_fila',
    motivo: '', criadaEm: agora, inicioEm: null, fimEm: null, codigo: null,
    sessao: null, log: null,
  };
  return { estado: { ...estado, execucoes: [...estado.execucoes, ex] }, execucao: ex,
    evento: { em: agora, tipo: 'execucao', id, tarefa: t.numero, nome: ex.nome, para: ex.estado } };
}

function transicionarExecucao(estado, id, para, ctx = {}) {
  const e = acharExecucao(estado, id);
  if (!e) throw new ErroFila('Execução de teste não encontrada.', 'nao_encontrada');
  const agora = ctx.agora || agoraIso();
  if (!(EXECUCAO_TRANSICOES[e.estado] || []).includes(para)) {
    throw new ErroFila(`O teste “${e.nome}” está em “${EXECUCAO[e.estado]}” e não pode ir para “${EXECUCAO[para] || para}”.`, 'transicao');
  }
  if (e.estado === 'aguardando_liberacao' && para === 'na_fila' && ctx.confirmado !== true) {
    throw new ErroFila('Testes de interface usam mouse e teclado: libere a área de trabalho antes.', 'confirmacao');
  }
  const nova = { ...e, ...(ctx.patch || {}), estado: para, motivo: ctx.motivo || '' };
  if (para === 'executando') nova.inicioEm = agora;
  if (EXECUCAO_FINAL.includes(para)) nova.fimEm = agora;
  return { estado: trocarExecucao(estado, nova), execucao: nova,
    evento: { em: agora, tipo: 'execucao', id, nome: e.nome, de: e.estado, para, motivo: ctx.motivo || '' } };
}
function atualizarExecucao(estado, id, patch) {
  const e = acharExecucao(estado, id);
  if (!e) throw new ErroFila('Execução de teste não encontrada.', 'nao_encontrada');
  const nova = { ...e, ...patch };
  return { estado: trocarExecucao(estado, nova), execucao: nova };
}

const ultimaExecucao = (estado, tarefaId, testeId) => {
  let best = null;
  for (const e of estado.execucoes) if (e.tarefaId === tarefaId && e.testeId === testeId && (!best || e.criadaEm >= best.criadaEm)) best = e;
  return best;
};

// a execução vale para "impressao"? (rodou nesse estado dos arquivos e nada mudou enquanto rodava)
const execucaoVale = (e, impressao) => !!impressao && e.impressao === impressao && (e.impressaoFim == null || e.impressaoFim === e.impressao);

// [{ teste, execucao, situacao: 'passou'|'falhou'|'pendente'|'desatualizado'|'nao_rodou' }]
function resumoTestes(estado, tarefa, { testesObrigatorios, impressaoAtual } = {}) {
  const testes = testesObrigatorios || testesDoProjeto(estado, tarefa.projectId).filter(t => t.obrigatorio);
  return testes.map(teste => {
    const e = ultimaExecucao(estado, tarefa.id, teste.id);
    let situacao;
    if (!e) situacao = 'nao_rodou';
    else if (!EXECUCAO_FINAL.includes(e.estado)) situacao = 'pendente';
    else if (e.estado !== 'passou') situacao = 'falhou';
    else situacao = execucaoVale(e, impressaoAtual) ? 'passou' : 'desatualizado';
    return { teste, execucao: e, situacao };
  });
}

// { pode, motivos[] } — o "Concluir" só existe quando isto diz que pode
function avaliarConclusao(estado, tarefa, { testesObrigatorios, impressaoAtual, aprovado } = {}) {
  const motivos = [];
  if (tarefa.estado !== 'aguardando_revisao') motivos.push(`a tarefa está em “${TAREFA[tarefa.estado]}”, precisa estar aguardando revisão`);
  if (!impressaoAtual) motivos.push('não deu para conferir o estado atual dos arquivos da worktree');
  const testes = testesObrigatorios || testesDoProjeto(estado, tarefa.projectId).filter(t => t.obrigatorio);
  if (!testes.length && !tarefa.semTestesObrigatorios) motivos.push('o projeto não tem testes obrigatórios: confirme na revisão que esta tarefa não precisa de testes');
  if (impressaoAtual) {
    for (const r of resumoTestes(estado, tarefa, { testesObrigatorios: testes, impressaoAtual })) {
      const n = `“${r.teste.nome}”`;
      if (r.situacao === 'nao_rodou') motivos.push(`${n} ainda não rodou`);
      else if (r.situacao === 'pendente') motivos.push(`${n} ainda está rodando ou na fila`);
      else if (r.situacao === 'falhou') motivos.push(`${n}: ${EXECUCAO[r.execucao.estado].toLowerCase()}`);
      else if (r.situacao === 'desatualizado') motivos.push(`${n} passou numa versão anterior dos arquivos; rode de novo`);
    }
  }
  if (decisoesPendentes(tarefa).length) motivos.push('há decisões suas pendentes');
  if ((tarefa.conflitos || []).some(c => c.simulacao === 'conflita' && !c.aceito)) motivos.push('há conflitos de arquivos sem decisão');
  if (aprovado !== true) motivos.push('falta a sua aprovação na revisão');
  return { pode: !motivos.length, motivos };
}

// ------------------------------------------------------------ o que fazer agora
// Devolve ações; quem executa aplica e chama de novo até não sobrar nenhuma.
//   { tipo: 'bloquear'|'desbloquear', tarefaId, motivo }
//   { tipo: 'pedir_decisao', tarefaId, motivo }               dependência cancelada ou sumiu
//   { tipo: 'pedir_confirmacao', tarefaId }                    efeitos externos: só começa com um "sim"
//   { tipo: 'iniciar_tarefa', tarefaId }
//   { tipo: 'iniciar_execucao', execucaoId, bloqueios: [] }    bloqueios a adquirir antes
//   { tipo: 'parar_execucao', execucaoId, motivo }             a tarefa foi parada/cancelada
//   { tipo: 'fim_testes', tarefaId, passou }
// bloqueiosOcupados: bloqueios que alguém de fora do app está segurando.
function planejar(estado, { bloqueiosOcupados = [] } = {}) {
  const cfg = configDe(estado);
  const acoes = [];
  const ordem = [...estado.tarefas].sort((a, b) => a.numero - b.numero);

  // testes de tarefas que pararam ou foram canceladas: parar também
  for (const e of estado.execucoes) {
    if (e.estado !== 'executando') continue;
    const t = acharTarefa(estado, e.tarefaId);
    if (!t || ['parada', 'cancelada'].includes(t.estado)) acoes.push({ tipo: 'parar_execucao', execucaoId: e.id, motivo: t ? `tarefa ${TAREFA[t.estado].toLowerCase()}` : 'tarefa não existe mais' });
  }

  // fim de uma rodada de testes
  for (const t of ordem) {
    if (t.estado !== 'testando') continue;
    const daRodada = estado.execucoes.filter(e => e.tarefaId === t.id && e.rodada === t.rodadaTestes);
    if (!daRodada.length || daRodada.some(e => !EXECUCAO_FINAL.includes(e.estado))) continue;
    const obrig = daRodada.filter(e => e.obrigatorio);
    acoes.push({ tipo: 'fim_testes', tarefaId: t.id, passou: obrig.every(e => e.estado === 'passou') });
  }

  if (!estado.pausada) {
    // cada projeto com o seu limite; quem já roda nunca é parado (reduzir só segura as próximas)
    const comAgente = new Map();
    for (const t of estado.tarefas) if (TAREFA_COM_AGENTE.includes(t.estado)) comAgente.set(t.projectId, (comAgente.get(t.projectId) || 0) + 1);
    const limite = (pid) => cfg.limitesPorProjeto[pid] ?? cfg.limitePadrao;
    for (const t of ordem) {
      if (!['na_fila', 'bloqueada'].includes(t.estado)) continue;
      const dep = situacaoDependencias(estado, t);
      if (dep.problemas.length) { acoes.push({ tipo: 'pedir_decisao', tarefaId: t.id, motivo: dep.problemas.map(p => p.motivo).join('; ') }); continue; }
      if (!dep.prontas) {
        if (t.estado === 'na_fila') acoes.push({ tipo: 'bloquear', tarefaId: t.id, motivo: 'esperando ' + dep.pendentes.map(rotulo).join(', ') });
        continue;
      }
      if (t.estado === 'bloqueada') { acoes.push({ tipo: 'desbloquear', tarefaId: t.id, motivo: 'dependências concluídas' }); continue; }
      if ((comAgente.get(t.projectId) || 0) >= limite(t.projectId)) continue;
      if (t.efeitosExternos) { acoes.push({ tipo: 'pedir_confirmacao', tarefaId: t.id }); continue; }
      acoes.push({ tipo: 'iniciar_tarefa', tarefaId: t.id });
      comAgente.set(t.projectId, (comAgente.get(t.projectId) || 0) + 1);
    }

    const rodando = estado.execucoes.filter(e => e.estado === 'executando');
    const emUso = new Set(bloqueiosOcupados);
    for (const e of rodando) for (const b of bloqueiosDe(e)) emUso.add(b);
    let semInterface = rodando.filter(e => e.tipo !== 'interface').length;
    const fila = estado.execucoes.filter(e => e.estado === 'na_fila').sort((a, b) => (a.criadaEm < b.criadaEm ? -1 : a.criadaEm > b.criadaEm ? 1 : 0));
    for (const e of fila) {
      const t = acharTarefa(estado, e.tarefaId);
      if (!t || t.estado !== 'testando') continue;
      const precisa = bloqueiosDe(e);
      if (precisa.some(b => emUso.has(b))) continue;
      if (e.tipo !== 'interface' && semInterface >= cfg.maxTestesSemInterface) continue;
      acoes.push({ tipo: 'iniciar_execucao', execucaoId: e.id, bloqueios: precisa });
      for (const b of precisa) emUso.add(b);
      if (e.tipo !== 'interface') semInterface++;
    }
  }
  return acoes;
}
// testes de interface seguram a área de trabalho do ambiente: um por vez em cada ambiente
const bloqueiosDe = (e) => [...(e.bloqueios || []), ...(e.tipo === 'interface' ? [`desktop:${e.ambiente || 'local'}`] : [])];

// ------------------------------------------------------------ recuperar depois de reiniciar
// sessoes: o que o processo dos terminais (pty-host) tem agora: [{ id, alive, code, meta }].
// Só vale a sessão que é da mesma tarefa/execução: o número da sessão recomeça do 1 quando
// o processo dos terminais reinicia. Nada é repetido: o que perdeu o processo vira "Interrompida".
function reconciliar(estado, sessoes, { agora = agoraIso() } = {}) {
  const eventos = [];
  const achar = (ref, chave, valor) => (ref ? (sessoes || []).find(s => s.id === ref.ptyId && s.meta && s.meta[chave] === valor) : null) || null;
  let novo = estado;
  const aplicar = (r) => { novo = r.estado; if (r.evento) eventos.push(r.evento); };

  for (const e of estado.execucoes) {
    if (e.estado !== 'executando') continue;
    const s = achar(e.sessao, 'execId', e.id);
    if (s && s.alive) continue;
    if (s && Number.isInteger(s.code)) {
      aplicar(transicionarExecucao(novo, e.id, s.code === 0 ? 'passou' : 'falhou',
        { agora, motivo: `terminou com o app fechado (código ${s.code})`, patch: { codigo: s.code } }));
    } else {
      aplicar(transicionarExecucao(novo, e.id, 'interrompida', { agora, motivo: 'o processo do teste não existe mais (app ou terminais reiniciados)' }));
    }
  }

  for (const t of estado.tarefas) {
    if (t.estado === 'preparando') {
      aplicar(transicionar(novo, t.id, 'interrompida', { agora, motivo: 'a preparação da worktree foi interrompida; confira a pasta antes de repetir' }));
    } else if (t.estado === 'agente' || t.estado === 'esperando_voce') {
      const s = achar(t.sessao, 'taskId', t.id);
      if (s && s.alive) continue;
      aplicar(transicionar(novo, t.id, 'interrompida', { agora,
        motivo: s ? `a sessão do agente terminou com o app fechado (código ${s.code})` : 'a sessão do agente não existe mais (app ou terminais reiniciados)' }));
    } else if (t.estado === 'testando') {
      const daRodada = novo.execucoes.filter(e => e.tarefaId === t.id && e.rodada === t.rodadaTestes);
      const vivas = daRodada.some(e => !EXECUCAO_FINAL.includes(e.estado));
      if (!vivas && daRodada.some(e => e.estado === 'interrompida')) {
        aplicar(transicionar(novo, t.id, 'interrompida', { agora, motivo: 'testes interrompidos pelo reinício' }));
      }
    }
  }
  return { estado: novo, eventos };
}

// ------------------------------------------------------------ quadro: agentes por projeto
// Cada projeto tem as suas listas; cada lista é um agente (nome, ferramenta, modelo, instruções de
// comportamento, se pode alterar arquivos). A primeira lista ("Entrada") e a última ("Concluído") são
// fixas. O cartão é uma tarefa da fila: chamar o agente da lista abre a sessão na worktree do cartão,
// então vários agentes trabalham um depois do outro na mesma pasta. Concluir continua sendo pela revisão.
const COLUNA_ENTRADA = 'entrada';
const COLUNA_CONCLUIDO = 'concluido';
const CORES_AGENTE = ['laranja', 'azul', 'verde', 'roxo', 'amarelo', 'vermelho', 'cinza'];
const MAX_AGENTES_PROJETO = 12;
// estados em que algo do app está trabalhando no cartão: não dá para mover nem chamar outro agente
const TAREFA_OCUPADA = ['preparando', 'agente', 'esperando_voce', 'testando'];
// estados em que o cartão já tem worktree e o agente da lista pode abrir de novo nela
const TAREFA_CHAMAR_DE_NOVO = ['parada', 'interrompida', 'erro', 'agente_terminou', 'testes_falharam', 'aguardando_revisao'];

function normalizarAgente(x, i = 0) {
  const nome = String(x?.nome || '').trim().slice(0, 40);
  if (!nome) throw new ErroFila(`Agente ${i + 1}: falta o nome.`);
  if ([COLUNA_ENTRADA, COLUNA_CONCLUIDO].includes(String(x.id || ''))) throw new ErroFila(`Agente “${nome}”: identificador reservado.`);
  return {
    id: String(x.id || '').trim() || novoId(),
    nome,
    icone: Array.from(String(x.icone || '').trim()).slice(0, 2).join('') || '🤖',
    cor: CORES_AGENTE.includes(x.cor) ? x.cor : CORES_AGENTE[i % CORES_AGENTE.length],
    ferramenta: x.ferramenta === 'codex' ? 'codex' : 'claude',
    modelo: String(x.modelo || ''), esforco: String(x.esforco || ''),
    instrucoes: String(x.instrucoes || '').trim().slice(0, 20000),
    podeEditar: x.podeEditar !== false,
    autoIniciar: !!x.autoIniciar,
  };
}

const agentesDoProjeto = (estado, projectId) => (estado.agentesPorProjeto || {})[projectId] || [];
const acharAgente = (estado, projectId, id) => agentesDoProjeto(estado, projectId).find(a => a.id === id) || null;

function definirAgentes(estado, projectId, lista) {
  if (!projectId) throw new ErroFila('Projeto não informado.');
  const agentes = (lista || []).map(normalizarAgente);
  if (agentes.length > MAX_AGENTES_PROJETO) throw new ErroFila(`No máximo ${MAX_AGENTES_PROJETO} agentes por projeto.`);
  const nomes = new Set(), ids = new Set();
  for (const a of agentes) {
    if (nomes.has(a.nome.toLowerCase())) throw new ErroFila(`Há dois agentes chamados “${a.nome}”.`);
    if (ids.has(a.id)) throw new ErroFila('Dois agentes com o mesmo identificador.');
    nomes.add(a.nome.toLowerCase()); ids.add(a.id);
  }
  // tirar um agente com cartão trabalhando deixaria a sessão sem lista
  for (const antigo of agentesDoProjeto(estado, projectId)) {
    if (ids.has(antigo.id)) continue;
    const ocupado = estado.tarefas.find(t => t.projectId === projectId && t.coluna === antigo.id && (TAREFA_OCUPADA.includes(t.estado) || ['na_fila', 'bloqueada'].includes(t.estado)));
    if (ocupado) throw new ErroFila(`O agente “${antigo.nome}” está com o cartão ${rotulo(ocupado)} em andamento: pare ou tire da fila antes de removê-lo.`);
  }
  return { ...estado, agentesPorProjeto: { ...(estado.agentesPorProjeto || {}), [projectId]: agentes } };
}

// a lista em que o cartão aparece: concluído vai para "Concluído"; agente removido volta para "Entrada"
function colunaDe(estado, t) {
  if (t.estado === 'concluida') return COLUNA_CONCLUIDO;
  if (t.coluna && t.coluna !== COLUNA_ENTRADA && acharAgente(estado, t.projectId, t.coluna)) return t.coluna;
  return COLUNA_ENTRADA;
}
function nomeColuna(estado, projectId, coluna) {
  if (coluna === COLUNA_ENTRADA) return 'Entrada';
  if (coluna === COLUNA_CONCLUIDO) return 'Concluído';
  return acharAgente(estado, projectId, coluna)?.nome || 'lista removida';
}

function moverTarefa(estado, id, coluna, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  if (TAREFA_FINAL.includes(t.estado)) throw new ErroFila(`O cartão ${rotulo(t)} já está ${TAREFA[t.estado].toLowerCase()}.`, 'estado');
  if (coluna === COLUNA_CONCLUIDO) throw new ErroFila('Para concluir, abra a revisão do cartão: só vai para “Concluído” com os testes e a sua aprovação.', 'conclusao');
  if (coluna !== COLUNA_ENTRADA && !acharAgente(estado, t.projectId, coluna)) throw new ErroFila('Essa lista não existe neste projeto.', 'nao_encontrada');
  if (TAREFA_OCUPADA.includes(t.estado)) throw new ErroFila(`Tem um agente ou teste trabalhando no cartão ${rotulo(t)}: pare antes de mover.`, 'estado');
  if (['na_fila', 'bloqueada'].includes(t.estado)) throw new ErroFila(`O cartão ${rotulo(t)} está na fila para rodar: tire da fila antes de mover.`, 'estado');
  const de = colunaDe(estado, t);
  if (de === coluna) return { estado, tarefa: t, evento: null };
  const nova = { ...t, coluna, atualizadaEm: agora };
  const acao = `movido: ${nomeColuna(estado, t.projectId, de)} → ${nomeColuna(estado, t.projectId, coluna)}`;
  return { estado: trocarTarefa(estado, nova), tarefa: nova, evento: { em: agora, tipo: 'tarefa', id, numero: t.numero, acao } };
}

// o agente da lista vai trabalhar no cartão: ferramenta, modelo e esforço passam a ser os dele
function chamarAgente(estado, id, { agora = agoraIso() } = {}) {
  const t = exigirTarefa(estado, id);
  const coluna = colunaDe(estado, t);
  const ag = acharAgente(estado, t.projectId, coluna);
  if (!ag) throw new ErroFila('Ponha o cartão na lista de um agente para chamá-lo.', 'estado');
  if (TAREFA_FINAL.includes(t.estado)) throw new ErroFila(`O cartão ${rotulo(t)} já está ${TAREFA[t.estado].toLowerCase()}.`, 'estado');
  if (TAREFA_OCUPADA.includes(t.estado)) throw new ErroFila(`Já tem um agente ou teste trabalhando no cartão ${rotulo(t)}.`, 'estado');
  if (['na_fila', 'bloqueada'].includes(t.estado)) throw new ErroFila(`O cartão ${rotulo(t)} já está na fila.`, 'estado');
  if (t.estado === 'conflito') throw new ErroFila(`O cartão ${rotulo(t)} tem uma decisão sua pendente.`, 'estado');
  const trabalhos = [...(t.trabalhos || []), { agenteId: ag.id, nome: ag.nome, em: agora }].slice(-50);
  const nova = { ...t, coluna: ag.id, agenteColuna: ag.id, agente: ag.ferramenta, modelo: ag.modelo, esforco: ag.esforco, trabalhos, atualizadaEm: agora };
  return { estado: trocarTarefa(estado, nova), tarefa: nova, agente: ag,
    evento: { em: agora, tipo: 'tarefa', id, numero: t.numero, acao: `agente “${ag.nome}” chamado` } };
}

// ------------------------------------------------------------ quadro: prompts ativos → Entrada
// Leva de uma vez para o quadro os prompts ativos (status diferente de "usado") de um projeto.
// - cada cartão nasce na "Entrada" como rascunho: nenhum agente começa sozinho; você revisa as
//   dependências e chama quando quiser;
// - o texto do cartão é o do prompt, sem mudar nada; o prompt em si (texto e status) não é tocado;
// - não repete: prompt que já tem cartão no projeto (pelo id do prompt ou pelo mesmo texto) fica de
//   fora, e dois prompts iguais no mesmo envio viram um cartão só. Cartões cancelados não contam.
// Entrada: [{ id, projectId, title, body, status, agent, model, effort }] (os campos do prompt no app).
const MAX_PROMPTS_ENVIO = 500;
const chaveTexto = (s) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
const resumoCartao = (estado, t) => ({ id: t.id, numero: t.numero, titulo: t.titulo, estado: t.estado, coluna: colunaDe(estado, t) });

function previaPromptsParaQuadro(estado, projectId, prompts) {
  if (!projectId) throw new ErroFila('Projeto não informado.');
  if (!Array.isArray(prompts)) throw new ErroFila('A lista de prompts é inválida.');
  if (prompts.length > MAX_PROMPTS_ENVIO) throw new ErroFila(`No máximo ${MAX_PROMPTS_ENVIO} prompts de uma vez.`);
  const porPrompt = new Map(), porTexto = new Map();
  for (const t of estado.tarefas) {
    if (t.projectId !== projectId || t.estado === 'cancelada') continue;
    if (t.promptId && !porPrompt.has(t.promptId)) porPrompt.set(t.promptId, t);
    const k = chaveTexto(t.prompt);
    if (k && !porTexto.has(k)) porTexto.set(k, t);
  }
  const novos = [], repetidos = [], ignorados = [];
  const noEnvio = new Map(), idsNoEnvio = new Map(); // texto / id -> prompt já escolhido neste envio
  for (const x of prompts) {
    const p = {
      id: String(x?.id || ''),
      titulo: String(x?.title || '').trim(),
      texto: String(x?.body ?? ''),
      status: String(x?.status || ''),
      agente: x?.agent === 'codex' ? 'codex' : 'claude',
      modelo: String(x?.model || ''), esforco: String(x?.effort || ''),
    };
    const k = chaveTexto(p.texto);
    if (x?.projectId && x.projectId !== projectId) { ignorados.push({ prompt: p, motivo: 'é de outro projeto' }); continue; }
    if (p.status === 'usado') { ignorados.push({ prompt: p, motivo: 'já foi usado' }); continue; }
    if (!k) { ignorados.push({ prompt: p, motivo: 'o texto está vazio' }); continue; }
    const t = (p.id && porPrompt.get(p.id)) || porTexto.get(k);
    if (t) { repetidos.push({ prompt: p, cartao: resumoCartao(estado, t), motivo: p.id && t.promptId === p.id ? 'já tem cartão' : 'já tem cartão com o mesmo texto' }); continue; }
    const igual = (p.id && idsNoEnvio.get(p.id)) || noEnvio.get(k);
    if (igual) {
      const motivo = p.id && igual.id === p.id ? 'aparece duas vezes neste envio' : `mesmo texto de “${igual.titulo || 'outro prompt'}” neste envio`;
      repetidos.push({ prompt: p, cartao: null, motivo });
      continue;
    }
    if (p.id) idsNoEnvio.set(p.id, p);
    noEnvio.set(k, p);
    novos.push(p);
  }
  return { novos, repetidos, ignorados };
}

// cria os cartões numa mudança só (grava uma vez); repetir a chamada não duplica nada
function criarCartoesDePrompts(estado, projectId, prompts, { agora = agoraIso(), gerarId = novoId } = {}) {
  const { novos, repetidos, ignorados } = previaPromptsParaQuadro(estado, projectId, prompts);
  let novo = estado;
  const criadas = [], eventos = [];
  for (const p of novos) {
    const r = criarTarefa(novo, {
      projectId, promptId: p.id || null, titulo: p.titulo, prompt: p.texto,
      agente: p.agente, modelo: p.modelo, esforco: p.esforco,
      enfileirar: false, coluna: COLUNA_ENTRADA,
    }, { agora, id: gerarId() });
    novo = r.estado;
    criadas.push(r.tarefa);
    eventos.push({ ...r.evento, motivo: 'criada a partir de um prompt ativo (envio em lote para a Entrada)' });
  }
  return { estado: novo, criadas, repetidos, ignorados, eventos };
}

// ------------------------------------------------------------ nomes
function slug(texto, max = 40) {
  const s = String(texto || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  return s || 'tarefa';
}
const nomeBranch = (tarefa) => `2m/${tarefa.numero}-${slug(tarefa.titulo, 40)}`;

module.exports = {
  TAREFA, TAREFA_TRANSICOES, TAREFA_COM_AGENTE, TAREFA_FINAL, EXECUCAO, EXECUCAO_FINAL, TIPOS_TESTE, CONFIG_PADRAO,
  ErroFila, novoEstado, acharTarefa, acharExecucao,
  criarTarefa, editarTarefa, definirDependencias, situacaoDependencias, transicionar, atualizarTarefa,
  pedirDecisao, resolverDecisao, decisoesPendentes, escolhaFeita,
  normalizarTeste, definirTestes, testesDoProjeto, criarExecucao, transicionarExecucao, atualizarExecucao,
  ultimaExecucao, execucaoVale, resumoTestes, avaliarConclusao,
  planejar, bloqueiosDe, reconciliar, slug, nomeBranch,
  LIMITE_PADRAO_PROJETO, CONFIG_VERSAO, validarLimite, migrarConfig, configDe, limiteDoProjeto, agentesAtivos, vagaNoProjeto, definirLimiteProjeto,
  COLUNA_ENTRADA, COLUNA_CONCLUIDO, CORES_AGENTE, TAREFA_OCUPADA, TAREFA_CHAMAR_DE_NOVO,
  normalizarAgente, agentesDoProjeto, acharAgente, definirAgentes, colunaDe, nomeColuna, moverTarefa, chamarAgente,
  MAX_PROMPTS_ENVIO, previaPromptsParaQuadro, criarCartoesDePrompts,
};
