// Roda em repositórios Git temporários (nunca no repositório do app).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { criarWorktrees } = require('../fila/worktree');

const temGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const W = criarWorktrees();
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo() {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-wt-'));
  const dir = path.join(raiz, 'proj');
  fs.mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.email', 'teste@example.invalid');
  sh(dir, 'config', 'user.name', 'Teste');
  sh(dir, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'linha 1\nlinha 2\nlinha 3\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x"}\n');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"v":1}\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'inicio');
  return { raiz, dir, wt: (n) => path.join(raiz, 'wt', String(n)) };
}

test('cria worktree com branch própria; o projeto principal não muda', { skip: !temGit }, async () => {
  const r = repo();
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'mexido localmente\n'); // alteração não commitada do usuário
  const info = await W.criar({ repo: r.dir, branch: '2m/1-teste', pasta: r.wt(1) });
  assert.strictEqual(info.baseRef, 'main');
  assert.match(info.avisos.join(), /não commitadas/);
  assert.strictEqual(fs.readFileSync(path.join(r.wt(1), 'a.txt'), 'utf8'), 'linha 1\nlinha 2\nlinha 3\n');
  assert.strictEqual(fs.readFileSync(path.join(r.dir, 'a.txt'), 'utf8'), 'mexido localmente\n'); // preservada
  assert.strictEqual(sh(r.dir, 'branch', '--show-current'), 'main');
  assert.strictEqual(sh(r.wt(1), 'branch', '--show-current'), '2m/1-teste');
});

test('recusa branch existente, pasta existente e base inválida sem criar nada', { skip: !temGit }, async () => {
  const r = repo();
  sh(r.dir, 'branch', '2m/1-ja-existe');
  let v = await W.verificarAntes({ repo: r.dir, branch: '2m/1-ja-existe', pasta: r.wt(1) });
  assert.strictEqual(v.ok, false); assert.match(v.erros.join(), /já existe/);
  fs.mkdirSync(r.wt(2), { recursive: true });
  v = await W.verificarAntes({ repo: r.dir, branch: '2m/2-x', pasta: r.wt(2) });
  assert.match(v.erros.join(), /pasta .* já existe/);
  v = await W.verificarAntes({ repo: r.dir, base: 'nao-existe', branch: '2m/3-x', pasta: r.wt(3) });
  assert.match(v.erros.join(), /não é um commit/);
  v = await W.verificarAntes({ repo: r.dir, branch: 'nome..ruim', pasta: r.wt(4) });
  assert.match(v.erros.join(), /não é um nome de branch/);
  await assert.rejects(W.criar({ repo: r.dir, branch: '2m/1-ja-existe', pasta: r.wt(5) }));
  assert.ok(!fs.existsSync(r.wt(5)));
  const naoRepo = fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-norepo-'));
  assert.match((await W.verificarAntes({ repo: naoRepo })).erros.join(), /não é um repositório/);
});

test('impressão digital muda com edição e arquivo novo; arquivos alterados e diff', { skip: !temGit }, async () => {
  const r = repo();
  const info = await W.criar({ repo: r.dir, branch: '2m/1-x', pasta: r.wt(1) });
  const h0 = await W.impressao(r.wt(1));
  assert.strictEqual(await W.impressao(r.wt(1)), h0);
  fs.writeFileSync(path.join(r.wt(1), 'a.txt'), 'linha 1\nMUDOU\nlinha 3\n');
  const h1 = await W.impressao(r.wt(1));
  assert.notStrictEqual(h1, h0);
  fs.writeFileSync(path.join(r.wt(1), 'novo.txt'), 'oi\n');
  const h2 = await W.impressao(r.wt(1));
  assert.notStrictEqual(h2, h1);
  fs.writeFileSync(path.join(r.wt(1), 'novo.txt'), 'oi de novo\n');
  assert.notStrictEqual(await W.impressao(r.wt(1)), h2); // conteúdo do arquivo novo conta
  const arqs = await W.arquivosAlterados(r.wt(1), info.baseSha);
  assert.deepStrictEqual(arqs.map(a => `${a.status} ${a.path}`), ['M a.txt', 'N novo.txt']);
  assert.match(await W.diffArquivo(r.wt(1), info.baseSha, 'a.txt'), /\+MUDOU/);
  assert.match(await W.diffArquivo(r.wt(1), info.baseSha, 'novo.txt'), /\+oi de novo/);
});

