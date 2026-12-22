const test = require('node:test');
const assert = require('node:assert');
const { cardinal, porExtenso, dividir } = require('../assistant/voice-text');
const { Voice } = require('../assistant/voice');

test('números por extenso', () => {
  for (const [n, t] of [[0, 'zero'], [21, 'vinte e um'], [100, 'cem'], [101, 'cento e um'], [1000, 'mil'], [1020, 'mil e vinte'], [1200, 'mil e duzentos'], [1250, 'mil duzentos e cinquenta'],
    [2027, 'dois mil e vinte e sete'], [1000000, 'um milhão'], [2500300, 'dois milhões quinhentos mil e trezentos']]) assert.strictEqual(cardinal(n), t);
});
test('valores, datas, horas e códigos viram palavras', () => {
  for (const [a, b] of [
    ['Custa R$ 1.250,00.', 'Custa mil duzentos e cinquenta reais.'],
    ['Custa R$ 1,50', 'Custa um real e cinquenta centavos'],
    ['R$ 0,99', 'noventa e nove centavos'],
    ['R$ 2,5 milhões', 'dois vírgula cinco milhões de reais'],
    ['R$ 3 mil', 'três mil reais'],
    ['Vence em 15/03/2027.', 'Vence em quinze de março de dois mil e vinte e sete.'],
    ['Dia 01/12', 'Dia primeiro de dezembro'],
    ['em 2027-03-15', 'em quinze de março de dois mil e vinte e sete'],
    ['às 14:30', 'às catorze horas e trinta'], ['às 13h', 'às treze horas'], ['à 1h05', 'à uma hora e cinco'],
    ['subiu 2,5%', 'subiu dois vírgula cinco por cento'],
    ['2 licenças e 2 clientes', 'duas licenças e dois clientes'], ['21 dias e 1 problema', 'vinte e um dias e um problema'],
    ['1º lugar, 2ª via', 'primeiro lugar, segunda via'], ['nº 12', 'número doze'],
    ['código 00123', 'código zero zero um dois três'],
    ['Abri agropassos.eng.br', 'Abri agropassos ponto eng ponto br'],
    ['relatorio.pdf', 'relatorio ponto pdf'], ['ana@site.com', 'ana arroba site ponto com'],
    ['**Pronto** ✅.', 'Pronto.'], ['No ano 2027.', 'No ano dois mil e vinte e sete.'], ['São 1.250 itens.', 'São mil duzentos e cinquenta itens.'],
  ]) assert.strictEqual(porExtenso(a), b);
});
test('nenhum algarismo sobra', () => {
  for (const t of ['99/99/2027', '45/2027', '192.168.0.1', '3x4', '12:75', 'a1b2', '1.2.3', '(11) 98765-4321', '123.456.789-00']) assert.doesNotMatch(porExtenso(t), /\d/, t);
});
test('divide em frases sem cortar números, sites ou abreviações', () => {
  assert.deepStrictEqual(dividir('Pronto. Achei o Sr. Arthur! Custa R$ 1.250,00 no site a.com.br. Quer abrir?\n✅\nFim'),
    ['Pronto.', 'Achei o Sr. Arthur!', 'Custa R$ 1.250,00 no site a.com.br.', 'Quer abrir?', 'Fim']);
  const long = 'Encontrei a pasta que você pediu dentro de documentos, mas ela está protegida, então preciso que você confirme antes de eu continuar com a cópia';
  const parts = dividir(long);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= 110));
  assert.strictEqual(parts.join(' '), long);
  assert.strictEqual(dividir('x'.repeat(300)).join(''), 'x'.repeat(300));
});

const pcm = Buffer.from([1, 0]).toString('base64');
function make(call, limitMs = () => 1000) {
  const st = { notes: [], calls: [], opened: 0, killed: 0 };
  const v = new Voice({ limitMs, note: t => st.notes.push(t), open: (h) => { st.h = h; st.opened++; return { call: (op, a) => { st.calls.push(a.text); return call(a.text); }, kill: () => { st.killed++; h.onExit(); } }; } });
  return { v, st };
}
test('antes de ficar pronta, ou depois de falhar, quem fala é o Windows', async () => {
  const { v, st } = make(async () => ({ rate: 1, pcm }));
  assert.strictEqual(await v.say('a'), null);
  v.start(); assert.strictEqual(await v.say('a'), null);
  st.h.onEvent({ ev: 'ready' }); assert.strictEqual((await v.say('a')).pcm.length, 2);
  st.h.onExit(); assert.strictEqual(await v.say('a'), null);
  v.start(); assert.strictEqual(st.opened, 1); // não fica reabrindo na mesma sessão
  assert.strictEqual(st.notes.length, 1);
});
test('erro e saída do processo dão um aviso só; parar de propósito não avisa', () => {
  const a = make(); a.v.start(); a.st.h.onEvent({ ev: 'error', message: 'sem internet' }); a.st.h.onExit();
  assert.strictEqual(a.st.notes.length, 1); assert.match(a.st.notes[0], /sem internet/);
  const b = make(); b.v.start(); b.v.stop();
  assert.deepStrictEqual([b.st.killed, b.st.notes.length], [1, 0]);
  b.v.start(); assert.strictEqual(b.st.opened, 2);
});
test('uma frase com erro cai no Windows, a seguinte volta ao normal', async () => {
  const { v, st } = make(async (t) => { if (t === 'x') throw new Error('falhou'); return { rate: 1, pcm }; });
  v.start(); st.h.onEvent({ ev: 'ready' });
  assert.strictEqual(await v.say('x'), null); assert.ok(await v.say('y'));
});
test('calar descarta o que ainda estava na fila', async () => {
  let free; const { v, st } = make(() => new Promise(r => { free = () => r({ rate: 1, pcm }); }));
  v.start(); st.h.onEvent({ ev: 'ready' });
  const all = [v.say('1'), v.say('2'), v.say('3')];
  await new Promise(setImmediate); v.hush(); free();
  assert.deepStrictEqual((await Promise.all(all)).slice(1), [null, null]);
  assert.deepStrictEqual(st.calls, ['1']);
});
test('se travar, não espera de novo até ela responder', async () => {
  let free; const { v, st } = make(() => new Promise(r => { free = () => r({ rate: 1, pcm }); }), () => 20);
  v.start(); st.h.onEvent({ ev: 'ready' });
  assert.strictEqual(await v.say('1'), null); assert.strictEqual(await v.say('2'), null);
  assert.strictEqual(st.calls.length, 1);
  free(); await new Promise(setImmediate);
  const p = v.say('3'); await new Promise(setImmediate); free(); assert.ok(await p);
});
