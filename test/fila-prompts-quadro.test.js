// Prompts ativos → cartões na Entrada do quadro: prévia, sem duplicar, sem iniciar agentes e sem
// mudar o texto nem o status dos prompts. Regras puras em fila/estados.js; o último teste passa pelo
// orquestrador com um "pty-host" de mentira e confere que nada foi aberto e que a fila foi gravada.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../fila/estados');
const { criarOrquestrador } = require('../fila/orquestrador');

const T0 = '2026-12-26T10:00:00.000Z';
let seq = 0;
const gerarId = () => 'pq' + (++seq);

const PROMPTS = () => [
  { id: 'a', projectId: 'p1', title: 'Login', body: '  Arrumar o login\r\ncom 2FA  \n', status: 'pronto', agent: 'claude', model: 'opus', effort: 'high' },
  { id: 'b', projectId: 'p1', title: 'Relatório', body: 'Gerar o relatório mensal', status: 'espera', agent: 'codex' },
  { id: 'c', projectId: 'p1', title: 'Ideia solta', body: 'Rascunho de ideia', status: 'rascunho' },
  { id: 'd', projectId: 'p1', title: 'Antigo', body: 'Já foi feito', status: 'usado' },
];

test('prévia: separa o que vira cartão do que fica de fora (usado, vazio, outro projeto)', () => {
  const lista = [...PROMPTS(),
    { id: 'e', projectId: 'p1', title: 'Vazio', body: '   \n', status: 'pronto' },
    { id: 'f', projectId: 'p2', title: 'De outro', body: 'outro projeto', status: 'pronto' }];
  const r = F.previaPromptsParaQuadro(F.novoEstado(), 'p1', lista);
  assert.deepStrictEqual(r.novos.map(p => p.id), ['a', 'b', 'c']); // na ordem dos prompts
  assert.deepStrictEqual(r.repetidos, []);
  assert.deepStrictEqual(r.ignorados.map(x => [x.prompt.id, x.motivo]),
    [['d', 'já foi usado'], ['e', 'o texto está vazio'], ['f', 'é de outro projeto']]);
  // a prévia não muda nada
  assert.deepStrictEqual(F.novoEstado().tarefas, []);
});

test('cria cartões na Entrada como rascunho, com o texto e a escolha do prompt intactos', () => {
  const entrada = PROMPTS();
  const copia = JSON.parse(JSON.stringify(entrada));
  const r = F.criarCartoesDePrompts(F.novoEstado(), 'p1', entrada, { agora: T0, gerarId });
  assert.strictEqual(r.criadas.length, 3);
  for (const t of r.criadas) {
    assert.strictEqual(t.estado, 'rascunho');           // nenhum agente começa sozinho
    assert.strictEqual(F.colunaDe(r.estado, t), 'entrada');
    assert.strictEqual(t.worktree, null);
    assert.strictEqual(t.sessao, null);
    assert.deepStrictEqual(t.dependeDe, []);
  }
  const [a, b, c] = r.criadas;
  assert.strictEqual(a.promptId, 'a');
  assert.strictEqual(a.titulo, 'Login');
  assert.strictEqual(a.prompt, '  Arrumar o login\r\ncom 2FA  \n'); // o texto vai exatamente igual
  assert.deepStrictEqual([a.agente, a.modelo, a.esforco], ['claude', 'opus', 'high']);
  assert.strictEqual(b.agente, 'codex');
  assert.deepStrictEqual([a.numero, b.numero, c.numero], [1, 2, 3]);
  // os prompts recebidos não foram alterados (texto e status ficam como estavam)
  assert.deepStrictEqual(entrada, copia);
  // nada entra na fila para rodar
  assert.deepStrictEqual(F.planejar(r.estado), []);
  // um evento por cartão, para o diário
  assert.strictEqual(r.eventos.length, 3);
  assert.ok(r.eventos.every(e => e.para === 'rascunho' && /prompt ativo/.test(e.motivo)));
});

test('não duplica: mandar de novo não cria nada; prompt com cartão (por id ou mesmo texto) fica de fora', () => {
  const r1 = F.criarCartoesDePrompts(F.novoEstado(), 'p1', PROMPTS(), { agora: T0, gerarId });
  const r2 = F.criarCartoesDePrompts(r1.estado, 'p1', PROMPTS(), { agora: T0, gerarId });
  assert.strictEqual(r2.criadas.length, 0);
  assert.strictEqual(r2.estado, r1.estado); // nada mudou: o orquestrador nem grava
  assert.deepStrictEqual(r2.repetidos.map(x => [x.prompt.id, x.cartao.numero, x.motivo]),
    [['a', 1, 'já tem cartão'], ['b', 2, 'já tem cartão'], ['c', 3, 'já tem cartão']]);

  // cartão criado à mão com o mesmo texto (sem promptId) também conta, ignorando espaços nas pontas e \r\n
  let e = F.criarTarefa(F.novoEstado(), { projectId: 'p1', titulo: 'manual', prompt: 'Arrumar o login\ncom 2FA', enfileirar: false }, { agora: T0, id: gerarId() }).estado;
  const r3 = F.previaPromptsParaQuadro(e, 'p1', PROMPTS());
  assert.deepStrictEqual(r3.repetidos.map(x => [x.prompt.id, x.motivo]), [['a', 'já tem cartão com o mesmo texto']]);
  assert.deepStrictEqual(r3.novos.map(p => p.id), ['b', 'c']);

  // o mesmo texto em outro projeto não conta
  e = F.criarTarefa(F.novoEstado(), { projectId: 'p2', prompt: 'Gerar o relatório mensal' }, { agora: T0, id: gerarId() }).estado;
  assert.strictEqual(F.previaPromptsParaQuadro(e, 'p1', PROMPTS()).novos.length, 3);
});

