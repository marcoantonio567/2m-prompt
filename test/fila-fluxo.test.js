// Fluxo automático entre agentes do quadro (regras puras): conexões, ciclos, o código de resultado
// que o agente escreve, sucesso, falha, silêncio, limites, pausa e reinício sem execução duplicada.
const test = require('node:test');
const assert = require('node:assert');
const F = require('../fila/estados');

const T0 = '2026-12-26T10:00:00.000Z';
let seq = 0;
const nid = () => 'f' + (++seq);

// projeto com Programador → Testador → Revisor
function base({ testes = false, conexoes } = {}) {
  let e = F.definirAgentes(F.novoEstado(), 'p1', [
    { id: 'dev', nome: 'Programador', ferramenta: 'claude', modelo: 'opus' },
    { id: 'qa', nome: 'Testador', ferramenta: 'codex', podeEditar: false },
    { id: 'rev', nome: 'Revisor' },
  ]);
  e = F.definirFluxo(e, 'p1', { conexoes: conexoes || [{ de: 'dev', para: 'qa', testes }, { de: 'qa', para: 'rev', testes }] }).estado;
  if (testes) e = F.definirTestes(e, 'p1', [{ id: 'u', nome: 'unit', comando: 'npm test' }]);
  return e;
}
function cartao(e, coluna = 'dev', extra = {}) {
  const r = F.criarTarefa(e, { projectId: 'p1', titulo: 'Login', prompt: 'arrumar o login', enfileirar: false, coluna, ...extra }, { agora: T0, id: nid() });
  return { e: r.estado, id: r.tarefa.id };
}
const ir = (e, id, ...estados) => { for (const s of estados) e = F.transicionar(e, id, s, { confirmado: true }).estado; return e; };
const tar = (e, id) => F.acharTarefa(e, id);
const atual = (e, id) => F.etapaAtual(tar(e, id));
// a fila abre a sessão do agente da etapa atual (como o orquestrador faz)
let pty = 0;
function rodar(e, id) {
  e = ir(e, id, 'preparando', 'agente');
  return F.ligarSessaoEtapa(e, id, F.etapaAtual(F.acharTarefa(e, id)).id, ++pty).estado;
}
// chama o agente da lista e simula a fila abrindo a sessão (worktree já criada)
function chamarERodar(e, id) {
  e = F.chamarAgente(e, id, { agora: T0 }).estado;
  e = rodar(ir(e, id, 'na_fila'), id);
  return F.atualizarTarefa(e, id, { worktree: { pasta: 'C:/wt/1', branch: '2m/1-login', baseSha: 'abc1234' } }).estado;
}
const ok = (e, id) => F.registrarResultado(e, id, atual(e, id).id, { resultado: 'ok' }).estado;
const doFluxo = (e) => F.planejar(e).filter(a => /_fluxo$/.test(a.tipo));
// aplica as ações do fluxo como o orquestrador faria (sem rodar testes)
function aplicarFluxo(e) {
  for (const a of doFluxo(e)) {
    if (a.tipo === 'avancar_fluxo') e = F.avancarFluxo(e, a.tarefaId, a.etapaId, { agora: T0 }).estado;
    else if (a.tipo === 'parar_fluxo') e = F.pararFluxo(e, a.tarefaId, a).estado;
    else if (a.tipo === 'fim_fluxo') e = F.fimFluxo(e, a.tarefaId, a.etapaId).estado;
  }
  return e;
}

