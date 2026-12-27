// Fluxo automático entre agentes de ponta a ponta: repositório Git temporário e um "pty-host" de mentira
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
const dormir = (ms) => new Promise(r => setTimeout(r, ms));
const esperar = async (cond, ms = 15000) => {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { const v = await cond(); if (v) return v; await dormir(25); }
  throw new Error('tempo esgotado esperando a condição');
};

function cenario() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-fluxo-'));
  const repo = path.join(raiz, 'proj');
  fs.mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 'teste@example.invalid');
  sh(repo, 'config', 'user.name', 'Teste');
  sh(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'app.txt'), 'um\ndois\ntres\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'inicio');
  const criados = [];   // sessões abertas (o "pty-host" continua com elas entre reinícios do app)
  const chamadas = [];  // o que o app pediu para cada agente
  let proximo = 1;
  const montar = () => criarOrquestrador({
    dirFila: path.join(raiz, 'fila'), pastaWorktrees: path.join(raiz, 'wt'),
    lerApp: () => ({ projects: [{ id: 'p1', name: 'Proj', path: repo }], settings: {} }),
    pty: {
      criar: async (o) => { const r = { id: proximo++, pid: 0 }; criados.push({ ...o, ...r, alive: true }); return r; },
      escrever: () => {},
      matar: (id) => { const c = criados.find(x => x.id === id); if (c) c.alive = false; },
      listar: async () => criados.map(c => ({ id: c.id, alive: c.alive, code: c.alive ? null : 0, meta: c.meta, buf: c.buf || '' })),
    },
    comandoAgente: (t, proj, o) => { chamadas.push({ agente: t.agente, papel: o.papel?.nome, etapa: o.etapa, pasta: o.pasta, continuar: o.continuar }); return { file: 'agente-falso', args: [], env: {} }; },
    ambienteTeste: async () => ({}),
    matarArvore: async () => {},
  });
  return { raiz, repo, criados, chamadas, montar };
}

// três agentes ligados em sequência, um cartão chamado no Programador
async function comFluxo(c, o, { testes = false, testesProjeto = [] } = {}) {
  await o.iniciar();
  if (testesProjeto.length) await o.comando('definirTestes', 'p1', testesProjeto);
  const [dev, qa, rev] = await o.comando('definirAgentes', 'p1', [
    { nome: 'Programador', ferramenta: 'claude' },
    { nome: 'Testador', ferramenta: 'codex', podeEditar: false },
    { nome: 'Revisor', ferramenta: 'claude', podeEditar: false },
  ]);
  await o.comando('definirFluxo', 'p1', { conexoes: [{ de: dev.id, para: qa.id, testes }, { de: qa.id, para: rev.id, testes }] });
  const t = await o.comando('criar', { projectId: 'p1', titulo: 'Login', prompt: 'arrumar o login', enfileirar: false, coluna: dev.id });
  return { dev, qa, rev, t };
}
const sessaoAtual = (c, o, id) => c.criados.find(x => x.id === o.publico().tarefas.find(t => t.id === id).sessao?.ptyId);
const etapa = (o, id) => o.publico().tarefas.find(t => t.id === id).trabalhos.at(-1);
// o agente escreve o resultado na tela (com cores, como no terminal) e para de trabalhar
async function agenteTermina(c, o, id, resultado, { parar = true } = {}) {
  const s = sessaoAtual(c, o, id);
  o.aoDados(s.id, `\x1b[1m● Feito.\x1b[0m\r\n${etapa(o, id).codigo}:${resultado}\r\n`);
  if (parar) await o.comando('atividade', id, 'terminou', s.id);
}

