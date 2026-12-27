// Modelo pré-definido do quadro: nasce só na primeira vez e só com o projeto vazio, nunca sobrescreve
// nada, e “Restaurar modelo” só acrescenta o que falta. Regras puras em fila/estados.js; o último teste
// passa pelo orquestrador (gravação em disco, nenhum agente aberto).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../fila/estados');
const { criarOrquestrador } = require('../fila/orquestrador');

const T0 = '2026-12-27T10:00:00.000Z';
let seq = 0;
const gerarId = () => 'mq' + (++seq);
const nomes = (e, pid = 'p1') => F.agentesDoProjeto(e, pid).map(a => a.nome);
const fluxoNomes = (e, pid = 'p1') => F.fluxoDoProjeto(e, pid).conexoes.map(c => `${F.acharAgente(e, pid, c.de).nome}→${F.acharAgente(e, pid, c.para).nome}`);

test('quadro vazio, primeira vez: três agentes, fluxo, limite 2, cartão de exemplo, “Pronto” e aviso', () => {
  const r = F.iniciarQuadro(F.novoEstado(), 'p1', { agora: T0, gerarId });
  assert.strictEqual(r.criado, true);
  const e = r.estado;
  assert.deepStrictEqual(nomes(e), ['Programador', 'Testador', 'Integrador']);
  const [prog, test_, integ] = F.agentesDoProjeto(e, 'p1');
  assert.strictEqual(prog.podeEditar, true);
  assert.strictEqual(test_.podeEditar, false); // Testador só lê
  assert.strictEqual(integ.podeEditar, true);
  assert.match(prog.instrucoes, /worktree e na branch próprias/);
  assert.match(test_.instrucoes, /só lê/);
  assert.match(test_.instrucoes, /testes/);
  assert.match(integ.instrucoes, /único agente que mexe na main/);
  assert.match(integ.instrucoes, /um cartão pronto por vez/);
  assert.match(integ.instrucoes, /mantendo as mudanças de todos/);
  assert.match(integ.instrucoes, /Depois de cada merge, rode os testes/);
  assert.ok(F.agentesDoProjeto(e, 'p1').every(a => !a.autoIniciar)); // nada começa sozinho

  // fluxo: Entrada → Programador → Testador → Integrador → Pronto
  assert.deepStrictEqual(fluxoNomes(e), ['Programador→Testador', 'Testador→Integrador']);
  assert.ok(F.fluxoDoProjeto(e, 'p1').conexoes.every(c => c.testes));
  assert.strictEqual(F.nomeColuna(e, 'p1', F.COLUNA_ENTRADA), 'Entrada');
  assert.strictEqual(F.nomeColuna(e, 'p1', F.COLUNA_CONCLUIDO), 'Pronto');

  assert.strictEqual(F.limiteDoProjeto(e, 'p1'), 2);
  assert.strictEqual(F.limiteDoProjeto(e, 'outro'), F.LIMITE_PADRAO_PROJETO); // outros projetos não mudam

  // um cartão de exemplo, parado na Entrada, com título curto e as três partes pedidas
  assert.strictEqual(e.tarefas.length, 1);
  const t = e.tarefas[0];
  assert.strictEqual(t.exemplo, true);
  assert.strictEqual(t.estado, 'rascunho');
  assert.strictEqual(F.colunaDe(e, t), F.COLUNA_ENTRADA);
  assert.ok(t.titulo.length <= 30, t.titulo);
  assert.match(t.prompt, /Arquivos que podem ser tocados:/);
  assert.match(t.prompt, /O que não pode ser tocado:/);
  assert.match(t.prompt, /Como saber que terminou:/);
  assert.ok(!t.worktree);

  // aviso visível de que é só um modelo; fechar o aviso não mexe no resto
  assert.strictEqual(F.quadroDoProjeto(e, 'p1').avisoModelo, true);
  const fechado = F.fecharAvisoModelo(e, 'p1').estado;
  assert.strictEqual(F.quadroDoProjeto(fechado, 'p1').avisoModelo, false);
  assert.deepStrictEqual(nomes(fechado), nomes(e));
  assert.ok(r.eventos.some(ev => /modelo pré-definido/.test(ev.acao || '')));
});