// ------------------------------------------------------------ conexões
test('conexões: valida agentes, liga cada agente a um só próximo e recusa ciclos', () => {
  const e = base({ conexoes: [] });
  assert.throws(() => F.definirFluxo(e, 'p1', { conexoes: [{ de: 'dev', para: 'nao-existe' }] }), /não existe/);
  assert.throws(() => F.definirFluxo(e, 'p1', { conexoes: [{ de: 'dev', para: 'dev' }] }), /ele mesmo/);
  assert.throws(() => F.definirFluxo(e, 'p1', { conexoes: [{ de: 'dev', para: 'qa' }, { de: 'dev', para: 'rev' }] }), /só pode passar/);
  assert.throws(() => F.definirFluxo(e, 'p1', { conexoes: [{ de: 'dev', para: 'qa' }, { de: 'qa', para: 'rev' }, { de: 'rev', para: 'dev' }] }),
    /ciclo \(Programador → Testador → Revisor → Programador\)/);
  assert.throws(() => F.definirFluxo(e, 'p1', { conexoes: [{ de: 'qa', para: 'dev' }, { de: 'dev', para: 'qa' }] }), /ciclo/);
  // "fim do fluxo" (sem destino) é ignorado; dois agentes podem passar para o mesmo
  const r = F.definirFluxo(e, 'p1', { conexoes: [{ de: 'dev', para: 'rev' }, { de: 'qa', para: 'rev', testes: false }, { de: 'rev', para: '' }] });
  assert.deepStrictEqual(r.fluxo.conexoes, [{ de: 'dev', para: 'rev', testes: true }, { de: 'qa', para: 'rev', testes: false }]);
  assert.match(r.evento.acao, /Programador → Revisor \(com testes\)/);
  // pausar não mexe nas conexões; cada projeto tem o seu fluxo
  const p = F.definirFluxo(r.estado, 'p1', { pausado: true }).estado;
  assert.strictEqual(F.fluxoDoProjeto(p, 'p1').pausado, true);
  assert.strictEqual(F.fluxoDoProjeto(p, 'p1').conexoes.length, 2);
  assert.deepStrictEqual(F.fluxoDoProjeto(p, 'p2'), { conexoes: [], pausado: false });
});

test('remover um agente tira as conexões dele', () => {
  let e = base();
  e = F.definirAgentes(e, 'p1', F.agentesDoProjeto(e, 'p1').filter(a => a.id !== 'qa'));
  assert.deepStrictEqual(F.fluxoDoProjeto(e, 'p1').conexoes, []);
});

// ------------------------------------------------------------ o código de resultado na tela
test('acharMarcas: lê CODIGO:OK/FALHOU/DUVIDA mesmo com cores e quebra de linha, e ignora o eco do pedido', () => {
  const c = 'K7Q2XD';
  const eco = `- quando terminar, escreva numa linha só o código ${c}, dois-pontos e o resultado:\n  OK se a etapa foi cumprida\n- formato: CODIGO:FALHOU o login`;
  assert.deepStrictEqual(F.acharMarcas(eco, c), []);
  assert.deepStrictEqual(F.acharMarcas('\x1b[1mK7Q\r\n2XD\x1b[0m:\x1b[32mOK\x1b[0m\r\n', c).map(m => m.resultado), ['ok']);
  const [f] = F.acharMarcas(`● pronto.\r\n${c}:FALHOU os testes de login não passam\r\n`, c);
  assert.deepStrictEqual([f.resultado, f.resumo], ['falhou', 'os testes de login não passam']);
  assert.strictEqual(F.acharMarcas(`${c}: DÚVIDA posso apagar a tabela antiga?`, c)[0].resultado, 'duvida');
  assert.deepStrictEqual(F.acharMarcas(`AAAAAA:OK ${c}:OKAY`, c), []); // outro código, ou palavra que só começa com OK
});

test('registrarResultado: só vale para a etapa atual; marca repetida (tela redesenhada) não conta de novo', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  const et = atual(e, id);
  assert.ok(/^[A-Z0-9]{6}$/.test(et.codigo));
  assert.strictEqual(F.registrarResultado(e, id, 'outra', { resultado: 'ok' }).evento, null);
  const r1 = F.registrarResultado(e, id, et.id, { resultado: 'duvida', resumo: 'qual banco?' });
  assert.match(r1.evento.acao, /Programador informou dúvida — qual banco\?/);
  const r2 = F.registrarResultado(r1.estado, id, et.id, { resultado: 'duvida', resumo: 'qual banco?' });
  assert.strictEqual(r2.evento, null);
});

// ------------------------------------------------------------ sucesso
test('sucesso: com OK e o agente parado, o cartão passa para o próximo e entra na fila numa etapa nova', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ok(e, id);
  assert.deepStrictEqual(doFluxo(e), []); // disse OK mas ainda está trabalhando: espera parar
  e = ir(e, id, 'agente_terminou');
  const [a] = doFluxo(e);
  assert.deepStrictEqual([a.tipo, a.para], ['avancar_fluxo', 'qa']);
  const antes = atual(e, id);
  const r = F.avancarFluxo(e, id, a.etapaId, { agora: T0 });
  const t = r.tarefa;
  assert.strictEqual(t.estado, 'na_fila');
  assert.strictEqual(F.colunaDe(r.estado, t), 'qa');
  assert.deepStrictEqual([t.agente, t.agenteColuna], ['codex', 'qa']);
  assert.match(t.historico.at(-1).motivo, /fluxo: Programador → Testador/);
  const [velha, nova] = t.trabalhos.slice(-2);
  assert.deepStrictEqual([velha.id, velha.desfecho, velha.proxima], [antes.id, 'avancou', nova.id]);
  assert.deepStrictEqual([nova.agenteId, nova.automatico, nova.de, nova.resultado], ['qa', true, antes.id, null]);
  assert.notStrictEqual(nova.codigo, velha.codigo);
  assert.strictEqual(t.worktree.pasta, 'C:/wt/1'); // mesma worktree
  // a fila abre a sessão do Testador quando houver vaga
  assert.ok(F.planejar(r.estado).some(x => x.tipo === 'iniciar_tarefa' && x.tarefaId === id));
  assert.deepStrictEqual(doFluxo(r.estado), []);
});

