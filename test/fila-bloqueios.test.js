const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { criarBloqueios, nomeArquivo, pidVivo } = require('../fila/bloqueios');

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-lock-'));

test('exclusivo: o segundo não consegue enquanto o primeiro segura', () => {
  const b = criarBloqueios(pasta());
  const a1 = b.adquirir('desktop:local', { execId: 'e1' });
  assert.ok(a1.ok);
  const a2 = b.adquirir('desktop:local', { execId: 'e2' });
  assert.strictEqual(a2.ok, false);
  assert.strictEqual(a2.info.dono.execId, 'e1');
  assert.strictEqual(b.consultar('desktop:local').dono.execId, 'e1');
});

test('só quem tem o token libera', () => {
  const b = criarBloqueios(pasta());
  const a = b.adquirir('x', {});
  assert.strictEqual(b.liberar('x', 'token-errado'), false);
  assert.ok(b.consultar('x'));
  assert.ok(b.liberar('x', a.token));
  assert.strictEqual(b.consultar('x'), null);
  assert.ok(b.adquirir('x', {}).ok);
});

test('dono morto: o bloqueio é tomado e o antigo fica guardado', () => {
  const dir = pasta();
  const vivos = new Set(['e1']);
  const b = criarBloqueios(dir, { estaVivo: (info) => vivos.has(info.dono.execId) });
  assert.ok(b.adquirir('desktop:local', { execId: 'e1' }).ok);
  assert.strictEqual(b.adquirir('desktop:local', { execId: 'e2' }).ok, false);
  assert.strictEqual(b.abandonados().length, 0);
  vivos.delete('e1');
  assert.strictEqual(b.abandonados().length, 1);
  const r = b.adquirir('desktop:local', { execId: 'e2' });
  assert.ok(r.ok);
  assert.strictEqual(b.consultar('desktop:local').dono.execId, 'e2');
  assert.ok(fs.readdirSync(dir).some(f => f.includes('.abandonado-')));
});

test('estaVivo que falha conta como vivo (na dúvida, não toma)', () => {
  const b = criarBloqueios(pasta(), { estaVivo: () => { throw new Error('x'); } });
  assert.ok(b.adquirir('y', {}).ok);
  assert.strictEqual(b.adquirir('y', {}).ok, false);
});

test('arquivo vazio recente é respeitado (alguém está criando)', () => {
  const dir = pasta();
  fs.writeFileSync(path.join(dir, nomeArquivo('z')), '');
  const b = criarBloqueios(dir, { estaVivo: () => false });
  assert.strictEqual(b.adquirir('z', {}).ok, false);
});

test('nomes viram arquivos válidos no Windows e listar devolve os bloqueios', () => {
  assert.strictEqual(nomeArquivo('desktop:local'), 'desktop%3Alocal.lock');
  assert.doesNotMatch(nomeArquivo('a*b?c<d>|"/\\'), /[*?<>|"\/\\:]/);
  assert.throws(() => nomeArquivo(''), /inválido/);
  const b = criarBloqueios(pasta());
  b.adquirir('a', {}); b.adquirir('banco:p1', {});
  assert.deepStrictEqual(b.listar().map(i => i.nome).sort(), ['a', 'banco:p1']);
});

test('pidVivo: o próprio processo está vivo; pid inválido não', () => {
  assert.ok(pidVivo(process.pid));
  assert.strictEqual(pidVivo(0), false);
  assert.strictEqual(pidVivo(-5), false);
});