test('cartão cancelado não impede mandar de novo; concluído impede', () => {
  const r1 = F.criarCartoesDePrompts(F.novoEstado(), 'p1', PROMPTS().slice(0, 2), { agora: T0, gerarId });
  const [a, b] = r1.criadas;
  let e = F.transicionar(r1.estado, a.id, 'cancelada', { agora: T0 }).estado;
  e = F.atualizarTarefa(e, b.id, { estado: 'concluida' }, { agora: T0 }).estado;
  const p = F.previaPromptsParaQuadro(e, 'p1', PROMPTS().slice(0, 2));
  assert.deepStrictEqual(p.novos.map(x => x.id), ['a']);
  assert.deepStrictEqual(p.repetidos.map(x => [x.prompt.id, x.cartao.coluna]), [['b', 'concluido']]);
});

test('dois prompts iguais no mesmo envio viram um cartão só', () => {
  const lista = [
    { id: 'x', title: 'Primeiro', body: 'mesma coisa', status: 'pronto' },
    { id: 'y', title: 'Segundo', body: 'mesma coisa\n', status: 'pronto' },
    { id: 'x', title: 'Primeiro', body: 'mesma coisa', status: 'pronto' },
  ];
  const r = F.criarCartoesDePrompts(F.novoEstado(), 'p1', lista, { agora: T0, gerarId });
  assert.deepStrictEqual(r.criadas.map(t => t.promptId), ['x']);
  assert.deepStrictEqual(r.repetidos.map(x => [x.prompt.id, x.cartao, x.motivo]),
    [['y', null, 'mesmo texto de “Primeiro” neste envio'], ['x', null, 'aparece duas vezes neste envio']]);
});

test('valida a entrada: projeto, lista e tamanho', () => {
  const e = F.novoEstado();
  assert.throws(() => F.previaPromptsParaQuadro(e, '', []), /Projeto/);
  assert.throws(() => F.previaPromptsParaQuadro(e, 'p1', 'texto'), /inválida/);
  assert.throws(() => F.previaPromptsParaQuadro(e, 'p1', Array.from({ length: F.MAX_PROMPTS_ENVIO + 1 }, (_, i) => ({ id: 'i' + i, body: 'x' + i }))), /No máximo/);
  // prompt sem título ganha o nome padrão do cartão
  const r = F.criarCartoesDePrompts(e, 'p1', [{ id: 'z', body: 'faça algo', status: 'pronto' }], { agora: T0, gerarId });
  assert.strictEqual(r.criadas[0].titulo, 'Tarefa #1');
});

test('orquestrador: previaPrompts e criarDePrompts gravam os cartões e não abrem nenhuma sessão', async () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-prompts-'));
  const abertas = [];
  const montar = () => criarOrquestrador({
    dirFila: path.join(raiz, 'fila'), pastaWorktrees: path.join(raiz, 'wt'),
    lerApp: () => ({ projects: [{ id: 'p1', name: 'Proj', path: raiz }], settings: {} }),
    pty: { criar: async (o) => { abertas.push(o); return { id: 1, pid: 0 }; }, escrever: () => {}, matar: () => {}, listar: async () => [] },
    comandoAgente: () => ({ file: 'agente-falso', args: [], env: {} }),
    ambienteTeste: async () => ({}),
    matarArvore: async () => {},
  });
  const o = montar();
  await o.iniciar();
  const previa = await o.comando('previaPrompts', 'p1', PROMPTS());
  assert.deepStrictEqual(previa.novos.map(p => p.id), ['a', 'b', 'c']);
  assert.strictEqual(o.publico().tarefas.length, 0); // a prévia não cria nada

  const r = await o.comando('criarDePrompts', 'p1', PROMPTS().slice(0, 2));
  assert.deepStrictEqual(r.criadas.map(t => t.numero), [1, 2]);
  const de2 = await o.comando('criarDePrompts', 'p1', PROMPTS());
  assert.deepStrictEqual(de2.criadas.map(t => t.titulo), ['Ideia solta']);
  assert.strictEqual(de2.repetidos.length, 2);

  await new Promise(res => setTimeout(res, 50));
  assert.deepStrictEqual(abertas, []); // nenhum agente nem teste foi aberto
  assert.ok(o.publico().tarefas.every(t => t.estado === 'rascunho' && t.coluna === 'entrada' && !t.worktree));

  // gravado em disco e no diário: ao abrir de novo, os cartões estão lá
  const o2 = montar();
  await o2.iniciar();
  assert.deepStrictEqual(o2.publico().tarefas.map(t => t.promptId), ['a', 'b', 'c']);
  const evs = o2._store.lerEventos({ filtro: e => /prompt ativo/.test(e.motivo || '') });
  assert.strictEqual(evs.length, 3);
});
