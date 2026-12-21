const test = require('node:test');
const assert = require('node:assert');
const { glide, travelMs } = require('../assistant/cursor');

test('o cursor anda aos poucos e termina exatamente no ponto', async () => {
  const seen = [];
  assert.strictEqual(await glide({ x: 0, y: 100 }, { x: 300, y: -50 }, 80, p => seen.push(p)).done, true);
  assert.ok(seen.length > 3);
  assert.deepStrictEqual(seen.at(-1), { x: 300, y: -50 });
  assert.ok(seen.every((p, i) => !i || p.x >= seen[i - 1].x));
});
test('parar o cursor no caminho libera quem espera por ele', async () => {
  const g = glide({ x: 0, y: 0 }, { x: 100, y: 0 }, 60000, () => {});
  g.stop();
  assert.strictEqual(await g.done, false);
});
test('sem animação, vai direto', async () => {
  const seen = [];
  await glide({ x: 0, y: 0 }, { x: 9, y: 9 }, 0, p => seen.push(p)).done;
  assert.deepStrictEqual(seen, [{ x: 9, y: 9 }]);
});
test('distâncias longas não atrasam a tarefa', () => assert.ok(travelMs({ x: 0, y: 0 }, { x: 5000, y: 3000 }) <= 480));