test('node_modules entra por junção quando o lockfile é igual; diferente vira pendência', { skip: !temGit }, async () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'node_modules', 'pacote'), { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'node_modules', 'pacote', 'index.js'), '1');
  const a = await W.criar({ repo: r.dir, branch: '2m/1-a', pasta: r.wt(1) });
  const l1 = await W.ligarDependencias({ top: a.top, pasta: a.pasta });
  assert.deepStrictEqual(l1, { ligados: ['node_modules'], pendencias: [] });
  assert.ok(fs.lstatSync(path.join(a.pasta, 'node_modules')).isSymbolicLink());
  assert.deepStrictEqual(await W.status(a.pasta), []); // ignorado: não aparece como alteração

  fs.writeFileSync(path.join(r.dir, 'package-lock.json'), '{"v":2}\n'); // lockfile do principal mudou
  const b = await W.criar({ repo: r.dir, branch: '2m/2-b', pasta: r.wt(2) });
  const l2 = await W.ligarDependencias({ top: b.top, pasta: b.pasta });
  assert.deepStrictEqual(l2.ligados, []);
  assert.match(l2.pendencias.join(), /package-lock\.json mudou/);
  assert.ok(!fs.existsSync(path.join(b.pasta, 'node_modules')));
});

test('remover: recusa worktree com alterações; limpa remove sem apagar o node_modules principal', { skip: !temGit }, async () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'node_modules', 'p'), { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'node_modules', 'p', 'i.js'), '1');
  const a = await W.criar({ repo: r.dir, branch: '2m/1-a', pasta: r.wt(1) });
  await W.ligarDependencias({ top: a.top, pasta: a.pasta });
  fs.writeFileSync(path.join(a.pasta, 'a.txt'), 'trabalho do agente\n');
  const recusa = await W.remover({ top: a.top, pasta: a.pasta });
  assert.strictEqual(recusa.ok, false);
  assert.strictEqual(fs.readFileSync(path.join(a.pasta, 'a.txt'), 'utf8'), 'trabalho do agente\n');
  sh(a.pasta, 'checkout', '--', 'a.txt'); // o teste (não o app) desfaz para simular uma worktree limpa
  const ok = await W.remover({ top: a.top, pasta: a.pasta });
  assert.ok(ok.ok, ok.log);
  assert.ok(!fs.existsSync(a.pasta));
  assert.ok(fs.existsSync(path.join(r.dir, 'node_modules', 'p', 'i.js')));
  assert.strictEqual(sh(r.dir, 'branch', '--list', '2m/1-a'), '2m/1-a'); // a branch fica
});

test('simulação de mesclagem e mudanças já integradas', { skip: !temGit }, async () => {
  const r = repo();
  const a = await W.criar({ repo: r.dir, branch: '2m/1-a', pasta: r.wt(1) });
  const base = await W.conteudoNoCommit(r.dir, a.baseSha, 'a.txt');
  const sim = (nosso, deles) => W.simularArquivo({ cwd: r.dir, base, nosso: nosso && Buffer.from(nosso), deles: deles && Buffer.from(deles) });
  assert.strictEqual(await sim('linha 1\nlinha 2\nlinha 3\nfim\n', 'inicio\nlinha 1\nlinha 2\nlinha 3\n'), 'sem_conflito');
  assert.strictEqual(await sim('linha 1\nX\nlinha 3\n', 'linha 1\nY\nlinha 3\n'), 'conflita');
  assert.strictEqual(await sim(null, 'linha 1\nY\nlinha 3\n'), 'conflita');
  // arquivo que não existia na base e só um lado criou: sem conflito
  assert.strictEqual(await W.simularArquivo({ cwd: r.dir, base: null, nosso: null, deles: Buffer.from('novo\n') }), 'sem_conflito');
  assert.strictEqual(await sim(null, 'linha 1\r\nlinha 2\r\nlinha 3\r\n'), 'sem_conflito'); // só fim de linha
  assert.strictEqual(await sim('a\0b', 'a\0c'), 'desconhecido');

  fs.writeFileSync(path.join(a.pasta, 'a.txt'), 'linha 1\nNOVA\nlinha 3\n');
  assert.deepStrictEqual(await W.mudancasPresentes({ pasta: a.pasta, baseSha: a.baseSha, top: r.dir }), { integrada: false, faltando: ['a.txt'] });
  fs.writeFileSync(path.join(r.dir, 'a.txt'), 'linha 1\nNOVA\nlinha 3\n'); // o usuário integra à mão
  sh(r.dir, 'commit', '-q', '-am', 'integra');
  assert.deepStrictEqual(await W.mudancasPresentes({ pasta: a.pasta, baseSha: a.baseSha, top: r.dir }), { integrada: true, faltando: [] });
  assert.deepStrictEqual(await W.mudouEntre(r.dir, a.baseSha, 'main'), ['a.txt']);
});