test('sucesso até o fim: o último agente deixa o cartão para a sua revisão; nada é concluído sozinho', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  for (const prox of ['qa', 'rev']) {
    e = ok(e, id);
    e = ir(e, id, 'agente_terminou');
    e = aplicarFluxo(e);
    assert.strictEqual(F.colunaDe(e, tar(e, id)), prox);
    e = rodar(e, id);
  }
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  assert.strictEqual(doFluxo(e)[0].tipo, 'fim_fluxo');
  e = aplicarFluxo(e);
  assert.strictEqual(atual(e, id).desfecho, 'fim');
  assert.strictEqual(tar(e, id).estado, 'agente_terminou');
  assert.deepStrictEqual(tar(e, id).trabalhos.map(x => x.nome), ['Programador', 'Testador', 'Revisor']);
  assert.deepStrictEqual(doFluxo(e), []);
});

test('com testes na conexão: roda os testes antes de passar; testes passando seguem, falhando param', () => {
  let { e, id } = cartao(base({ testes: true }));
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  assert.strictEqual(doFluxo(e)[0].tipo, 'testar_fluxo');
  // os testes rodam (rodada nova) e passam
  e = ir(e, id, 'testando');
  e = F.criarExecucao(e, { tarefaId: id, teste: F.testesDoProjeto(e, 'p1')[0], impressao: 'h1' }, { id: 'x1' }).estado;
  assert.deepStrictEqual(doFluxo(e), []);
  e = F.transicionarExecucao(e, 'x1', 'executando').estado;
  e = F.transicionarExecucao(e, 'x1', 'passou').estado;
  e = ir(e, id, 'aguardando_revisao');
  assert.strictEqual(doFluxo(e)[0].tipo, 'avancar_fluxo');
  e = aplicarFluxo(e);
  // agora o Testador termina com OK, mas os testes falham
  e = rodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou', 'testando');
  e = F.criarExecucao(e, { tarefaId: id, teste: F.testesDoProjeto(e, 'p1')[0], impressao: 'h2' }, { id: 'x2' }).estado;
  e = F.transicionarExecucao(e, 'x2', 'executando').estado;
  e = F.transicionarExecucao(e, 'x2', 'falhou').estado;
  e = ir(e, id, 'testes_falharam');
  const [p] = doFluxo(e);
  assert.deepStrictEqual([p.tipo, p.causa], ['parar_fluxo', 'testes']);
  assert.match(p.motivo, /testes falharam depois de Testador: unit/);
  e = aplicarFluxo(e);
  assert.strictEqual(F.colunaDe(e, tar(e, id)), 'qa'); // não passou para o Revisor
});

// ------------------------------------------------------------ falha, dúvida, silêncio, interrupção
test('falha e dúvida informadas pelo agente param o fluxo com o motivo, mesmo com a sessão aberta', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = F.registrarResultado(e, id, atual(e, id).id, { resultado: 'falhou', resumo: 'o build quebra' }).estado;
  const [a] = doFluxo(e);
  assert.deepStrictEqual([a.tipo, a.causa], ['parar_fluxo', 'agente']);
  assert.match(a.motivo, /Programador informou que a etapa falhou: o build quebra/);
  e = aplicarFluxo(e);
  assert.strictEqual(tar(e, id).fluxoParada.motivo, a.motivo);
  e = ir(e, id, 'agente_terminou');
  assert.deepStrictEqual(doFluxo(e), []); // parado: não pede de novo nem passa adiante
});

