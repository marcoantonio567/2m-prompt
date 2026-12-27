const test = require('node:test');
const assert = require('node:assert');
const F = require('../fila/estados');

const T0 = '2026-12-26T10:00:00.000Z';
let seq = 0;
const nid = () => 'id' + (++seq);

function comTarefas(n, extra = {}) {
  let e = F.novoEstado();
  const ids = [];
  for (let i = 0; i < n; i++) {
    const r = F.criarTarefa(e, { projectId: 'p1', titulo: `T${i + 1}`, prompt: 'faça algo', ...extra }, { agora: T0, id: nid() });
    e = r.estado; ids.push(r.tarefa.id);
  }
  return { e, ids };
}
const tipos = (acoes) => acoes.map(a => `${a.tipo}:${a.tarefaId || a.execucaoId}`);
// leva a tarefa até "testando" pelo caminho normal
function ateTestando(e, id) {
  for (const s of ['preparando', 'agente', 'agente_terminou', 'testando']) e = F.transicionar(e, id, s, { agora: T0 }).estado;
  return e;
}

test('cria tarefa com número, título padrão e histórico', () => {
  const { e, ids } = comTarefas(2);
  const [a, b] = ids.map(id => F.acharTarefa(e, id));
  assert.strictEqual(a.numero, 1); assert.strictEqual(b.numero, 2);
  assert.strictEqual(a.estado, 'na_fila');
  assert.strictEqual(e.proximoNumero, 3);
  const r = F.criarTarefa(e, { projectId: 'p1', prompt: 'x', enfileirar: false }, { agora: T0, id: nid() });
  assert.strictEqual(r.tarefa.titulo, 'Tarefa #3');
  assert.strictEqual(r.tarefa.estado, 'rascunho');
  assert.throws(() => F.criarTarefa(e, { projectId: 'p1', prompt: '  ' }), /vazio/);
});

test('transição inválida é recusada; a válida entra no histórico', () => {
  const { e, ids } = comTarefas(1);
  assert.throws(() => F.transicionar(e, ids[0], 'concluida'), F.ErroFila);
  const r = F.transicionar(e, ids[0], 'preparando', { agora: T0, motivo: 'teste' });
  assert.strictEqual(r.tarefa.estado, 'preparando');
  assert.deepStrictEqual(r.tarefa.historico.at(-1), { em: T0, de: 'na_fila', para: 'preparando', motivo: 'teste' });
  assert.strictEqual(r.evento.para, 'preparando');
});

test('dependências: ciclo, ela mesma e outro projeto são recusados', () => {
  const { e, ids: [a, b, c] } = comTarefas(3);
  let s = F.definirDependencias(e, b, [a]).estado;
  s = F.definirDependencias(s, c, [b]).estado;
  assert.throws(() => F.definirDependencias(s, a, [c]), /ciclo/);
  assert.throws(() => F.definirDependencias(s, a, [a]), /dela mesma/);
  const outro = F.criarTarefa(s, { projectId: 'p2', prompt: 'x' }, { id: 'zz' }).estado;
  assert.throws(() => F.definirDependencias(outro, a, ['zz']), /outro projeto/);
});

test('planejar: dependência pendente bloqueia; concluída desbloqueia', () => {
  const { e, ids: [a, b] } = comTarefas(2);
  let s = F.definirDependencias(e, b, [a]).estado;
  assert.deepStrictEqual(tipos(F.planejar(s)), [`iniciar_tarefa:${a}`, `bloquear:${b}`]);
  s = F.transicionar(s, b, 'bloqueada').estado;
  s = F.atualizarTarefa(s, a, { estado: 'concluida' }).estado; // atalho: só o estado importa aqui
  assert.deepStrictEqual(tipos(F.planejar(s)), [`desbloquear:${b}`]);
});

test('planejar: dependência cancelada pede decisão humana', () => {
  const { e, ids: [a, b] } = comTarefas(2);
  let s = F.definirDependencias(e, b, [a]).estado;
  s = F.transicionar(s, a, 'cancelada').estado;
  const acoes = F.planejar(s);
  assert.deepStrictEqual(tipos(acoes), [`pedir_decisao:${b}`]);
  assert.match(acoes[0].motivo, /cancelada/);
});

test('planejar: respeita o limite de agentes e a pausa', () => {
  const { e: e0, ids } = comTarefas(3);
  const e = F.definirLimiteProjeto(e0, 'p1', 2).estado;
  assert.strictEqual(F.planejar(e).filter(a => a.tipo === 'iniciar_tarefa').length, 2);
  const s = F.transicionar(e, ids[0], 'preparando').estado;
  assert.deepStrictEqual(tipos(F.planejar(s)), [`iniciar_tarefa:${ids[1]}`]);
  assert.deepStrictEqual(F.planejar({ ...s, pausada: true }), []);
});

