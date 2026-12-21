const test = require('node:test');
const assert = require('node:assert');
const { Messages, fromEvent, place } = require('../assistant/messages');

test('só o que é dito ao usuário vira mensagem', () => {
  assert.strictEqual(fromEvent({ type: 'reply', text: 'Pronto.' }).kind, 'resposta');
  assert.strictEqual(fromEvent({ type: 'log', kind: 'aviso', text: 'x' }).kind, 'aviso');
  assert.ok(fromEvent({ type: 'micError', text: 'x' }).more);
  for (const ev of [{ type: 'log', kind: 'acao', text: 'Clicando' }, { type: 'log', kind: 'usuario', text: 'oi' }, { type: 'partial', text: 'a' }, { type: 'status' }]) assert.strictEqual(fromEvent(ev), null);
});
test('some depois do tempo de leitura; pergunta fica até dispensar', () => {
  const m = new Messages(() => {});
  m.add(fromEvent({ type: 'reply', text: 'Pronto.' }));
  m.add(fromEvent({ type: 'reply', text: 'Qual dos dois arquivos?' }));
  m.tick(4000); assert.strictEqual(m.items.length, 2);
  m.tick(60000); assert.deepStrictEqual(m.items.map(x => x.text), ['Qual dos dois arquivos?']);
  m.dismiss(m.items[0].id); assert.strictEqual(m.items.length, 0);
});
test('no máximo três, saindo a mais antiga', () => {
  const m = new Messages(() => {});
  for (const t of 'abcd') m.add({ kind: 'resposta', text: t, ms: 1000 });
  assert.deepStrictEqual(m.items.map(x => x.text), ['b', 'c', 'd']);
});
test('fica dentro da tela e nunca cobre o botão, em qualquer canto e monitor', () => {
  const size = { width: 320, height: 300 };
  for (const area of [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: -1366, y: 100, width: 1366, height: 728 }]) {
    for (const fx of [0, 0.3, 0.5, 1]) for (const fy of [0, 0.4, 0.5, 1]) {
      const b = { x: area.x + fx * (area.width - 124), y: area.y + fy * (area.height - 72), width: 124, height: 72 };
      const p = place(b, size, area);
      assert.ok(p.x >= area.x && p.x + p.width <= area.x + area.width && p.y >= area.y && p.y + p.height <= area.y + area.height + 1, JSON.stringify([b, p]));
      assert.ok(p.y + p.height <= b.y || p.y >= b.y + b.height, JSON.stringify([b, p]));
    }
  }
});
