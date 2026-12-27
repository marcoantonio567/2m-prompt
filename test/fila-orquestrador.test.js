// Fluxo completo da fila com um repositório Git temporário e um "pty-host" de mentira
// (nenhum agente nem comando de verdade roda; o repositório do app não é tocado).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { criarOrquestrador } = require('../fila/orquestrador');

const temGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const esperar = async (cond, ms = 15000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { const v = await cond(); if (v) return v; await new Promise(r => setTimeout(r, 25)); }
  throw new Error('tempo esgotado esperando a condição');
};

function cenario() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-orq-'));
  const repo = path.join(raiz, 'proj');
  fs.mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 'teste@example.invalid');
  sh(repo, 'config', 'user.name', 'Teste');
  sh(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'um\ndois\ntres\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'inicio');
  const criados = [];
  let proximo = 1;
  const pty = {
    criar: async (o) => { const r = { id: proximo++, pid: 0 }; criados.push({ ...o, ...r }); return r; },
    escrever: (id, d) => criados.find(c => c.id === id)?.escritos?.push(d),
    matar: () => {},
    listar: async () => [],
  };
  const montar = (extra = {}, outras = {}) => criarOrquestrador({
    dirFila: path.join(raiz, 'fila'), pastaWorktrees: path.join(raiz, 'wt'),
    lerApp: () => ({ projects: [{ id: 'p1', name: 'Proj', path: repo }], settings: {} }),
    pty: { ...pty, ...extra },
    comandoAgente: (t, proj, o) => ({ file: 'agente-falso', args: [o.continuar ? '--continue' : t.prompt], env: {} }),
    ambienteTeste: async () => ({}),
    matarArvore: async () => {},
    ...outras,
  });
  return { raiz, repo, criados, montar };
}

test('fluxo: worktree → agente → testes → revisão → concluir, sem tocar no projeto principal', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  await o.iniciar();
  await o.comando('definirTestes', 'p1', [{ nome: 'unit', comando: 'npm test' }]);
  const t = await o.comando('criar', { projectId: 'p1', titulo: 'Mudar app', prompt: 'mude o app.txt' });
  const est = () => o.publico().tarefas.find(x => x.id === t.id);

  await esperar(() => est().estado === 'agente');
  const wt = est().worktree;
  assert.strictEqual(wt.branch, '2m/1-mudar-app');
  assert.ok(fs.existsSync(path.join(wt.pasta, 'app.txt')));
  const agente = c.criados.find(x => x.meta?.taskId === t.id);
  assert.strictEqual(path.resolve(agente.cwd), path.resolve(wt.pasta));

  await o.comando('atividade', t.id, 'terminou');
  assert.strictEqual(est().estado, 'agente_terminou');

  fs.writeFileSync(path.join(wt.pasta, 'app.txt'), 'um\nDOIS\ntres\n'); // "o agente" mudou um arquivo
  await o.comando('rodarTestes', t.id);
  const teste = await esperar(() => c.criados.find(x => x.meta?.execId));
  assert.strictEqual(teste.file, 'cmd.exe');
  o.aoDados(teste.id, 'tudo certo\n');
  o.aoSair(teste.id, 0);
  await esperar(() => est().estado === 'aguardando_revisao');
  const exec = o.publico().execucoes.find(e => e.id === teste.meta.execId);
  assert.match(o._store.lerLog(t.id, exec.id).texto, /tudo certo/);

  let rev = await o.comando('revisao', t.id);
  assert.deepStrictEqual(rev.arquivos.map(f => f.path), ['app.txt']);
  assert.ok(rev.avaliacao.pode, rev.avaliacao.motivos.join('; '));

  // mexeu depois dos testes: não conclui
  fs.writeFileSync(path.join(wt.pasta, 'app.txt'), 'um\nDOIS!\ntres\n');
  rev = await o.comando('revisao', t.id);
  assert.match(rev.avaliacao.motivos.join(), /versão anterior/);
  await assert.rejects(o.comando('concluir', t.id), /Ainda não dá/);

  // testa de novo e conclui
  await o.comando('rodarTestes', t.id);
  const t2 = await esperar(() => c.criados.filter(x => x.meta?.execId)[1]);
  o.aoSair(t2.id, 0);
  await esperar(() => est().estado === 'aguardando_revisao');
  const fim = await o.comando('concluir', t.id);
  assert.strictEqual(fim.estado, 'concluida');

  // o projeto principal não mudou: sem commits novos, sem alterações, ainda na main
  assert.strictEqual(sh(c.repo, 'rev-list', '--count', 'HEAD'), '1');
  assert.strictEqual(sh(c.repo, 'status', '--porcelain'), '');
  assert.strictEqual(sh(c.repo, 'branch', '--show-current'), 'main');
  assert.strictEqual(fs.readFileSync(path.join(c.repo, 'app.txt'), 'utf8'), 'um\ndois\ntres\n');
  // e a worktree continua lá, com o trabalho
  assert.strictEqual(fs.readFileSync(path.join(wt.pasta, 'app.txt'), 'utf8'), 'um\nDOIS!\ntres\n');
});