test('efeitos externos: planejar pede confirmação e a transição exige "confirmado"', () => {
  const { e, ids: [a] } = comTarefas(1, { efeitosExternos: true });
  assert.deepStrictEqual(tipos(F.planejar(e)), [`pedir_confirmacao:${a}`]);
  assert.throws(() => F.transicionar(e, a, 'preparando'), /efeitos externos/);
  assert.strictEqual(F.transicionar(e, a, 'preparando', { confirmado: true }).tarefa.estado, 'preparando');
});

test('repetir uma tarefa interrompida/parada exige confirmação', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.transicionar(e, a, 'preparando').estado;
  s = F.transicionar(s, a, 'interrompida').estado;
  assert.throws(() => F.transicionar(s, a, 'na_fila'), /confirmação/);
  assert.strictEqual(F.transicionar(s, a, 'cancelada').tarefa.estado, 'cancelada'); // cancelar não precisa
  assert.strictEqual(F.transicionar(s, a, 'agente', { confirmado: true }).tarefa.estado, 'agente');
  // o planejador nunca recoloca uma interrompida para rodar
  assert.deepStrictEqual(F.planejar(s), []);
});

test('testes: execução de interface espera liberação e usa o bloqueio da área de trabalho', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.definirTestes(e, 'p1', [
    { nome: 'unit', comando: 'npm test' },
    { nome: 'ui', comando: 'npm run e2e', tipo: 'interface' },
  ]);
  s = ateTestando(s, a);
  const [unit, ui] = F.testesDoProjeto(s, 'p1');
  s = F.criarExecucao(s, { tarefaId: a, teste: unit, impressao: 'h1' }, { agora: T0, id: 'x1' }).estado;
  s = F.criarExecucao(s, { tarefaId: a, teste: ui, impressao: 'h1' }, { agora: T0, id: 'x2' }).estado;
  assert.strictEqual(F.acharExecucao(s, 'x2').estado, 'aguardando_liberacao');
  assert.deepStrictEqual(tipos(F.planejar(s)), ['iniciar_execucao:x1']);
  assert.throws(() => F.transicionarExecucao(s, 'x2', 'na_fila'), /libere/);
  s = F.transicionarExecucao(s, 'x2', 'na_fila', { confirmado: true }).estado;
  const acoes = F.planejar(s);
  assert.deepStrictEqual(tipos(acoes), ['iniciar_execucao:x1', 'iniciar_execucao:x2']);
  assert.deepStrictEqual(acoes[1].bloqueios, ['desktop:local']);
  // a área de trabalho ocupada por alguém de fora: o de interface espera
  assert.deepStrictEqual(tipos(F.planejar(s, { bloqueiosOcupados: ['desktop:local'] })), ['iniciar_execucao:x1']);
});

test('testes de interface: um por vez por ambiente; sem interface até o limite', () => {
  const { e, ids } = comTarefas(2);
  let s = F.definirTestes(e, 'p1', [{ nome: 'ui', comando: 'x', tipo: 'interface' }, { nome: 'u', comando: 'y', bloqueios: 'banco:p1' }]);
  const [ui, u] = F.testesDoProjeto(s, 'p1');
  for (const id of ids) {
    s = ateTestando(s, id);
    s = F.criarExecucao(s, { tarefaId: id, teste: ui }, { agora: T0, id: 'ui-' + id }).estado;
    s = F.transicionarExecucao(s, 'ui-' + id, 'na_fila', { confirmado: true }).estado;
    s = F.criarExecucao(s, { tarefaId: id, teste: u }, { agora: T0, id: 'u-' + id }).estado;
  }
  // um de interface (desktop) e um sem interface (o bloqueio "banco:p1" é compartilhado)
  assert.deepStrictEqual(tipos(F.planejar(s)), [`iniciar_execucao:ui-${ids[0]}`, `iniciar_execucao:u-${ids[0]}`]);
});

test('fim da rodada de testes: passou só se todos os obrigatórios passaram', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.definirTestes(e, 'p1', [{ nome: 'u', comando: 'x' }, { nome: 'opcional', comando: 'y', obrigatorio: false }]);
  s = ateTestando(s, a);
  const [u, op] = F.testesDoProjeto(s, 'p1');
  s = F.criarExecucao(s, { tarefaId: a, teste: u, impressao: 'h' }, { id: 'e1', agora: T0 }).estado;
  s = F.criarExecucao(s, { tarefaId: a, teste: op, impressao: 'h' }, { id: 'e2', agora: T0 }).estado;
  for (const [id, fim] of [['e1', 'passou'], ['e2', 'falhou']]) {
    s = F.transicionarExecucao(s, id, 'executando').estado;
    s = F.transicionarExecucao(s, id, fim).estado;
  }
  assert.deepStrictEqual(F.planejar(s).filter(x => x.tipo === 'fim_testes'), [{ tipo: 'fim_testes', tarefaId: a, passou: true }]);
});

