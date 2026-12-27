// Limite de agentes por projeto: validação, migração de configurações gravadas e agendamento.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../fila/estados');
const { criarStore } = require('../fila/store');

const T0 = '2026-12-26T10:00:00.000Z';
let seq = 0;
function criar(e, projectId, extra = {}) {
  const r = F.criarTarefa(e, { projectId, titulo: 'T', prompt: 'x', ...extra }, { agora: T0, id: 'id' + (++seq) });
  return { e: r.estado, id: r.tarefa.id };
}
function varias(e, projectId, n, extra) { const ids = []; for (let i = 0; i < n; i++) { const r = criar(e, projectId, extra); e = r.e; ids.push(r.id); } return { e, ids }; }
const iniciadas = (e) => F.planejar(e).filter(a => a.tipo === 'iniciar_tarefa').map(a => a.tarefaId);
// faz o que o orquestrador faria com cada "iniciar_tarefa": a tarefa passa a ter um agente
function rodarCiclo(e) { for (const id of iniciadas(e)) e = F.transicionar(e, id, 'preparando').estado; return e; }
const ativos = (e, pid) => F.agentesAtivos(e, pid);

test('padrão: 3 agentes por projeto', () => {
  assert.strictEqual(F.LIMITE_PADRAO_PROJETO, 3);
  const { e } = varias(F.novoEstado(), 'p1', 5);
  assert.strictEqual(F.limiteDoProjeto(e, 'p1'), 3);
  assert.strictEqual(iniciadas(e).length, 3);
});

test('validação: inteiro de 1 para cima, sem teto', () => {
  for (const ok of [1, 3, '4', ' 12 ', 50, 1000]) assert.strictEqual(F.validarLimite(ok), Number(String(ok).trim()));
  for (const ruim of [0, -1, 2.5, '2.5', 'abc', '', null, undefined, NaN, Infinity, '1e3', '0x10', 2 ** 60, {}, []])
    assert.throws(() => F.validarLimite(ruim), /inteiro/, String(ruim));
  const e = F.novoEstado();
  assert.throws(() => F.definirLimiteProjeto(e, 'p1', 0), /inteiro/);
  assert.throws(() => F.definirLimiteProjeto(e, '', 3), /Projeto/);
});

test('limites independentes: 10 em cada um de dois projetos ao mesmo tempo', () => {
  let { e } = varias(F.novoEstado(), 'A', 12);
  e = varias(e, 'B', 12).e;
  e = F.definirLimiteProjeto(e, 'A', 10).estado;
  e = F.definirLimiteProjeto(e, 'B', 10).estado;
  e = rodarCiclo(e);
  assert.strictEqual(ativos(e, 'A'), 10);
  assert.strictEqual(ativos(e, 'B'), 10);
  assert.strictEqual(iniciadas(e).length, 0);
});

test('um projeto cheio não segura o outro', () => {
  let { e } = varias(F.novoEstado(), 'A', 5);
  e = F.definirLimiteProjeto(e, 'A', 1).estado;
  e = rodarCiclo(e);
  const r = criar(e, 'B'); e = r.e;
  assert.deepStrictEqual(iniciadas(e), [r.id]);
});

test('reduzir o limite não encerra quem roda; só segura as próximas até ficar abaixo', () => {
  let { e, ids } = varias(F.novoEstado(), 'p1', 6);
  e = F.definirLimiteProjeto(e, 'p1', 4).estado;
  e = rodarCiclo(e);
  assert.strictEqual(ativos(e, 'p1'), 4);
  const antes = e.tarefas.filter(t => F.TAREFA_COM_AGENTE.includes(t.estado)).map(t => t.id);
  e = F.definirLimiteProjeto(e, 'p1', 2).estado;
  assert.deepStrictEqual(F.planejar(e).filter(a => ['iniciar_tarefa', 'interromper', 'parar'].includes(a.tipo)), []);
  // ninguém foi tirado do lugar
  assert.deepStrictEqual(e.tarefas.filter(t => F.TAREFA_COM_AGENTE.includes(t.estado)).map(t => t.id), antes);
  // terminam 2 (fica 2 = limite): ainda nada
  for (const id of antes.slice(0, 2)) e = F.transicionar(e, id, 'cancelada').estado;
  assert.deepStrictEqual(iniciadas(e), []);
  // terminou mais 1 (fica 1 < 2): uma entra, a mais antiga da fila
  e = F.transicionar(e, antes[2], 'cancelada').estado;
  assert.deepStrictEqual(iniciadas(e), [ids[4]]);
});

test('aumentar o limite libera na hora as elegíveis da fila, na ordem', () => {
  let { e, ids } = varias(F.novoEstado(), 'p1', 6);
  e = F.definirLimiteProjeto(e, 'p1', 2).estado;
  e = rodarCiclo(e);
  e = F.definirLimiteProjeto(e, 'p1', 5).estado;
  assert.deepStrictEqual(iniciadas(e), ids.slice(2, 5));
});

