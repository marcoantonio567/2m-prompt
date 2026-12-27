const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { criarStore } = require('../fila/store');
const F = require('../fila/estados');

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), '2m-fila-store-'));

test('sem arquivo: começa vazia; aplicar grava, faz .bak e anota no diário', () => {
  const dir = pasta();
  const st = criarStore(dir);
  const { estado, avisos } = st.carregar();
  assert.deepStrictEqual(avisos, []);
  assert.strictEqual(estado.tarefas.length, 0);
  st.aplicar(e => F.criarTarefa(e, { projectId: 'p', prompt: 'a' }, { id: 't1' }));
  st.aplicar(e => F.criarTarefa(e, { projectId: 'p', prompt: 'b' }, { id: 't2' }));
  assert.ok(fs.existsSync(path.join(dir, 'tarefas.json.bak')));
  const outro = criarStore(dir).carregar().estado;
  assert.deepStrictEqual(outro.tarefas.map(t => t.id), ['t1', 't2']);
  assert.strictEqual(outro.proximoNumero, 3);
  assert.strictEqual(st.lerEventos().length, 2);
});

test('arquivo corrompido: guarda cópia e recupera do .bak', () => {
  const dir = pasta();
  const st = criarStore(dir);
  st.carregar();
  st.aplicar(e => F.criarTarefa(e, { projectId: 'p', prompt: 'a' }, { id: 't1' }));
  st.aplicar(e => F.criarTarefa(e, { projectId: 'p', prompt: 'b' }, { id: 't2' }));
  fs.writeFileSync(path.join(dir, 'tarefas.json'), '{ quebrado');
  const r = criarStore(dir).carregar();
  assert.ok(r.avisos.some(a => /\.bak/.test(a)));
  assert.deepStrictEqual(r.estado.tarefas.map(t => t.id), ['t1']);
  assert.ok(fs.readdirSync(dir).some(f => f.startsWith('tarefas.json.corrompido-')));
});

test('arquivo de versão mais nova: só leitura, não sobrescreve', () => {
  const dir = pasta();
  const bruto = { versao: 99, tarefas: [], execucoes: [] };
  fs.writeFileSync(path.join(dir, 'tarefas.json'), JSON.stringify(bruto));
  const st = criarStore(dir);
  const r = st.carregar();
  assert.ok(st.somenteLeitura);
  assert.match(r.avisos.join(), /mais nova/);
  assert.throws(() => st.aplicar(e => F.criarTarefa(e, { projectId: 'p', prompt: 'a' })), /só para leitura/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'tarefas.json'), 'utf8')).versao, 99);
});

test('logs: acrescenta, lê o fim e recusa caminhos estranhos', () => {
  const st = criarStore(pasta());
  st.anexarLog('t1', 'e1', 'linha 1\n');
  st.anexarLog('t1', 'e1', 'linha 2\n');
  assert.strictEqual(st.lerLog('t1', 'e1').texto, 'linha 1\nlinha 2\n');
  const fim = st.lerLog('t1', 'e1', { maxBytes: 8 });
  assert.strictEqual(fim.texto, 'linha 2\n'); assert.ok(fim.cortado);
  assert.throws(() => st.caminhoLog('..', 'e1'), /inválido/);
  assert.throws(() => st.caminhoLog('t1', 'a/b'), /inválido/);
  assert.strictEqual(st.lerLog('t9', 'e9').texto, '');
});