test('fluxo: Programador → Testador → Revisor sozinhos, na mesma worktree, cada um na sua sessão; termina na sua revisão', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { t } = await comFluxo(c, o);
  const est = () => o.publico().tarefas.find(x => x.id === t.id);
  await o.comando('chamarAgente', t.id);
  await esperar(() => est().estado === 'agente');
  const wt = est().worktree;
  assert.strictEqual(c.chamadas[0].papel, 'Programador');
  assert.strictEqual(c.chamadas[0].etapa.codigo, etapa(o, t.id).codigo); // o agente recebe o código da etapa
  assert.strictEqual(c.chamadas[0].etapa.proximo, 'Testador');
  assert.strictEqual(c.criados[0].meta.etapaId, etapa(o, t.id).id);

  fs.writeFileSync(path.join(wt.pasta, 'app.txt'), 'um\nDOIS\ntres\n');
  await agenteTermina(c, o, t.id, 'OK');
  await esperar(() => c.chamadas.length === 2 && est().estado === 'agente');
  assert.strictEqual(c.chamadas[1].papel, 'Testador');
  assert.strictEqual(c.chamadas[1].agente, 'codex');
  assert.strictEqual(path.resolve(c.chamadas[1].pasta), path.resolve(wt.pasta));
  assert.strictEqual(c.criados.length, 2);
  assert.match(c.criados[1].meta.title, /⛓ .*Testador/); // a aba diz que foi o fluxo que abriu
  assert.notStrictEqual(c.chamadas[1].etapa.codigo, c.chamadas[0].etapa.codigo);

  await agenteTermina(c, o, t.id, 'OK');
  await esperar(() => c.chamadas.length === 3 && est().estado === 'agente');
  assert.strictEqual(c.chamadas[2].papel, 'Revisor');
  assert.strictEqual(c.chamadas[2].etapa.proximo, null);
  await agenteTermina(c, o, t.id, 'OK');
  await esperar(() => etapa(o, t.id).desfecho === 'fim');
  await dormir(200);
  assert.strictEqual(est().estado, 'agente_terminou'); // não conclui sozinho
  assert.strictEqual(c.criados.length, 3);
  assert.deepStrictEqual(est().trabalhos.map(x => [x.nome, x.resultado, x.desfecho, x.automatico]), [
    ['Programador', 'ok', 'avancou', false], ['Testador', 'ok', 'avancou', true], ['Revisor', 'ok', 'fim', true]]);
  assert.deepStrictEqual(est().trabalhos.map(x => x.ptyId), [1, 2, 3]); // cada etapa com a sua sessão
  // o projeto principal não foi tocado: sem commit, merge nem mudança
  assert.strictEqual(sh(c.repo, 'status', '--porcelain'), '');
  assert.strictEqual(sh(c.repo, 'rev-list', '--count', 'HEAD'), '1');
  assert.strictEqual(sh(wt.pasta, 'rev-list', '--count', 'HEAD'), '1');
  const acoes = (await o.comando('eventos', t.id)).map(e => e.acao).filter(Boolean);
  assert.ok(acoes.some(a => /fluxo: Programador → Testador \(automático\)/.test(a)));
  assert.ok(acoes.some(a => /fluxo terminou em Revisor/.test(a)));
});

test('fluxo: FALHOU para com o motivo; você confirma e segue; sessão antiga não mexe no cartão', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { t } = await comFluxo(c, o);
  const est = () => o.publico().tarefas.find(x => x.id === t.id);
  await o.comando('chamarAgente', t.id);
  await esperar(() => est().estado === 'agente');
  await agenteTermina(c, o, t.id, 'FALHOU o login ainda aceita senha vazia');
  await esperar(() => est().fluxoParada);
  assert.match(est().fluxoParada.motivo, /Programador informou que a etapa falhou: o login ainda aceita senha vazia/);
  await dormir(200);
  assert.strictEqual(c.criados.length, 1); // não abriu o Testador

  await o.comando('confirmarEtapa', t.id);
  await esperar(() => c.criados.length === 2 && est().estado === 'agente');
  assert.strictEqual(etapa(o, t.id).nome, 'Testador');
  // a aba do Programador (etapa anterior) ainda aberta: o que ela mostra não muda o cartão
  await o.comando('atividade', t.id, 'terminou', c.criados[0].id);
  assert.strictEqual(est().estado, 'agente');
  o.aoDados(c.criados[0].id, `${est().trabalhos[0].codigo}:OK\r\n`);
  await dormir(100);
  assert.strictEqual(etapa(o, t.id).resultado, null);
});

test('fluxo: silêncio e sessão encerrada não contam como sucesso', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { t } = await comFluxo(c, o);
  const est = () => o.publico().tarefas.find(x => x.id === t.id);
  await o.comando('chamarAgente', t.id);
  await esperar(() => est().estado === 'agente');
  // parou sem escrever o código
  await o.comando('atividade', t.id, 'terminou', sessaoAtual(c, o, t.id).id);
  await esperar(() => est().fluxoParada);
  assert.strictEqual(est().fluxoParada.causa, 'sem_resultado');
  // você volta a conversar, ele trabalha e a sessão cai sem OK
  await o.comando('atividade', t.id, 'trabalhando', sessaoAtual(c, o, t.id).id);
  assert.strictEqual(est().estado, 'agente');
  o.aoSair(sessaoAtual(c, o, t.id).id, 1);
  await esperar(() => est().fluxoParada?.causa === 'falha');
  assert.match(est().fluxoParada.motivo, /sessão de Programador foi encerrada \(código 1\) sem informar o resultado/);
  await dormir(200);
  assert.strictEqual(c.criados.length, 1);
});