test('teste que falha leva a "testes falharam"; teste de interface espera liberação e o bloqueio', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  await o.iniciar();
  await o.comando('definirTestes', 'p1', [{ nome: 'unit', comando: 'x' }, { nome: 'tela', comando: 'y', tipo: 'interface' }]);
  const a = await o.comando('criar', { projectId: 'p1', titulo: 'A', prompt: 'a' });
  const b = await o.comando('criar', { projectId: 'p1', titulo: 'B', prompt: 'b' });
  const est = (id) => o.publico().tarefas.find(x => x.id === id);
  await esperar(() => est(a.id).estado === 'agente' && est(b.id).estado === 'agente');
  for (const t of [a, b]) { await o.comando('atividade', t.id, 'terminou'); await o.comando('rodarTestes', t.id); }

  const execs = () => o.publico().execucoes;
  const ui = execs().filter(e => e.tipo === 'interface');
  assert.deepStrictEqual(ui.map(e => e.estado), ['aguardando_liberacao', 'aguardando_liberacao']);
  for (const e of ui) await o.comando('liberarExecucao', e.id);
  await esperar(() => execs().filter(e => e.tipo === 'interface' && e.estado === 'executando').length === 1);
  assert.strictEqual(execs().filter(e => e.tipo === 'interface' && e.estado === 'na_fila').length, 1); // o outro espera a área de trabalho
  assert.ok(o.publico().bloqueios.some(x => x.nome === 'desktop:local'));

  // termina o primeiro de interface: o segundo começa
  const sessao = (execId) => c.criados.find(x => x.meta?.execId === execId);
  const primeiro = execs().find(e => e.tipo === 'interface' && e.estado === 'executando');
  await esperar(() => sessao(primeiro.id));
  o.aoSair(sessao(primeiro.id).id, 0);
  await esperar(() => execs().filter(e => e.tipo === 'interface' && e.estado === 'executando' && e.id !== primeiro.id).length === 1);

  // o unit da tarefa A falha
  const unitA = execs().find(e => e.tarefaId === a.id && e.tipo !== 'interface');
  await esperar(() => sessao(unitA.id));
  o.aoSair(sessao(unitA.id).id, 1);
  const uiA = execs().find(e => e.tarefaId === a.id && e.tipo === 'interface');
  if (uiA.estado === 'executando') { await esperar(() => sessao(uiA.id)); o.aoSair(sessao(uiA.id).id, 0); }
  await esperar(() => est(a.id).estado === 'testes_falharam');
});

