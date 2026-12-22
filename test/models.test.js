const test = require('node:test');
const assert = require('node:assert');
const M = require('../renderer/models');

const CODEX = [
  { id: 'gpt-a', label: 'GPT-A', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-b', label: 'GPT-B', efforts: ['low', 'medium', 'high'] },
];

test('sem escolha, os argumentos do projeto passam intactos', () => {
  const args = ['--model', 'opus', '--permission-mode', 'acceptEdits'];
  assert.deepEqual(M.applyChoice('claude', args, { model: '', effort: '' }), args);
  assert.deepEqual(M.applyChoice('claude', [], undefined), []);
});

test('Claude: a escolha do prompt substitui a do projeto', () => {
  assert.deepEqual(M.applyChoice('claude', ['--model=opus', '--effort', 'low', '--verbose'], { model: 'haiku', effort: 'max' }),
    ['--verbose', '--model', 'haiku', '--effort', 'max']);
});

test('trocar só um mantém o outro do projeto', () => {
  assert.deepEqual(M.applyChoice('claude', ['--model', 'opus'], { effort: 'high' }), ['--model', 'opus', '--effort', 'high']);
  assert.deepEqual(M.applyChoice('claude', ['--effort', 'low'], { model: 'sonnet' }), ['--model', 'sonnet', '--effort', 'low']);
});

test('Codex: nunca repete --model e preserva os outros -c', () => {
  for (const proj of [['-m', 'velho'], ['--model', 'velho'], ['--model=velho'], ['-c', 'model="velho"'], ['-mvelho']]) {
    assert.deepEqual(M.applyChoice('codex', [...proj, '-c', 'model_reasoning_effort="low"', '-c', 'model_provider="x"', '--full-auto'], { model: 'gpt-a', effort: 'ultra' }),
      ['-c', 'model_provider="x"', '--full-auto', '--model', 'gpt-a', '-c', 'model_reasoning_effort="ultra"'], proj.join(' '));
  }
});

test('lê o modelo e o esforço dos argumentos do projeto', () => {
  assert.deepEqual(M.splitArgs('codex', ['-c', 'model_reasoning_effort="high"', '-m', 'gpt-b']), { model: 'gpt-b', effort: 'high', rest: [] });
  assert.deepEqual(M.splitArgs('claude', ['--fallback-model', 'sonnet', '-c']), { model: '', effort: '', rest: ['--fallback-model', 'sonnet', '-c'] });
});

test('esforços do Codex seguem o modelo', () => {
  assert.ok(M.effortsFor('codex', 'gpt-a', CODEX).includes('ultra'));
  assert.deepEqual(M.effortsFor('codex', '', CODEX), ['low', 'medium', 'high']);
  assert.deepEqual(M.effortsFor('codex', '', []), ['low', 'medium', 'high', 'xhigh']);
  assert.ok(M.effortsFor('claude', 'opus').includes('max'));
});

test('sessão aberta só serve se estiver no modelo e esforço do prompt', () => {
  const padrao = { kind: 'claude' }, opus = { kind: 'claude', model: 'opus', effort: 'high' };
  assert.equal(M.sessionFits(padrao, 'claude', {}), true);
  assert.equal(M.sessionFits(opus, 'claude', {}), false);
  assert.equal(M.sessionFits(padrao, 'claude', { model: 'opus' }), false);
  assert.equal(M.sessionFits(opus, 'claude', { model: 'opus', effort: 'high' }), true);
  assert.equal(M.sessionFits({ ...opus, kind: 'codex' }, 'claude', { model: 'opus', effort: 'high' }), false);
});

test('nome de modelo digitado', () => {
  for (const ok of ['claude-opus-5-5', 'opus[1m]', 'us.anthropic.claude-opus-5-5:0', 'openai/gpt-x']) assert.ok(M.validModel(ok), ok);
  for (const bad of ['', '-m', '--x', 'opus & calc', 'a b', 'a"b', 'a%PATH%']) assert.ok(!M.validModel(bad), bad);
});