test('dúvida respondida: o agente escreve OK depois e o fluxo segue sozinho', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  const et = atual(e, id).id;
  e = F.registrarResultado(e, id, et, { resultado: 'duvida', resumo: 'posso mudar a API?' }).estado;
  e = aplicarFluxo(e);
  assert.match(tar(e, id).fluxoParada.motivo, /tem uma dúvida: posso mudar a API\?/);
  e = F.registrarResultado(e, id, et, { resultado: 'ok' }).estado;
  assert.strictEqual(tar(e, id).fluxoParada, null);
  e = ir(e, id, 'agente_terminou');
  assert.strictEqual(doFluxo(e)[0].tipo, 'avancar_fluxo');
});

test('silêncio não é sucesso: o agente parou sem o código e o fluxo para', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ir(e, id, 'agente_terminou');
  const [a] = doFluxo(e);
  assert.deepStrictEqual([a.tipo, a.causa], ['parar_fluxo', 'sem_resultado']);
  assert.match(a.motivo, new RegExp(`sem informar o resultado da etapa \\(o código ${atual(e, id).codigo}\\)`));
  // você confere e confirma: aí segue
  e = aplicarFluxo(e);
  e = F.registrarResultado(e, id, atual(e, id).id, { resultado: 'ok' }, { por: 'voce' }).estado;
  assert.strictEqual(tar(e, id).fluxoParada, null);
  assert.strictEqual(atual(e, id).resultadoPor, 'voce');
  assert.strictEqual(doFluxo(e)[0].tipo, 'avancar_fluxo');
});

test('interrupção, erro e parada por você param o fluxo (com OK ou sem)', () => {
  for (const [estado, causa] of [['interrompida', 'falha'], ['erro', 'falha'], ['parada', 'voce']]) {
    let { e, id } = cartao(base());
    e = chamarERodar(e, id);
    e = ok(e, id);
    e = F.transicionar(e, id, estado, { motivo: 'a sessão sumiu' }).estado;
    const [a] = doFluxo(e);
    assert.deepStrictEqual([a.tipo, a.causa], ['parar_fluxo', causa], estado);
    assert.match(a.motivo, /a sessão sumiu/);
  }
});

test('conflito de arquivos sem decisão para o fluxo; decisão pendente faz esperar', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  e = F.pedirDecisao(e, id, { tipo: 'conflito', texto: 'conflito em app.txt', opcoes: [{ id: 'seguir' }, { id: 'esperar' }] }, { decisaoId: 'd1' }).estado;
  e = F.atualizarTarefa(e, id, { conflitos: [{ arquivo: 'app.txt', com: 'tarefa #2', simulacao: 'conflita' }] }).estado;
  assert.deepStrictEqual(doFluxo(e), []); // espera a sua decisão
  const deixar = F.resolverDecisao(e, id, 'd1', 'esperar').estado;
  assert.deepStrictEqual(doFluxo(deixar).map(a => [a.tipo, a.causa]), [['parar_fluxo', 'conflito']]);
  let seguir = F.resolverDecisao(e, id, 'd1', 'seguir').estado;
  seguir = F.atualizarTarefa(seguir, id, { conflitos: [{ arquivo: 'app.txt', com: 'tarefa #2', simulacao: 'conflita', aceito: true }] }).estado;
  assert.strictEqual(doFluxo(seguir)[0].tipo, 'avancar_fluxo');
});

// ------------------------------------------------------------ pausa, limites, dependências, fila
test('pausar o fluxo do projeto ou do cartão segura o cartão; retomar faz seguir', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  const pausado = F.definirFluxo(e, 'p1', { pausado: true }).estado;
  assert.deepStrictEqual(doFluxo(pausado), []);
  assert.strictEqual(doFluxo(F.definirFluxo(pausado, 'p1', { pausado: false }).estado)[0].tipo, 'avancar_fluxo');
  const cartaoPausado = F.pausarFluxoCartao(e, id, true).estado;
  assert.deepStrictEqual(doFluxo(cartaoPausado), []);
  assert.strictEqual(doFluxo(F.pausarFluxoCartao(cartaoPausado, id, false).estado)[0].tipo, 'avancar_fluxo');
});