test('reinício: agente sem processo vira "Interrompida" e só volta com confirmação', { skip: !temGit }, async () => {
  const c = cenario();
  const o1 = c.montar();
  await o1.iniciar();
  const t = await o1.comando('criar', { projectId: 'p1', titulo: 'X', prompt: 'x' });
  await esperar(() => o1.publico().tarefas[0].estado === 'agente');

  // "o app reiniciou" e o processo dos terminais também (não há sessão nenhuma)
  const o2 = c.montar();
  const pub = await o2.iniciar();
  assert.strictEqual(pub.tarefas[0].estado, 'interrompida');
  assert.ok(pub.avisos.some(a => /não roda de novo sozinho/.test(a.texto)));
  const antes = c.criados.length;
  await new Promise(r => setTimeout(r, 200));
  assert.strictEqual(c.criados.length, antes); // nada foi reaberto sozinho
  await o2.comando('repetir', t.id, 'continuar');
  assert.strictEqual(o2.publico().tarefas[0].estado, 'agente');
  assert.deepStrictEqual(c.criados.at(-1).args, ['--continue']);
});

test('dependência: B espera A; com A concluída mas não integrada, pede decisão', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  await o.iniciar();
  const a = await o.comando('criar', { projectId: 'p1', titulo: 'A', prompt: 'a' });
  const b = await o.comando('criar', { projectId: 'p1', titulo: 'B', prompt: 'b', dependeDe: [a.id] });
  const est = (id) => o.publico().tarefas.find(x => x.id === id);
  await esperar(() => est(a.id).estado === 'agente');
  assert.strictEqual(est(b.id).estado, 'bloqueada');

  fs.writeFileSync(path.join(est(a.id).worktree.pasta, 'app.txt'), 'mudado por A\n');
  await o.comando('atividade', a.id, 'terminou');
  await o.comando('rodarTestes', a.id); // projeto sem testes: vai direto para revisão
  await esperar(() => est(a.id).estado === 'aguardando_revisao');
  await o.comando('concluir', a.id, { semTestes: true });

  await esperar(() => est(b.id).estado === 'conflito');
  const d = est(b.id).decisoes.find(x => !x.resolvidaEm);
  assert.strictEqual(d.tipo, 'integracao');
  assert.match(d.texto, /#1/);
  await o.comando('resolverDecisao', b.id, d.id, 'comecar_sem');
  await esperar(() => est(b.id).estado === 'agente');
});

test('conflito: as duas tarefas mudam a mesma linha → decisão pendente impede concluir', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  await o.iniciar();
  const a = await o.comando('criar', { projectId: 'p1', titulo: 'A', prompt: 'a' });
  const b = await o.comando('criar', { projectId: 'p1', titulo: 'B', prompt: 'b' });
  const est = (id) => o.publico().tarefas.find(x => x.id === id);
  await esperar(() => est(a.id).estado === 'agente' && est(b.id).estado === 'agente');
  fs.writeFileSync(path.join(est(a.id).worktree.pasta, 'app.txt'), 'um\nA\ntres\n');
  fs.writeFileSync(path.join(est(b.id).worktree.pasta, 'app.txt'), 'um\nB\ntres\n');
  const lista = await o.comando('verificarConflitos', b.id);
  assert.deepStrictEqual(lista.map(x => [x.arquivo, x.com, x.simulacao]), [['app.txt', 'tarefa #1', 'conflita']]);
  const d = est(b.id).decisoes.find(x => !x.resolvidaEm && x.tipo === 'conflito');
  assert.ok(d);
  await o.comando('resolverDecisao', b.id, d.id, 'seguir');
  assert.ok(est(b.id).conflitos.every(x => x.aceito));
});