test('só na primeira vez: abrir de novo, ou depois de apagar tudo, não recria o modelo', () => {
  let e = F.iniciarQuadro(F.novoEstado(), 'p1', { agora: T0, gerarId }).estado;
  const de2 = F.iniciarQuadro(e, 'p1', { agora: T0, gerarId });
  assert.strictEqual(de2.criado, false);
  assert.strictEqual(de2.estado, e); // nada muda
  // a pessoa apaga tudo para montar do zero
  e = F.definirAgentes(e, 'p1', []);
  e = F.transicionar(e, e.tarefas[0].id, 'cancelada').estado;
  const r = F.iniciarQuadro(e, 'p1', { agora: T0, gerarId });
  assert.strictEqual(r.criado, false);
  assert.deepStrictEqual(nomes(r.estado), []);
});

test('quadro que já tem agentes ou cartões: não cria nada, só marca que foi aberto', () => {
  // com agentes
  let e = F.definirAgentes(F.novoEstado(), 'p1', [{ id: 'meu', nome: 'Revisor', podeEditar: false }]);
  let r = F.iniciarQuadro(e, 'p1', { agora: T0, gerarId });
  assert.strictEqual(r.criado, false);
  assert.deepStrictEqual(nomes(r.estado), ['Revisor']);
  assert.strictEqual(r.estado.tarefas.length, 0);
  assert.strictEqual(F.limiteDoProjeto(r.estado, 'p1'), F.LIMITE_PADRAO_PROJETO);
  assert.strictEqual(F.nomeColuna(r.estado, 'p1', F.COLUNA_CONCLUIDO), 'Concluído');
  assert.ok(F.quadroDoProjeto(r.estado, 'p1').iniciadoEm);
  assert.strictEqual(F.quadroDoProjeto(r.estado, 'p1').avisoModelo, false);
  // com um cartão (mesmo sem agentes), inclusive um que já terminou
  e = F.criarTarefa(F.novoEstado(), { projectId: 'p1', prompt: 'meu cartão', enfileirar: false }, { agora: T0, id: 'c1' }).estado;
  e = F.atualizarTarefa(e, 'c1', { estado: 'concluida' }).estado;
  r = F.iniciarQuadro(e, 'p1', { agora: T0, gerarId });
  assert.strictEqual(r.criado, false);
  assert.deepStrictEqual(r.estado.tarefas.map(t => t.id), ['c1']);
  assert.deepStrictEqual(nomes(r.estado), []);
});

test('quadro vazio com limite próprio: o modelo mantém o limite que a pessoa escolheu', () => {
  let e = F.definirLimiteProjeto(F.novoEstado(), 'p1', 5).estado;
  const r = F.iniciarQuadro(e, 'p1', { agora: T0, gerarId });
  assert.strictEqual(r.criado, true);
  assert.strictEqual(F.limiteDoProjeto(r.estado, 'p1'), 5);
  assert.strictEqual(r.resumo.limite, null);
});

