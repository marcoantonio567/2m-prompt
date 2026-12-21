// A sessão com um “Claude” e uma área de trabalho de mentira: nada é clicado de verdade.
const test = require('node:test');
const assert = require('node:assert');
const { Session } = require('../assistant/session');

const tick = (ms = 5) => new Promise(r => setTimeout(r, ms));
function make(over = {}) {
  const calls = [], events = [], sent = [], shown = [];
  const s = new Session({ overlay: { hwnd: () => 99, passThrough: () => {}, owns: h => h === 98, userAt: over.userAt || (() => '') },
    cursor: { move: async p => { shown.push(['move', p]); calls.push(['cursor']); if (over.cursor) await over.cursor(); }, drag: p => shown.push(['drag', p]), effect: (k, d) => shown.push([k, d]) }, emit: e => events.push(e), resolve: over.resolve });
  s.run = {}; s.state = 'trabalhando'; s.sent = 1;
  s.proc = { exitCode: 0, stdin: { write: l => sent.push(JSON.parse(l)) } };
  s.desk = { close() {}, call: async (op, a) => {
    calls.push([op, a]);
    if (over[op]) return over[op](a);
    if (op === 'shot') return { jpg: 'x', w: 1000, h: 500, x: 0, y: 0, sw: 2000, sh: 1000, screens: 1, title: 't', process: 'p' };
    return { hwnd: 7, name: '', type: '', process: 'notepad', title: 'Bloco' };
  } };
  return { s, calls, events, sent, shown, ops: () => calls.map(c => c[0]) };
}
const danger = { probe: () => ({ hwnd: 7, name: 'Enviar', type: 'Button', process: 'msedge', title: 'Loja' }) };

