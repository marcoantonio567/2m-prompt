// Quadro de agentes: listas por projeto, mover cartões e chamar o agente da lista (regras puras).
const test = require('node:test');
const assert = require('node:assert');
const F = require('../fila/estados');

const T0 = '2026-12-26T10:00:00.000Z';
let seq = 0;
const nid = () => 'q' + (++seq);

function comAgentes() {
  let e = F.definirAgentes(F.novoEstado(), 'p1', [
    { id: 'dev', nome: 'Programador', ferramenta: 'claude', modelo: 'opus', esforco: 'high', instrucoes: 'implemente' },
    { id: 'qa', nome: 'Testador', ferramenta: 'codex', podeEditar: false, instrucoes: 'teste sem corrigir' },
  ]);
  const r = F.criarTarefa(e, { projectId: 'p1', titulo: 'Login', prompt: 'arrumar o login', enfileirar: false }, { agora: T0, id: nid() });
  return { e: r.estado, id: r.tarefa.id };
}

test('agentes: valida nome, duplicados, ids reservados e limite; normaliza o resto', () => {
  const e0 = F.novoEstado();
  assert.throws(() => F.definirAgentes(e0, 'p1', [{ nome: '  ' }]), /falta o nome/);
  assert.throws(() => F.definirAgentes(e0, 'p1', [{ nome: 'A' }, { nome: 'a' }]), /dois agentes/);
  assert.throws(() => F.definirAgentes(e0, 'p1', [{ id: 'entrada', nome: 'X' }]), /reservado/);
  assert.throws(() => F.definirAgentes(e0, 'p1', Array.from({ length: 13 }, (_, i) => ({ nome: 'A' + i }))), /No máximo/);
  const e = F.definirAgentes(e0, 'p1', [{ nome: 'Revisor', ferramenta: 'outra', cor: 'xadrez', podeEditar: false }]);
  const [a] = F.agentesDoProjeto(e, 'p1');
  assert.strictEqual(a.ferramenta, 'claude');
  assert.ok(F.CORES_AGENTE.includes(a.cor));
  assert.strictEqual(a.podeEditar, false);
  assert.strictEqual(a.icone, '🤖');
  assert.ok(a.id);
  // cada projeto tem as suas listas
  assert.deepStrictEqual(F.agentesDoProjeto(e, 'p2'), []);
});

test('cartão novo fica na Entrada; mover entre listas fica no diário', () => {
  const { e, id } = comAgentes();
  assert.strictEqual(F.colunaDe(e, F.acharTarefa(e, id)), 'entrada');
  const r = F.moverTarefa(e, id, 'dev', { agora: T0 });
  assert.strictEqual(F.colunaDe(r.estado, r.tarefa), 'dev');
  assert.match(r.evento.acao, /Entrada → Programador/);
  assert.strictEqual(F.moverTarefa(r.estado, id, 'dev').evento, null); // mesma lista: nada muda
  assert.throws(() => F.moverTarefa(e, id, 'nao-existe'), /não existe/);
  assert.throws(() => F.moverTarefa(e, id, 'concluido'), /revisão/); // concluir só pela revisão
});

test('não move nem chama outro agente enquanto algo trabalha no cartão ou ele está na fila', () => {
  let { e, id } = comAgentes();
  e = F.moverTarefa(e, id, 'dev').estado;
  e = F.chamarAgente(e, id, { agora: T0 }).estado;
  e = F.transicionar(e, id, 'na_fila').estado;
  assert.throws(() => F.moverTarefa(e, id, 'qa'), /na fila/);
  assert.throws(() => F.chamarAgente(e, id), /já está na fila/);
  for (const s of ['preparando', 'agente']) e = F.transicionar(e, id, s).estado;
  assert.throws(() => F.moverTarefa(e, id, 'qa'), /pare antes/);
  assert.throws(() => F.chamarAgente(e, id), /trabalhando/);
  e = F.transicionar(e, id, 'agente_terminou').estado;
  e = F.moverTarefa(e, id, 'qa').estado; // terminou: pode passar para o próximo agente
  assert.strictEqual(F.colunaDe(e, F.acharTarefa(e, id)), 'qa');
});

test('chamar o agente: ferramenta, modelo e esforço passam a ser os da lista e o caminho fica registrado', () => {
  let { e, id } = comAgentes();
  assert.throws(() => F.chamarAgente(e, id), /lista de um agente/); // na Entrada não há agente
  e = F.moverTarefa(e, id, 'dev').estado;
  let r = F.chamarAgente(e, id, { agora: T0 });
  assert.strictEqual(r.tarefa.agente, 'claude');
  assert.strictEqual(r.tarefa.modelo, 'opus');
  assert.strictEqual(r.tarefa.agenteColuna, 'dev');
  e = r.estado;
  for (const s of ['na_fila', 'preparando', 'agente', 'agente_terminou']) e = F.transicionar(e, id, s).estado;
  e = F.moverTarefa(e, id, 'qa').estado;
  r = F.chamarAgente(e, id, { agora: T0 });
  assert.strictEqual(r.tarefa.agente, 'codex');
  assert.strictEqual(r.tarefa.modelo, '');
  assert.deepStrictEqual(r.tarefa.trabalhos.map(x => x.nome), ['Programador', 'Testador']);
  assert.ok(F.TAREFA_CHAMAR_DE_NOVO.includes(F.acharTarefa(r.estado, id).estado));
});

test('decisão pendente, cartão concluído ou cancelado não chamam agente', () => {
  let { e, id } = comAgentes();
  e = F.moverTarefa(e, id, 'dev').estado;
  e = F.transicionar(e, id, 'na_fila').estado;
  e = F.transicionar(e, id, 'conflito').estado;
  assert.throws(() => F.chamarAgente(e, id), /decisão sua/);
  e = F.transicionar(e, id, 'cancelada').estado;
  assert.throws(() => F.chamarAgente(e, id), /cancelada/);
  assert.throws(() => F.moverTarefa(e, id, 'qa'), /cancelada/);
});

test('remover agente: recusa com cartão em andamento; sem ele, o cartão volta para a Entrada', () => {
  let { e, id } = comAgentes();
  e = F.moverTarefa(e, id, 'qa').estado;
  e = F.chamarAgente(e, id).estado;
  e = F.transicionar(e, id, 'na_fila').estado;
  const soDev = F.agentesDoProjeto(e, 'p1').filter(a => a.id === 'dev');
  assert.throws(() => F.definirAgentes(e, 'p1', soDev), /em andamento/);
  e = F.transicionar(e, id, 'rascunho').estado;
  e = F.definirAgentes(e, 'p1', soDev);
  assert.strictEqual(F.colunaDe(e, F.acharTarefa(e, id)), 'entrada');
});

test('concluído aparece na lista Concluído; tarefas antigas sem lista ficam na Entrada', () => {
  let { e, id } = comAgentes();
  e = F.atualizarTarefa(e, id, { estado: 'concluida' }).estado;
  assert.strictEqual(F.colunaDe(e, F.acharTarefa(e, id)), 'concluido');
  const antiga = { id: 'velha', projectId: 'p1', estado: 'agente_terminou' }; // gravada antes do quadro existir
  assert.strictEqual(F.colunaDe(e, antiga), 'entrada');
});