test('restaurar modelo: só acrescenta o que falta, sem trocar nem apagar o que existe', () => {
  let e = F.iniciarQuadro(F.novoEstado(), 'p1', { agora: T0, gerarId }).estado;
  const [prog, , integ] = F.agentesDoProjeto(e, 'p1');
  // a pessoa personaliza: renomeia o Testador, muda as instruções do Programador, cria um agente seu,
  // muda o limite, renomeia “Pronto”, edita o cartão de exemplo e fecha o aviso
  const meu = { id: 'doc', nome: 'Documentador', podeEditar: true };
  e = F.definirAgentes(e, 'p1', F.agentesDoProjeto(e, 'p1').map(a =>
    a.nome === 'Testador' ? { ...a, nome: 'QA' } : a.nome === 'Programador' ? { ...a, instrucoes: 'do meu jeito' } : a).concat(meu));
  e = F.definirFluxo(e, 'p1', { conexoes: [{ de: prog.id, para: 'doc' }] }).estado;
  e = F.definirLimiteProjeto(e, 'p1', 4).estado;
  e = F.definirNomeConcluido(e, 'p1', 'Feito').estado;
  e = F.editarTarefa(e, e.tarefas[0].id, { prompt: 'meu texto' }).estado;
  e = F.fecharAvisoModelo(e, 'p1').estado;
  const antes = JSON.parse(JSON.stringify(e));

  const r = F.restaurarModeloQuadro(e, 'p1', { agora: T0, gerarId });
  const d = r.estado;
  assert.deepStrictEqual(nomes(d), ['Programador', 'QA', 'Integrador', 'Documentador', 'Testador']);
  // nada do que existia foi trocado
  for (const a of antes.agentesPorProjeto.p1) assert.deepStrictEqual(F.acharAgente(d, 'p1', a.id), a);
  assert.strictEqual(F.acharAgente(d, 'p1', prog.id).instrucoes, 'do meu jeito');
  // Programador já passava para o Documentador: fica; o novo Testador passa para o Integrador
  assert.deepStrictEqual(fluxoNomes(d), ['Programador→Documentador', 'Testador→Integrador']);
  assert.strictEqual(F.acharAgente(d, 'p1', integ.id).nome, 'Integrador');
  // o cartão editado continua; volta um exemplo novo porque o texto do modelo não estava mais lá
  assert.strictEqual(d.tarefas[0].prompt, 'meu texto');
  assert.strictEqual(d.tarefas.length, 2);
  assert.strictEqual(d.tarefas[1].exemplo, true);
  // limite volta para 2 (ação explícita), o nome “Feito” fica, o aviso aparece de novo
  assert.strictEqual(F.limiteDoProjeto(d, 'p1'), 2);
  assert.deepStrictEqual(r.resumo.limite, { de: 4, para: 2 });
  assert.strictEqual(F.nomeColuna(d, 'p1', F.COLUNA_CONCLUIDO), 'Feito');
  assert.strictEqual(F.quadroDoProjeto(d, 'p1').avisoModelo, true);
  assert.deepStrictEqual(r.resumo.agentes, ['Testador']);
  assert.deepStrictEqual(r.resumo.mantidos, ['Programador', 'Integrador']);
  assert.strictEqual(r.nada, false);
  // o estado de antes não foi alterado (função pura)
  assert.deepStrictEqual(JSON.parse(JSON.stringify(e)), antes);

  // restaurar de novo: nada falta
  const r2 = F.restaurarModeloQuadro(d, 'p1', { agora: T0, gerarId });
  assert.strictEqual(r2.nada, true);
  assert.deepStrictEqual(nomes(r2.estado), nomes(d));
  assert.strictEqual(r2.estado.tarefas.length, 2);
});

test('restaurar num quadro que a pessoa esvaziou devolve o modelo inteiro', () => {
  let e = F.iniciarQuadro(F.novoEstado(), 'p1', { agora: T0, gerarId }).estado;
  e = F.definirAgentes(e, 'p1', []);
  e = F.transicionar(e, e.tarefas[0].id, 'cancelada').estado;
  const r = F.restaurarModeloQuadro(e, 'p1', { agora: T0, gerarId });
  assert.deepStrictEqual(nomes(r.estado), ['Programador', 'Testador', 'Integrador']);
  assert.deepStrictEqual(fluxoNomes(r.estado), ['Programador→Testador', 'Testador→Integrador']);
  assert.strictEqual(r.estado.tarefas.filter(t => t.estado !== 'cancelada').length, 1); // cancelado não conta como “já tem”
});

test('restaurar não passa do máximo de agentes nem cria ciclo no fluxo', () => {
  const doze = Array.from({ length: 12 }, (_, i) => ({ id: 'a' + i, nome: 'Agente ' + i }));
  const cheio = F.definirAgentes(F.novoEstado(), 'p1', doze);
  assert.throws(() => F.restaurarModeloQuadro(cheio, 'p1', { agora: T0, gerarId }), /máximo/);

  // Integrador → Programador já existe: ligar Testador → Integrador fecharia um ciclo, então fica de fora
  let e = F.definirAgentes(F.novoEstado(), 'p1', [{ id: 'p', nome: 'Programador' }, { id: 't', nome: 'Testador' }, { id: 'i', nome: 'Integrador' }]);
  e = F.definirFluxo(e, 'p1', { conexoes: [{ de: 'i', para: 'p' }] }).estado;
  const r = F.restaurarModeloQuadro(e, 'p1', { agora: T0, gerarId });
  assert.deepStrictEqual(fluxoNomes(r.estado), ['Integrador→Programador', 'Programador→Testador']);
  assert.strictEqual(F.cicloNoFluxo(F.fluxoDoProjeto(r.estado, 'p1').conexoes), null);
});