test('concluir exige testes obrigatórios passando no estado atual e a aprovação', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.definirTestes(e, 'p1', [{ nome: 'unit', comando: 'npm test' }]);
  s = ateTestando(s, a);
  const [unit] = F.testesDoProjeto(s, 'p1');
  s = F.criarExecucao(s, { tarefaId: a, teste: unit, impressao: 'h1' }, { id: 'e1', agora: T0 }).estado;
  s = F.transicionarExecucao(s, 'e1', 'executando').estado;
  s = F.transicionarExecucao(s, 'e1', 'passou', { patch: { impressaoFim: 'h1' } }).estado;
  s = F.transicionar(s, a, 'aguardando_revisao').estado;
  const t = F.acharTarefa(s, a);

  assert.ok(F.avaliarConclusao(s, t, { impressaoAtual: 'h1', aprovado: true }).pode);
  assert.match(F.avaliarConclusao(s, t, { impressaoAtual: 'h1' }).motivos.join(), /aprovação/);
  // o agente mexeu nos arquivos depois dos testes: o resultado perde a validade
  assert.match(F.avaliarConclusao(s, t, { impressaoAtual: 'h2', aprovado: true }).motivos.join(), /versão anterior/);
  assert.throws(() => F.transicionar(s, a, 'concluida', { impressaoAtual: 'h2', aprovado: true }), /Ainda não dá/);
  const ok = F.transicionar(s, a, 'concluida', { impressaoAtual: 'h1', aprovado: true });
  assert.strictEqual(ok.tarefa.estado, 'concluida');
  assert.strictEqual(ok.tarefa.aprovacao.impressao, 'h1');
});

test('concluir sem testes definidos só com confirmação explícita de que não precisa', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = ateTestando(e, a);
  s = F.transicionar(s, a, 'aguardando_revisao').estado;
  assert.match(F.avaliarConclusao(s, F.acharTarefa(s, a), { impressaoAtual: 'h', aprovado: true }).motivos.join(), /não tem testes obrigatórios/);
  s = F.atualizarTarefa(s, a, { semTestesObrigatorios: true }).estado;
  assert.ok(F.avaliarConclusao(s, F.acharTarefa(s, a), { impressaoAtual: 'h', aprovado: true }).pode);
});

test('teste que passou mas viu os arquivos mudarem durante a execução não vale', () => {
  const e = { impressao: 'h1', impressaoFim: 'h2' };
  assert.strictEqual(F.execucaoVale(e, 'h1'), false);
  assert.strictEqual(F.execucaoVale({ impressao: 'h1', impressaoFim: 'h1' }, 'h1'), true);
});

test('decisões pendentes impedem concluir; a escolha fica registrada', () => {
  const { e, ids: [a] } = comTarefas(1);
  const r = F.pedirDecisao(e, a, { tipo: 'conflito', texto: 'x.js mudou nas duas', opcoes: [{ id: 'seguir', rotulo: 'Seguir' }] }, { decisaoId: 'd1' });
  assert.strictEqual(F.decisoesPendentes(r.tarefa).length, 1);
  // a mesma pergunta não duplica
  assert.strictEqual(F.pedirDecisao(r.estado, a, { tipo: 'conflito', texto: 'x.js mudou nas duas' }).evento, null);
  assert.throws(() => F.resolverDecisao(r.estado, a, 'd1', 'outra'), /inválida/);
  const s = F.resolverDecisao(r.estado, a, 'd1', 'seguir');
  assert.strictEqual(F.escolhaFeita(s.tarefa, 'conflito'), 'seguir');
  assert.strictEqual(F.decisoesPendentes(s.tarefa).length, 0);
});

test('cancelar a tarefa cancela os testes que nem começaram e o planejador para os que rodam', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.definirTestes(e, 'p1', [{ nome: 'u1', comando: 'x' }, { nome: 'u2', comando: 'y' }]);
  s = ateTestando(s, a);
  const [u1, u2] = F.testesDoProjeto(s, 'p1');
  s = F.criarExecucao(s, { tarefaId: a, teste: u1 }, { id: 'e1' }).estado;
  s = F.criarExecucao(s, { tarefaId: a, teste: u2 }, { id: 'e2' }).estado;
  s = F.transicionarExecucao(s, 'e1', 'executando').estado;
  s = F.transicionar(s, a, 'cancelada').estado;
  assert.strictEqual(F.acharExecucao(s, 'e2').estado, 'cancelada');
  assert.deepStrictEqual(tipos(F.planejar(s)), ['parar_execucao:e1']);
});