test('converte as coordenadas da captura para a tela', async () => {
  const { s, calls } = make();
  await s.runTool('ver_tela', {});
  const r = await s.runTool('clicar', { x: 100, y: 50 });
  assert.ok(!r.isError);
  const c = calls.find(x => x[0] === 'click')[1];
  assert.deepStrictEqual([c.x, c.y, c.avoid], [200, 100, 99]);
  assert.ok((await s.runTool('clicar', { x: 5000, y: 1 })).isError);
});
test('botão consequente espera a confirmação e só clica depois dela', async () => {
  const { s, ops } = make(danger);
  await s.runTool('ver_tela', {});
  const p = s.runTool('clicar', { x: 1, y: 1 });
  await tick();
  assert.strictEqual(s.approvals.length, 1);
  assert.ok(!ops().includes('click'));
  s.answer(s.approvals[0].view.id, true);
  assert.ok(!(await p).isError);
  assert.ok(ops().includes('click'));
});
test('recusar não clica', async () => {
  const { s, ops } = make(danger);
  await s.runTool('ver_tela', {});
  const p = s.runTool('clicar', { x: 1, y: 1 });
  await tick(); s.answer(s.approvals[0].view.id, false);
  assert.ok((await p).isError);
  assert.ok(!ops().includes('click'));
});
test('a ação marcada pela IA como consequente também confirma', async () => {
  const { s, ops } = make();
  const p = s.runTool('teclas', { teclas: 'f9', consequente: true, efeito: 'Enviar o pedido' });
  await tick();
  assert.strictEqual(s.approvals[0].view.title, 'Enviar o pedido');
  s.answer(s.approvals[0].view.id, false); await p;
  assert.ok(!ops().includes('keys'));
});
test('se a tela muda durante a confirmação, não clica', async () => {
  let n = 0;
  const { s, ops } = make({ probe: () => ({ hwnd: 7, type: 'Button', name: n++ ? 'Pagar' : 'Enviar' }) });
  await s.runTool('ver_tela', {});
  const p = s.runTool('clicar', { x: 1, y: 1 });
  await tick(); s.answer(s.approvals[0].view.id, true);
  assert.match((await p).content[0].text, /mudou/);
  assert.ok(!ops().includes('click'));
});
test('interromper cancela a ação e barra as atrasadas até o Claude confirmar', async () => {
  const { s, ops, sent } = make(danger);
  await s.runTool('ver_tela', {});
  const p = s.runTool('clicar', { x: 1, y: 1 });
  await tick(); s.interrupt();
  assert.ok((await p).isError);
  assert.ok((await s.runTool('teclas', { teclas: 'f5' })).isError);
  assert.ok(!ops().includes('click') && !ops().includes('keys'));
  s.onMessage({ type: 'control_response', response: { subtype: 'success', request_id: sent.find(x => x.request?.subtype === 'interrupt').request_id } });
  await tick();
  assert.ok(!(await s.runTool('teclas', { teclas: 'f5' })).isError);
});
test('interrupção sem confirmação não deixa a sessão barrada para sempre', async () => {
  const { s } = make();
  s.control = () => Promise.reject(new Error('sem resposta'));
  s.interrupt(); s.state = 'pronta';
  await tick();
  assert.strictEqual(s.interrupting, 0);
});
test('interromper durante uma espera longa libera a fila na hora', async () => {
  const { s, events } = make();
  const t0 = Date.now(), p = s.runTool('esperar', { segundos: 10 });
  await tick(); s.interrupt();
  assert.ok(events.some(e => e.type === 'status' && e.stopping));
  assert.ok((await p).isError);
  assert.ok(Date.now() - t0 < 1000);
  s.stop();
});
test('usuário com o botão do mouse apertado: espera soltar, sem interromper', async () => {
  let n = 0;
  const { s, sent, ops } = make({ click: () => (n++ < 2 ? { busy: true } : {}) });
  await s.runTool('ver_tela', {});
  assert.ok(!(await s.runTool('clicar', { x: 1, y: 1 })).isError);
  assert.strictEqual(ops().filter(o => o === 'click').length, 3);
  assert.ok(!sent.some(x => x.request?.subtype === 'interrupt'));
});
test('usuário indo clicar em Interromper: a ação espera por ele', async () => {
  const { s, ops } = make({ userAt: () => '5,5' });
  await s.runTool('ver_tela', {});
  const p = s.runTool('clicar', { x: 1, y: 1 });
  await tick(150);
  assert.ok(!ops().includes('click'));
  s.interrupt();
  assert.ok((await p).isError);
  assert.ok(!ops().includes('click'));
  s.stop();
});
test('mouse esquecido em cima do botão não atrasa as ações', async () => {
  const { s, ops } = make({ userAt: () => '5,5' });
  s.parked = '5,5';
  await s.runTool('ver_tela', {});
  const t0 = Date.now();
  await s.runTool('clicar', { x: 1, y: 1 });
  assert.ok(ops().includes('click') && Date.now() - t0 < 1500);
});
test('o cursor chega ao ponto antes da ação e destaca o que ela faz', async () => {
  const { s, shown, ops } = make();
  await s.runTool('ver_tela', {});
  await Promise.all([s.runTool('clicar', { x: 100, y: 50, vezes: 2 }), s.runTool('rolar', { x: 10, y: 10, dy: -3 }), s.runTool('arrastar', { x: 0, y: 0, x2: 50, y2: 50 })]);
  assert.ok(ops().indexOf('cursor') < ops().indexOf('click'));
  assert.deepStrictEqual(shown, [
    ['move', { x: 200, y: 100 }], ['click', { button: 'esquerdo', count: 2 }],
    ['move', { x: 20, y: 20 }], ['scroll', { to: 'cima' }],
    ['move', { x: 0, y: 0 }], ['press', undefined], ['drag', { x: 100, y: 100 }], ['release', undefined],
  ]);
});
test('interromper com o cursor a caminho: não clica', async () => {
  let s;
  const m = make({ cursor: async () => s.interrupt() }); s = m.s;
  await s.runTool('ver_tela', {});
  assert.ok((await s.runTool('clicar', { x: 1, y: 1 })).isError);
  assert.ok(!m.ops().includes('click'));
  s.stop();
});
test('não digita em campo de senha', async () => {
  const { s, ops } = make({ probeFocus: () => ({ hwnd: 7, password: true }) });
  assert.ok((await s.runTool('digitar', { texto: 'abc' })).isError);
  assert.ok(!ops().includes('text'));
});
test('PowerShell e envio por conector pedem confirmação; a fala não aprova', async () => {
  const { s, sent } = make();
  s.onControl('r1', { subtype: 'can_use_tool', tool_name: 'mcp__gmail__send_message', input: { to: 'a' } });
  await tick();
  assert.strictEqual(s.approvals.length, 1);
  s.onSpeech({ ev: 'final', text: 'sim, pode permitir', confidence: 'High' });
  assert.strictEqual(s.approvals.length, 1);
  assert.strictEqual(sent.length, 0);
  s.onSpeech({ ev: 'final', text: 'Não.', confidence: 'High' });
  await tick();
  assert.strictEqual(sent.find(x => x.type === 'control_response').response.response.behavior, 'deny');
  s.stop();
});
test('a janela de mensagens não aparece na lista de janelas', async () => {
  const { s } = make({ windows: () => ({ windows: [{ hwnd: 98, title: 'Mensagem do assistente' }, { hwnd: 7, title: 'Bloco', process: 'notepad' }] }) });
  const t = (await s.runTool('janelas', {})).content[0].text;
  assert.match(t, /Bloco/); assert.doesNotMatch(t, /Mensagem/);
});
test('parar encerra tudo e nada mais roda', async () => {
  const { s, ops, events } = make();
  s.stop();
  assert.strictEqual(s.state, 'parada');
  assert.ok(events.some(e => e.type === 'stopped'));
  assert.ok((await s.runTool('teclas', { teclas: 'f5' })).isError);
  assert.ok(!ops().includes('keys'));
});
test('fala simulada: parcial aparece e o texto final vira pedido', () => {
  const { s, events, sent } = make();
  s.state = 'pronta';
  s.onSpeech({ ev: 'partial', text: 'abrir o' });
  s.onSpeech({ ev: 'final', text: 'abrir o bloco de notas', confidence: 'Low' });
  assert.ok(events.some(e => e.type === 'partial' && e.text === 'abrir o'));
  assert.strictEqual(sent.find(x => x.type === 'user').message.content[0].text, 'abrir o bloco de notas');
  s.stop();
});
test('palavra solta com confiança baixa é ruído, não pedido', () => {
  const { s, sent } = make();
  s.onSpeech({ ev: 'final', text: 'é', confidence: 'Low' });
  assert.strictEqual(sent.length, 0);
});
test('fala sem texto, rejeitada ou microfone mudo avisam o usuário, sem repetir', async () => {
  const { s, events } = make();
  s.d.unheardMs = 10;
  const hints = () => events.filter(e => e.kind === 'aviso').length;
  s.onSpeech({ ev: 'state', state: 'SpeechDetected' });
  s.onSpeech({ ev: 'state', state: 'SoundEnded' });
  await tick(30);
  assert.strictEqual(hints(), 1);
  s.onSpeech({ ev: 'state', state: 'SpeechDetected' });
  s.onSpeech({ ev: 'state', state: 'SoundEnded' });
  s.onSpeech({ ev: 'partial', text: 'oi' }); // veio texto: sem aviso
  await tick(30);
  assert.strictEqual(hints(), 1);
  s.onSpeech({ ev: 'rejected', text: '' });
  s.onSpeech({ ev: 'rejected', text: '' });
  s.onSpeech({ ev: 'problem', problem: 'Mute' });
  assert.strictEqual(hints(), 3);
});
test('eco: fala que começou enquanto o assistente falava não vira pedido, mesmo transcrita depois', () => {
  const { s, sent } = make();
  s.state = 'pronta';
  s.speaking = true; const at = Date.now() - 50; s.speaking = false;
  s.onSpeech({ ev: 'final', text: 'Encontrei dois contratos', at });
  assert.strictEqual(sent.length, 0);
  s.onSpeech({ ev: 'final', text: 'Abra o primeiro', at: Date.now() + 10 });
  assert.strictEqual(sent.filter(x => x.type === 'user').length, 1);
  s.stop();
});