test('limite maior não passa por cima de dependências, pausa nem confirmação de efeitos externos', () => {
  let e = F.novoEstado();
  const a = criar(e, 'p1'); e = a.e;
  const b = criar(e, 'p1', { dependeDe: [a.id] }); e = b.e;
  const c = criar(e, 'p1', { efeitosExternos: true }); e = c.e;
  e = F.definirLimiteProjeto(e, 'p1', 50).estado;
  const acoes = F.planejar(e);
  assert.deepStrictEqual(acoes.filter(x => x.tipo === 'iniciar_tarefa').map(x => x.tarefaId), [a.id]);
  assert.ok(!acoes.some(x => x.tarefaId === b.id && x.tipo === 'iniciar_tarefa'));
  assert.ok(acoes.some(x => x.tipo === 'pedir_confirmacao' && x.tarefaId === c.id));
  assert.deepStrictEqual(F.planejar({ ...e, pausada: true }).filter(x => x.tipo === 'iniciar_tarefa'), []);
});

test('o limite de testes sem interface continua da máquina toda (recurso de fato compartilhado)', () => {
  const c = F.configDe(F.novoEstado());
  assert.strictEqual(c.maxTestesSemInterface, 2);
  assert.ok(!('maxAgentes' in c));
});

test('voltar ao padrão: valor vazio remove o limite próprio', () => {
  let e = F.definirLimiteProjeto(F.novoEstado(), 'p1', 7).estado;
  assert.strictEqual(F.limiteDoProjeto(e, 'p1'), 7);
  const r = F.definirLimiteProjeto(e, 'p1', '');
  assert.strictEqual(r.limite, 3);
  assert.deepStrictEqual(r.estado.config.limitesPorProjeto, {});
  assert.deepStrictEqual({ de: r.evento.de, para: r.evento.para, padrao: r.evento.padrao }, { de: 7, para: 3, padrao: true });
});

// ---------------- migração de configurações já gravadas
test('migração: o padrão antigo (2 para todos) vira o padrão novo (3 por projeto)', () => {
  const m = F.migrarConfig({ maxAgentes: 2, maxTestesSemInterface: 2 });
  assert.ok(m.migrou);
  assert.strictEqual(m.config.limitePadrao, 3);
  assert.strictEqual(m.config.limiteGlobalAntigo, 2);
  assert.ok(!('maxAgentes' in m.config));
  assert.strictEqual(m.config.maxTestesSemInterface, 2);
});

test('migração: um limite antigo que você mudou é mantido, agora por projeto', () => {
  for (const v of [1, 4, 6]) assert.strictEqual(F.migrarConfig({ maxAgentes: v }).config.limitePadrao, v);
});

test('migração: valores estragados não travam a fila', () => {
  assert.strictEqual(F.migrarConfig({ maxAgentes: 'x' }).config.limitePadrao, 3);
  assert.strictEqual(F.migrarConfig(null).config.limitePadrao, 3);
  const c = F.migrarConfig({ versaoConfig: 2, limitePadrao: -5, limitesPorProjeto: { a: 4, b: 0, c: 'z', d: '6' }, maxTestesSemInterface: 0 }).config;
  assert.strictEqual(c.limitePadrao, 3);
  assert.deepStrictEqual(c.limitesPorProjeto, { a: 4, d: 6 });
  assert.strictEqual(c.maxTestesSemInterface, 2);
});

test('migração: idempotente e não mexe em configuração já nova', () => {
  const um = F.migrarConfig({ maxAgentes: 5 }).config;
  const dois = F.migrarConfig(um);
  assert.strictEqual(dois.migrou, false);
  assert.deepStrictEqual(dois.config, um);
});

test('store: arquivo antigo abre migrado, sem perder tarefas, e avisa', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fila-lim-'));
  let { e, ids } = varias(F.novoEstado(), 'p1', 2);
  const bruto = { ...e, config: { maxAgentes: 4, maxTestesSemInterface: 3 } };
  delete bruto.agentesPorProjeto; // como uma versão bem antiga gravaria
  fs.writeFileSync(path.join(dir, 'tarefas.json'), JSON.stringify(bruto));
  const st = criarStore(dir);
  const r = st.carregar();
  assert.ok(st.migrada);
  assert.match(r.avisos.join(' '), /por projeto/);
  assert.deepStrictEqual(r.estado.tarefas.map(t => t.id), ids);
  assert.strictEqual(F.limiteDoProjeto(r.estado, 'p1'), 4);
  assert.strictEqual(r.estado.config.maxTestesSemInterface, 3);
  // gravado já convertido, o próximo carregamento não migra de novo
  st.salvar(r.estado);
  const st2 = criarStore(dir); st2.carregar();
  assert.strictEqual(st2.migrada, false);
  assert.strictEqual(F.limiteDoProjeto(st2.estado, 'p1'), 4);
});