test('reconciliar depois de reiniciar: nada volta a rodar sozinho', () => {
  const { e, ids: [a, b, c, d] } = comTarefas(4);
  let s = e;
  s = F.transicionar(s, a, 'preparando').estado;                                   // preparação no meio
  s = F.transicionar(s, b, 'preparando').estado;
  s = F.transicionar(s, b, 'agente', { patch: { sessao: { ptyId: 5 } } }).estado;  // sessão viva
  s = F.transicionar(s, c, 'preparando').estado;
  s = F.transicionar(s, c, 'agente', { patch: { sessao: { ptyId: 6 } } }).estado;  // id 6 agora é de outra coisa
  s = F.definirTestes(s, 'p1', [{ nome: 'u', comando: 'x' }]);
  s = ateTestando(s, d);
  s = F.criarExecucao(s, { tarefaId: d, teste: F.testesDoProjeto(s, 'p1')[0] }, { id: 'e1' }).estado;
  s = F.transicionarExecucao(s, 'e1', 'executando', { patch: { sessao: { ptyId: 7 } } }).estado;

  const sessoes = [
    { id: 5, alive: true, meta: { taskId: b } },
    { id: 6, alive: true, meta: { projectId: 'p1' } },
    { id: 7, alive: false, code: 1, meta: { execId: 'e1' } },
  ];
  const r = F.reconciliar(s, sessoes, { agora: T0 });
  const est = (id) => F.acharTarefa(r.estado, id).estado;
  assert.strictEqual(est(a), 'interrompida');
  assert.strictEqual(est(b), 'agente');
  assert.strictEqual(est(c), 'interrompida');
  assert.strictEqual(F.acharExecucao(r.estado, 'e1').estado, 'falhou'); // terminou com o app fechado: o resultado vale
  assert.strictEqual(est(d), 'testando');
  assert.ok(r.eventos.length >= 3);
  assert.ok(!F.planejar(r.estado).some(x => [a, c].includes(x.tarefaId)));
});

test('reconciliar: teste sem processo vira interrompido e a tarefa também', () => {
  const { e, ids: [a] } = comTarefas(1);
  let s = F.definirTestes(e, 'p1', [{ nome: 'u', comando: 'x' }]);
  s = ateTestando(s, a);
  s = F.criarExecucao(s, { tarefaId: a, teste: F.testesDoProjeto(s, 'p1')[0] }, { id: 'e1' }).estado;
  s = F.transicionarExecucao(s, 'e1', 'executando', { patch: { sessao: { ptyId: 1 } } }).estado;
  const r = F.reconciliar(s, []);
  assert.strictEqual(F.acharExecucao(r.estado, 'e1').estado, 'interrompida');
  assert.strictEqual(F.acharTarefa(r.estado, a).estado, 'interrompida');
});

test('definição de testes: valida nome, comando, duplicados e bloqueio reservado', () => {
  const e = F.novoEstado();
  assert.throws(() => F.definirTestes(e, 'p', [{ nome: '', comando: 'x' }]), /nome/);
  assert.throws(() => F.definirTestes(e, 'p', [{ nome: 'a', comando: '' }]), /comando/);
  assert.throws(() => F.definirTestes(e, 'p', [{ nome: 'a', comando: 'x' }, { nome: 'A', comando: 'y' }]), /dois testes/);
  assert.throws(() => F.definirTestes(e, 'p', [{ nome: 'a', comando: 'x', bloqueios: 'desktop:local' }]), /automático/);
  const t = F.testesDoProjeto(F.definirTestes(e, 'p', [{ nome: 'a', comando: 'x', timeoutMin: 9999, bloqueios: ' b1, b1 ,b2' }]), 'p')[0];
  assert.strictEqual(t.timeoutMin, 240);
  assert.deepStrictEqual(t.bloqueios, ['b1', 'b2']);
  assert.strictEqual(t.obrigatorio, true);
});

test('editar só antes de começar', () => {
  const { e, ids: [a] } = comTarefas(1);
  const r = F.editarTarefa(e, a, { titulo: 'Novo', agente: 'codex' });
  assert.strictEqual(r.tarefa.titulo, 'Novo'); assert.strictEqual(r.tarefa.agente, 'codex');
  const s = F.transicionar(e, a, 'preparando').estado;
  assert.throws(() => F.editarTarefa(s, a, { titulo: 'x' }), /já começou/);
});

test('nome da branch: sem acentos nem caracteres proibidos', () => {
  assert.strictEqual(F.nomeBranch({ numero: 12, titulo: 'Ação: corrigir “login” / senha!' }), '2m/12-acao-corrigir-login-senha');
  assert.strictEqual(F.nomeBranch({ numero: 3, titulo: '***' }), '2m/3-tarefa');
});