test('fluxo: testes da conexão falham → para; passando de novo → segue sozinho', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { t } = await comFluxo(c, o, { testes: true, testesProjeto: [{ nome: 'unit', comando: 'npm test' }] });
  const est = () => o.publico().tarefas.find(x => x.id === t.id);
  const sessaoTeste = (n) => c.criados.filter(x => x.meta?.execId)[n];
  await o.comando('chamarAgente', t.id);
  await esperar(() => est().estado === 'agente');
  await agenteTermina(c, o, t.id, 'OK');
  const t1 = await esperar(() => sessaoTeste(0));
  o.aoSair(t1.id, 1);
  await esperar(() => est().fluxoParada?.causa === 'testes');
  assert.match(est().fluxoParada.motivo, /testes falharam depois de Programador: unit/);
  assert.strictEqual(c.criados.filter(x => !x.meta?.execId).length, 1);

  await o.comando('rodarTestes', t.id);
  const t2 = await esperar(() => sessaoTeste(1));
  o.aoSair(t2.id, 0);
  await esperar(() => c.chamadas.length === 2 && est().estado === 'agente');
  assert.strictEqual(etapa(o, t.id).nome, 'Testador');
});

test('fluxo: respeita o limite de agentes e a pausa do fluxo', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { dev, t } = await comFluxo(c, o);
  await o.comando('configurar', { maxAgentes: 1 });
  const est = (id) => o.publico().tarefas.find(x => x.id === id);
  await o.comando('chamarAgente', t.id);
  await esperar(() => est(t.id).estado === 'agente');
  await o.comando('pausarFluxo', 'p1', true);
  await agenteTermina(c, o, t.id, 'OK');
  await dormir(300);
  assert.strictEqual(est(t.id).estado, 'agente_terminou'); // pausado: espera
  assert.strictEqual(c.criados.length, 1);

  // outro cartão ocupa a única vaga; retomar o fluxo põe o primeiro na fila, mas ele espera a vaga
  const b = await o.comando('criar', { projectId: 'p1', titulo: 'B', prompt: 'b', enfileirar: false, coluna: dev.id });
  await o.comando('chamarAgente', b.id);
  await esperar(() => est(b.id).estado === 'agente');
  await o.comando('pausarFluxo', 'p1', false);
  await esperar(() => est(t.id).estado === 'na_fila');
  await dormir(300);
  assert.strictEqual(est(t.id).estado, 'na_fila');
  assert.strictEqual(c.criados.length, 2);
  await o.comando('pausarFluxoCartao', b.id, true); // B não segue sozinho
  await agenteTermina(c, o, b.id, 'OK');
  await esperar(() => est(t.id).estado === 'agente'); // vagou: o Testador do primeiro começa
  assert.strictEqual(c.criados.length, 3);
  assert.strictEqual(est(b.id).estado, 'agente_terminou');
});

test('fluxo e reinício: OK escrito com o app fechado segue uma vez só, e reabrir de novo não duplica', { skip: !temGit }, async () => {
  const c = cenario();
  const o1 = c.montar();
  const { t } = await comFluxo(c, o1);
  await o1.comando('chamarAgente', t.id);
  await esperar(() => o1.publico().tarefas[0].estado === 'agente');
  const codigo = etapa(o1, t.id).codigo;
  // o app fecha; o agente termina enquanto isso (o terminal guarda a tela)
  c.criados[0].buf = `trabalhando…\r\n${codigo}:OK\r\n`;
  const o2 = c.montar();
  await o2.iniciar();
  await esperar(() => etapa(o2, t.id).resultado === 'ok');
  assert.strictEqual(c.criados.length, 1); // ainda não: o agente não parou de trabalhar para o app
  await o2.comando('atividade', t.id, 'terminou', c.criados[0].id);
  await esperar(() => c.criados.length === 2);

  // reinicia de novo com o Testador rodando: nada é aberto outra vez
  const o3 = c.montar();
  await o3.iniciar();
  await dormir(400);
  assert.strictEqual(c.criados.length, 2);
  const tr = o3.publico().tarefas[0];
  assert.strictEqual(tr.estado, 'agente');
  assert.deepStrictEqual(tr.trabalhos.map(x => x.nome), ['Programador', 'Testador']);

  // e reinício que perdeu a sessão: interrompido, o fluxo para com o motivo e nada recomeça sozinho
  for (const s of c.criados) s.alive = false;
  const o4 = c.montar();
  await o4.iniciar();
  await esperar(() => o4.publico().tarefas[0].fluxoParada);
  assert.strictEqual(o4.publico().tarefas[0].fluxoParada.causa, 'falha');
  await dormir(200);
  assert.strictEqual(c.criados.length, 2);
});

test('fluxo: ciclo nas conexões é recusado pelo orquestrador', { skip: !temGit }, async () => {
  const c = cenario();
  const o = c.montar();
  const { dev, qa, rev } = await comFluxo(c, o);
  await assert.rejects(o.comando('definirFluxo', 'p1', { conexoes: [{ de: dev.id, para: qa.id }, { de: qa.id, para: rev.id }, { de: rev.id, para: dev.id }] }), /ciclo/);
  assert.strictEqual(o.publico().fluxosPorProjeto.p1.conexoes.length, 2); // ficou como estava
});
