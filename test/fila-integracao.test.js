// Estado de integração (fila/integracao.js) com repositórios Git temporários de verdade.
// Cada cenário monta a situação com comandos Git comuns e confere o que a detecção comprova.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { criarWorktrees } = require('../fila/worktree');
const { verificarIntegracao } = require('../fila/integracao');

const temGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const W = criarWorktrees();
const escrever = (dir, f, txt) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), txt); };
const commitar = (dir, msg) => { sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', msg); };

// repositório com main + uma worktree de tarefa (branch 2m/1-t) criada pelo mesmo código da fila
async function cenario() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-int-'));
  const repo = path.join(raiz, 'proj');
  fs.mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  sh(repo, 'config', 'user.email', 'teste@example.invalid');
  sh(repo, 'config', 'user.name', 'Teste');
  sh(repo, 'config', 'core.autocrlf', 'false');
  escrever(repo, 'a.txt', 'um\ndois\ntres\nquatro\ncinco\n');
  escrever(repo, 'b.txt', 'b1\nb2\nb3\n');
  commitar(repo, 'inicio');
  const wt = await W.criar({ repo, base: 'HEAD', branch: '2m/1-t', pasta: path.join(raiz, 'wt', '1') });
  const verificar = (extra = {}) => verificarIntegracao(W, { top: wt.top, pasta: wt.pasta, branch: wt.branch, baseSha: wt.baseSha, destino: 'main', ...extra });
  return { raiz, repo, wt, verificar };
}

test('sem nenhuma alteração: nada para mesclar', { skip: !temGit }, async () => {
  const c = await cenario();
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'sem_mudancas');
  assert.strictEqual(r.destino, 'main');
});

test('alterações não commitadas na worktree: pendente (e o repositório não muda)', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  escrever(c.wt.pasta, 'novo.txt', 'novo\n');
  const antes = [sh(c.repo, 'rev-parse', 'HEAD'), sh(c.repo, 'status', '--porcelain'), sh(c.wt.pasta, 'status', '--porcelain')];
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'pendente');
  assert.strictEqual(r.naoCommitadas, 2);
  assert.deepStrictEqual(r.pendentes.sort(), ['a.txt', 'novo.txt']);
  assert.strictEqual(r.origem, 'worktree');
  // só leitura: nada mudou no projeto nem na worktree
  assert.deepStrictEqual([sh(c.repo, 'rev-parse', 'HEAD'), sh(c.repo, 'status', '--porcelain'), sh(c.wt.pasta, 'status', '--porcelain')], antes);
});

test('commit na branch e merge --no-ff em main: mesclada pelo histórico', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'tarefa');
  assert.strictEqual((await c.verificar()).estado, 'pendente'); // commitado, mas ainda não em main
  sh(c.repo, 'merge', '--no-ff', '-q', '-m', 'merge', '2m/1-t');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.metodo, 'merge');
});

test('fast-forward e depois main muda o mesmo arquivo: continua mesclada, com aviso', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'tarefa');
  sh(c.repo, 'merge', '--ff-only', '-q', '2m/1-t');
  escrever(c.repo, 'a.txt', 'um\nDOIS\ntres\nquatro\nCINCO\n');
  commitar(c.repo, 'depois');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.metodo, 'merge');
  assert.ok(r.avisos.some(a => /mudaram no destino depois/.test(a)));
});

test('merge --squash: mesclada pelo conteúdo; se main mudar depois, pelo patch equivalente', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'parte 1');
  escrever(c.wt.pasta, 'b.txt', 'b1\nB2\nb3\n');
  commitar(c.wt.pasta, 'parte 2');
  sh(c.repo, 'merge', '--squash', '-q', '2m/1-t');
  sh(c.repo, 'commit', '-q', '-m', 'squash da tarefa');
  let r = await c.verificar();
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.metodo, 'conteudo');
  // main continua: o conteúdo não bate mais, mas o commit de squash tem o mesmo patch
  escrever(c.repo, 'a.txt', 'um\nDOIS\ntres\nquatro\nCINCO\n');
  commitar(c.repo, 'depois');
  r = await c.verificar();
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.metodo, 'squash');
});

test('cherry-pick dos commits em main (que já tinha andado): mesclada por commits equivalentes', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.repo, 'c.txt', 'outro trabalho\n');
  commitar(c.repo, 'main andou');
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'tarefa 1');
  escrever(c.wt.pasta, 'b.txt', 'b1\nB2\nb3\n');
  commitar(c.wt.pasta, 'tarefa 2');
  sh(c.repo, 'cherry-pick', `${c.wt.baseSha}..2m/1-t`);
  escrever(c.repo, 'b.txt', 'b1\nB2\nb3\nb4\n');
  commitar(c.repo, 'mexeu depois'); // o conteúdo de b.txt não bate mais
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.metodo, 'cherry_pick');
});