test('quadro: Programador e depois Testador trabalham no mesmo cartão, na mesma worktree, com as instruções de cada um', { skip: !temGit }, async () => {
  const c = cenario();
  const chamadas = [];
  const o = c.montar({}, {
    comandoAgente: (t, proj, opc) => { chamadas.push({ agente: t.agente, papel: opc.papel, anteriores: opc.anteriores, pasta: opc.pasta }); return { file: 'agente-falso', args: [t.prompt], env: {} }; },
  });
  await o.iniciar();
  const [dev, qa] = await o.comando('definirAgentes', 'p1', [
    { nome: 'Programador', ferramenta: 'claude', instrucoes: 'implemente' },
    { nome: 'Testador', ferramenta: 'codex', podeEditar: false, instrucoes: 'teste sem corrigir' },
  ]);
  const t = await o.comando('criar', { projectId: 'p1', titulo: 'Login', prompt: 'arrumar o login', enfileirar: false, coluna: 'entrada' });
  const est = () => o.publico().tarefas.find(x => x.id === t.id);
  await new Promise(r => setTimeout(r, 150));
  assert.strictEqual(est().estado, 'rascunho'); // cartão na Entrada não roda sozinho
  assert.strictEqual(c.criados.length, 0);

  await o.comando('mover', t.id, dev.id);
  await o.comando('chamarAgente', t.id);
  await esperar(() => est().estado === 'agente');
  const wt = est().worktree;
  assert.strictEqual(chamadas[0].papel.nome, 'Programador');
  assert.strictEqual(chamadas[0].agente, 'claude');
  assert.deepStrictEqual(chamadas[0].anteriores, []);
  assert.strictEqual(c.criados.at(-1).meta.worktree.branch, wt.branch); // a aba sabe que está numa worktree

  // enquanto o agente trabalha, o cartão não muda de lista
  await assert.rejects(o.comando('mover', t.id, qa.id), /pare antes/);
  fs.writeFileSync(path.join(wt.pasta, 'app.txt'), 'um\nDOIS\ntres\n');
  await o.comando('atividade', t.id, 'terminou');
  assert.strictEqual(est().estado, 'agente_terminou');

  await o.comando('mover', t.id, qa.id);
  await o.comando('chamarAgente', t.id);
  assert.strictEqual(est().estado, 'agente');
  assert.strictEqual(chamadas.length, 2);
  assert.strictEqual(chamadas[1].papel.nome, 'Testador');
  assert.strictEqual(chamadas[1].papel.podeEditar, false);
  assert.strictEqual(chamadas[1].agente, 'codex');
  assert.deepStrictEqual(chamadas[1].anteriores, ['Programador']);
  assert.strictEqual(path.resolve(chamadas[1].pasta), path.resolve(wt.pasta)); // mesma worktree: vê o que o primeiro fez
  assert.strictEqual(est().worktree.branch, wt.branch);
  assert.strictEqual(fs.readFileSync(path.join(wt.pasta, 'app.txt'), 'utf8'), 'um\nDOIS\ntres\n');

  // o projeto principal não foi tocado
  assert.strictEqual(sh(c.repo, 'status', '--porcelain'), '');
  assert.strictEqual(sh(c.repo, 'rev-list', '--count', 'HEAD'), '1');
  // e o caminho do cartão ficou no diário
  const acoes = (await o.comando('eventos', t.id)).map(e => e.acao).filter(Boolean);
  assert.ok(acoes.some(a => /Entrada → Programador/.test(a)));
  assert.ok(acoes.some(a => /Programador → Testador/.test(a)));
});

test('quadro: chamar de novo um cartão interrompido pede confirmação', { skip: !temGit }, async () => {
  const c = cenario();
  const o1 = c.montar();
  await o1.iniciar();
  const [dev] = await o1.comando('definirAgentes', 'p1', [{ nome: 'Programador' }]);
  const t = await o1.comando('criar', { projectId: 'p1', prompt: 'x', enfileirar: false, coluna: dev.id });
  await o1.comando('chamarAgente', t.id);
  await esperar(() => o1.publico().tarefas[0].estado === 'agente');
  const o2 = c.montar(); // reiniciou sem as sessões
  await o2.iniciar();
  assert.strictEqual(o2.publico().tarefas[0].estado, 'interrompida');
  await assert.rejects(o2.comando('chamarAgente', t.id), /confirmação/);
  await o2.comando('chamarAgente', t.id, { confirmado: true });
  assert.strictEqual(o2.publico().tarefas[0].estado, 'agente');
});