test('limites e fila: o próximo agente espera vaga, a fila pausada, a confirmação de efeitos externos e as dependências', () => {
  let e = base();
  e = { ...e, config: { ...e.config, limitesPorProjeto: { p1: 1 } } };
  // outro cartão ocupa a única vaga
  let outro; ({ e, id: outro } = cartao(e, 'rev'));
  e = chamarERodar(e, outro);
  let id; ({ e, id } = cartao(e));
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  e = aplicarFluxo(e);
  assert.strictEqual(tar(e, id).estado, 'na_fila');
  assert.ok(!F.planejar(e).some(a => a.tipo === 'iniciar_tarefa'));  // sem vaga
  e = ir(e, outro, 'agente_terminou');
  assert.ok(F.planejar(e).some(a => a.tipo === 'iniciar_tarefa' && a.tarefaId === id)); // vagou
  assert.ok(!F.planejar({ ...e, pausada: true }).some(a => a.tipo === 'iniciar_tarefa')); // fila pausada
  const externo = F.atualizarTarefa(e, id, { efeitosExternos: true }).estado;
  assert.deepStrictEqual(F.planejar(externo).filter(a => a.tarefaId === id).map(a => a.tipo), ['pedir_confirmacao']);
  // dependência ainda não concluída: o cartão fica esperando
  let dep; ({ e, id: dep } = cartao(e, 'entrada'));
  const comDep = F.definirDependencias(e, id, [dep]).estado;
  assert.deepStrictEqual(F.planejar(comDep).filter(a => a.tarefaId === id).map(a => a.tipo), ['bloquear']);
});

// ------------------------------------------------------------ duplicidade e reinício
test('sem execução duplicada: avançar a mesma etapa duas vezes é recusado, também depois de recarregar', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  const etapa = atual(e, id).id;
  e = F.avancarFluxo(e, id, etapa, { agora: T0 }).estado;
  assert.throws(() => F.avancarFluxo(e, id, etapa), /já foi encerrada/);
  // "reinício": o estado gravado volta do disco
  const relido = JSON.parse(JSON.stringify(e));
  assert.deepStrictEqual(doFluxo(relido), []);
  assert.strictEqual(F.planejar(relido).filter(a => a.tipo === 'iniciar_tarefa' && a.tarefaId === id).length, 1);
  assert.strictEqual(tar(relido, id).trabalhos.filter(x => x.agenteId === 'qa').length, 1);
});

test('reinício: OK gravado antes de fechar segue uma vez só; sessão perdida vira interrupção e para o fluxo', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = F.ligarSessaoEtapa(e, id, atual(e, id).id, 7).estado;
  e = F.atualizarTarefa(e, id, { sessao: { ptyId: 7, pid: 1 } }).estado;
  e = ok(e, id);
  // reabre com a sessão viva: nada muda e o fluxo espera o agente parar
  const viva = F.reconciliar(JSON.parse(JSON.stringify(e)), [{ id: 7, alive: true, meta: { taskId: id } }]).estado;
  assert.strictEqual(tar(viva, id).estado, 'agente');
  assert.deepStrictEqual(doFluxo(viva), []);
  let terminou = ir(viva, id, 'agente_terminou');
  assert.strictEqual(doFluxo(terminou).length, 1);
  terminou = aplicarFluxo(terminou);
  assert.deepStrictEqual(doFluxo(JSON.parse(JSON.stringify(terminou))), []);
  // reabre sem a sessão: interrompida, e o fluxo para em vez de seguir
  const morta = F.reconciliar(JSON.parse(JSON.stringify(e)), []).estado;
  assert.strictEqual(tar(morta, id).estado, 'interrompida');
  const [a] = doFluxo(morta);
  assert.deepStrictEqual([a.tipo, a.causa], ['parar_fluxo', 'falha']);
});

// ------------------------------------------------------------ mão humana no meio
test('mover à mão ou chamar outro agente encerra a etapa atual: o fluxo não segue dela', () => {
  let { e, id } = cartao(base());
  e = chamarERodar(e, id);
  e = ok(e, id);
  e = ir(e, id, 'agente_terminou');
  const movido = F.moverTarefa(e, id, 'rev').estado;
  assert.strictEqual(tar(movido, id).trabalhos.at(-1).desfecho, 'movido');
  assert.deepStrictEqual(doFluxo(movido), []);
  // chamar de novo no Programador: etapa nova, a anterior fica como substituída
  const r = F.chamarAgente(e, id, { agora: T0 });
  assert.deepStrictEqual(r.tarefa.trabalhos.map(x => x.desfecho), ['substituida', null]);
  assert.deepStrictEqual(doFluxo(r.estado), []);
});

test('agente fora de qualquer fluxo funciona como antes (sem paradas nem avanço)', () => {
  let { e, id } = cartao(base({ conexoes: [] }));
  e = chamarERodar(e, id);
  e = ir(e, id, 'agente_terminou');
  assert.deepStrictEqual(doFluxo(e), []);
});