test('main mudou a mesma linha de outro jeito: em conflito, com o arquivo apontado', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.repo, 'a.txt', 'um\nDois-main\ntres\nquatro\ncinco\n');
  commitar(c.repo, 'main');
  escrever(c.wt.pasta, 'a.txt', 'um\nDois-tarefa\ntres\nquatro\ncinco\n');
  escrever(c.wt.pasta, 'b.txt', 'b1\nB2\nb3\n');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'conflito');
  assert.deepStrictEqual(r.conflitantes, ['a.txt']);
  assert.deepStrictEqual(r.pendentes.sort(), ['a.txt', 'b.txt']);
});

test('main mudou outra parte: pendente sem conflito', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.repo, 'a.txt', 'um\ndois\ntres\nquatro\nCINCO\n');
  commitar(c.repo, 'main');
  escrever(c.wt.pasta, 'a.txt', 'UM\ndois\ntres\nquatro\ncinco\n');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'pendente');
  assert.deepStrictEqual(r.conflitantes, []);
});

test('copiado para a pasta principal mas não commitado em main: pendente, com aviso', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  escrever(c.repo, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n'); // "integrou" copiando, sem commit
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'pendente');
  assert.ok(r.avisos.some(a => /iguais na pasta do projeto principal, mas não foram commitados/.test(a)), r.avisos.join(' | '));
  commitar(c.repo, 'copiado'); // agora está em main
  assert.strictEqual((await c.verificar()).estado, 'mesclada');
});

test('commits já mesclados mas a worktree tem mais alterações não commitadas: pendente', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'tarefa');
  sh(c.repo, 'merge', '--no-ff', '-q', '-m', 'merge', '2m/1-t');
  escrever(c.wt.pasta, 'b.txt', 'b1\nB2\nb3\n');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'pendente');
  assert.deepStrictEqual(r.pendentes, ['b.txt']);
  assert.ok(r.avisos.some(a => /já estão em “main”, mas há 1 alteração/.test(a)));
});

test('worktree removida: compara pela branch; branch apagada depois do merge: pelo commit registrado', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.wt.pasta, 'tarefa');
  const ponta = sh(c.wt.pasta, 'rev-parse', 'HEAD');
  sh(c.repo, 'worktree', 'remove', c.wt.pasta);
  let r = await c.verificar();
  assert.strictEqual(r.estado, 'pendente');
  assert.strictEqual(r.origem, 'branch');
  sh(c.repo, 'merge', '--no-ff', '-q', '-m', 'merge', '2m/1-t');
  sh(c.repo, 'branch', '-d', '2m/1-t');
  r = await c.verificar();
  assert.strictEqual(r.estado, 'desconhecido'); // sem worktree, sem branch, sem commit registrado
  assert.match(r.motivo, /não existem mais/);
  r = await c.verificar({ pontaConhecida: ponta });
  assert.strictEqual(r.estado, 'mesclada');
  assert.strictEqual(r.origem, 'commit_registrado');
});

test('destino que não existe ou não foi definido: impossível determinar', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'x\n');
  let r = await c.verificar({ destino: 'nao-existe' });
  assert.strictEqual(r.estado, 'desconhecido');
  assert.match(r.motivo, /não existe/);
  r = await c.verificar({ destino: null });
  assert.strictEqual(r.estado, 'desconhecido');
  assert.match(r.motivo, /não há branch de destino/);
  r = await c.verificar({ destino: '2m/1-t' });
  assert.strictEqual(r.estado, 'desconhecido');
  // outra branch qualquer serve de destino
  sh(c.repo, 'branch', 'dev');
  assert.strictEqual((await c.verificar({ destino: 'dev' })).destino, 'dev');
});

test('arquivo novo não rastreado fora do destino impede declarar squash', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.wt.pasta, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  escrever(c.wt.pasta, 'novo.txt', 'só na worktree\n');
  // em main entra só a parte rastreada (mesmo patch), e depois main muda a.txt
  escrever(c.repo, 'a.txt', 'um\nDOIS\ntres\nquatro\ncinco\n');
  commitar(c.repo, 'parte rastreada');
  escrever(c.repo, 'a.txt', 'um\nDOIS\ntres\nquatro\nCINCO\n');
  commitar(c.repo, 'depois');
  const r = await c.verificar();
  assert.notStrictEqual(r.estado, 'mesclada');
  assert.ok(r.pendentes.includes('novo.txt'));
});

test('o mesmo arquivo novo criado em main e na tarefa com conteúdos diferentes: conflito', { skip: !temGit }, async () => {
  const c = await cenario();
  escrever(c.repo, 'config.json', '{ "porta": 8000 }\n');
  commitar(c.repo, 'main cria');
  escrever(c.wt.pasta, 'config.json', '{ "porta": 9000 }\n');
  const r = await c.verificar();
  assert.strictEqual(r.estado, 'conflito');
  assert.deepStrictEqual(r.conflitantes, ['config.json']);
});
