// Modelo e esforço de cada prompt: opções de cada agente e os argumentos de linha de comando.
// Vazio ('') = padrão: não manda nada, e vale o que estiver no projeto ou no próprio Claude/Codex.
// Testado em test/models.test.js.
(function (root) {
  // apelidos do Claude Code: sempre apontam para a versão mais nova de cada modelo
  const CLAUDE_MODELS = [
    { id: 'fable', label: 'Fable' },
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
  ];
  const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh']; // se não der para ler a lista do Codex
  const EFFORT_LABELS = { low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo' };

  const effortLabel = (e) => (EFFORT_LABELS[e] ? `${EFFORT_LABELS[e]} (${e})` : e);
  // o nome vai para a linha de comando (às vezes via cmd.exe): só aceita o que um nome de modelo usa
  const validModel = (m) => /^[a-z0-9][\w.:\/@\[\]-]*$/i.test(m);

  // codexList: [{ id, label, efforts }], lida do cache do Codex
  const modelsFor = (agent, codexList = []) => (agent === 'codex' ? codexList : CLAUDE_MODELS);
  function effortsFor(agent, model, codexList = []) {
    if (agent !== 'codex') return CLAUDE_EFFORTS;
    const hit = codexList.find(m => m.id === model);
    if (hit?.efforts?.length) return hit.efforts;
    // modelo padrão ou digitado à mão: só o que todos os modelos aceitam
    const lists = codexList.map(m => m.efforts || []).filter(l => l.length);
    return lists.length ? lists[0].filter(e => lists.every(l => l.includes(e))) : CODEX_EFFORTS;
  }

  // separa modelo e esforço dos outros argumentos (os "argumentos extras" do projeto)
  function splitArgs(agent, args) {
    const r = { model: '', effort: '', rest: [] };
    const unq = (v) => String(v ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      const long = /^(--model|--effort)(?:=(.*))?$/s.exec(a);
      if (long && (long[1] === '--model' || agent === 'claude')) {
        r[long[1].slice(2)] = unq(long[2] ?? args[++i]);
        continue;
      }
      if (agent === 'codex') {
        const m = /^-m(?:=?(.+))?$/s.exec(a);
        if (m) { r.model = unq(m[1] ?? args[++i]); continue; }
        const c = /^(?:-c|--config)(?:=?(.+))?$/s.exec(a);
        if (c) {
          const val = c[1] ?? args[i + 1] ?? '';
          const kv = /^\s*(model|model_reasoning_effort)\s*=(.*)$/s.exec(val);
          if (c[1] == null) i++;
          if (kv) r[kv[1] === 'model' ? 'model' : 'effort'] = unq(kv[2]);
          else r.rest.push(...(c[1] == null ? [a, val] : [a]));
          continue;
        }
      }
      r.rest.push(a);
    }
    return r;
  }

  // argumentos do projeto + a escolha do prompt. A escolha substitui a do projeto em vez de
  // repetir a opção: o Codex dá erro com --model duas vezes.
  function applyChoice(agent, projectArgs, { model = '', effort = '' } = {}) {
    if (!model && !effort) return projectArgs;
    const s = splitArgs(agent, projectArgs);
    const m = model || s.model, e = effort || s.effort;
    const out = [...s.rest];
    if (m) out.push('--model', m);
    if (e) out.push(...(agent === 'codex' ? ['-c', `model_reasoning_effort="${e}"`] : ['--effort', e]));
    return out;
  }

  // a sessão aberta serve para o prompt sem trocar o que foi escolhido?
  // Sem escolha, serve qualquer sessão aberta no padrão; com escolha, só uma igual.
  function sessionFits(s, agent, { model = '', effort = '' } = {}) {
    if ((s.model || '') !== model || (s.effort || '') !== effort) return false;
    return (!model && !effort) || s.kind === agent;
  }

  // "opus · high" (vazio quando é tudo padrão)
  const choiceText = (x) => [x?.model, x?.effort].filter(Boolean).join(' · ');

  const api = { modelsFor, effortsFor, effortLabel, validModel, splitArgs, applyChoice, sessionFits, choiceText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Models = api;
})(this);