test('nome da última lista: vazio volta para “Concluído”; projeto obrigatório', () => {
  let e = F.definirNomeConcluido(F.novoEstado(), 'p1', '  Entregue  ').estado;
  assert.strictEqual(F.nomeColuna(e, 'p1', F.COLUNA_CONCLUIDO), 'Entregue');
  e = F.definirNomeConcluido(e, 'p1', '').estado;
  assert.strictEqual(F.nomeColuna(e, 'p1', F.COLUNA_CONCLUIDO), 'Concluído');
  assert.throws(() => F.iniciarQuadro(F.novoEstado(), ''), /Projeto/);
  assert.throws(() => F.restaurarModeloQuadro(F.novoEstado(), ''), /Projeto/);
});

test('orquestrador: iniciarQuadro grava o modelo uma vez, sem abrir agentes; restaurar e prévia', async () => {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-modelo-'));
  const abertas = [];
  const montar = () => criarOrquestrador({
    dirFila: path.join(raiz, 'fila'), pastaWorktrees: path.join(raiz, 'wt'),
    lerApp: () => ({ projects: [{ id: 'p1', name: 'Proj', path: raiz }, { id: 'p2', name: 'Outro', path: raiz }], settings: {} }),
    pty: { criar: async (o) => { abertas.push(o); return { id: 1, pid: 0 }; }, escrever: () => {}, matar: () => {}, listar: async () => [] },
    comandoAgente: () => ({ file: 'agente-falso', args: [], env: {} }),
    ambienteTeste: async () => ({}),
    matarArvore: async () => {},
  });
  const o = montar();
  await o.iniciar();
  const r = await o.comando('iniciarQuadro', 'p1');
  assert.strictEqual(r.criado, true);
  assert.deepStrictEqual(r.resumo.agentes, ['Programador', 'Testador', 'Integrador']);
  assert.deepStrictEqual((await o.comando('iniciarQuadro', 'p1')).criado, false);
  const pub = o.publico();
  assert.deepStrictEqual(pub.agentesPorProjeto.p1.map(a => a.nome), ['Programador', 'Testador', 'Integrador']);
  assert.strictEqual(pub.limites.p1.limite, 2);
  assert.strictEqual(pub.limites.p2.limite, F.LIMITE_PADRAO_PROJETO);
  assert.strictEqual(pub.quadrosPorProjeto.p1.avisoModelo, true);

  await new Promise(res => setTimeout(res, 50));
  assert.deepStrictEqual(abertas, []); // o cartão de exemplo fica parado na Entrada
  assert.ok(pub.tarefas.every(t => t.estado === 'rascunho' && !t.worktree));

  // prévia não grava; restaurar com tudo no lugar não muda nada
  const p = await o.comando('previaModelo', 'p1');
  assert.strictEqual(p.nada, true);
  await o.comando('fecharAvisoModelo', 'p1');
  assert.strictEqual(o.publico().quadrosPorProjeto.p1.avisoModelo, false);
  assert.strictEqual(await o.comando('nomeConcluido', 'p1', 'Entregue'), 'Entregue');

  // gravado em disco: ao abrir de novo, o quadro está lá e não é recriado
  const o2 = montar();
  await o2.iniciar();
  assert.strictEqual((await o2.comando('iniciarQuadro', 'p1')).criado, false);
  assert.strictEqual(o2.publico().tarefas.length, 1);
  assert.strictEqual(o2.publico().quadrosPorProjeto.p1.nomeConcluido, 'Entregue');
  const evs = o2._store.lerEventos({ filtro: e => /modelo/.test(e.acao || e.motivo || '') });
  assert.ok(evs.length >= 3);
});
