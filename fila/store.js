// Onde a fila fica guardada: %APPDATA%\2M Prompt\fila\
//   tarefas.json   estado atual (gravação atômica, com .bak da versão anterior)
//   eventos.jsonl  diário: uma linha por mudança, só acrescenta (auditoria e recuperação)
//   logs\<tarefa>\<execução>.log   saída dos testes
// Só o processo principal grava aqui. Os dados do app (2m-prompt-data.json) continuam separados:
// a interface grava aquele arquivo inteiro e apagaria o que outro processo pusesse nele.
// Testado em test/fila-store.test.js.
'use strict';
const fs = require('fs');
const path = require('path');
const { novoEstado, migrarConfig } = require('./estados');

const VERSAO = 1;
const ID_SEGURO = /^[A-Za-z0-9_-]{1,64}$/;

function validar(estado) {
  if (!estado || typeof estado !== 'object') throw new Error('formato inválido');
  if (!Array.isArray(estado.tarefas) || !Array.isArray(estado.execucoes)) throw new Error('faltam as listas de tarefas/execuções');
  return {
    ...novoEstado(), ...estado,
    config: migrarConfig(estado.config).config, // configurações antigas são convertidas (ver migrarConfig)
    testesPorProjeto: estado.testesPorProjeto || {},
    agentesPorProjeto: estado.agentesPorProjeto || {},
    fluxosPorProjeto: estado.fluxosPorProjeto || {},
    quadrosPorProjeto: estado.quadrosPorProjeto || {},
  };
}

function criarStore(dir) {
  const arquivo = path.join(dir, 'tarefas.json');
  const diario = path.join(dir, 'eventos.jsonl');
  const pastaLogs = path.join(dir, 'logs');
  let atual = null;
  let somenteLeitura = false;

  function lerArquivo(f) {
    const txt = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(txt);
  }

  // { estado, avisos[] }. Arquivo estragado: guarda uma cópia e tenta o .bak; nunca apaga nada.
  let migrada = false; // a configuração foi convertida de um formato antigo e ainda não foi gravada
  function carregar() {
    const avisos = [];
    migrada = false;
    let estado = null;
    try {
      const bruto = lerArquivo(arquivo);
      if ((bruto.versao || 0) > VERSAO) {
        somenteLeitura = true;
        avisos.push(`A fila foi gravada por uma versão mais nova do app (formato ${bruto.versao}). Ela fica só para leitura, para não estragar os dados.`);
      }
      estado = validar(bruto);
      const mig = migrarConfig(bruto.config);
      if (mig.migrou) {
        migrada = true;
        avisos.push(`O limite de agentes agora é por projeto, sem teto somando todos. O limite antigo (${mig.config.limiteGlobalAntigo} para todos os projetos juntos) virou ${mig.config.limitePadrao} por projeto; mude o de cada um no botão 👥 da barra da fila.`);
      }
    } catch (e) {
      if (e.code !== 'ENOENT') {
        const copia = arquivo + '.corrompido-' + Date.now();
        try { fs.copyFileSync(arquivo, copia); } catch {}
        avisos.push(`O arquivo da fila não abriu (${e.message}). Uma cópia ficou em ${path.basename(copia)}.`);
        try {
          estado = validar(lerArquivo(arquivo + '.bak'));
          avisos.push('A fila foi recuperada da cópia anterior (.bak).');
        } catch { estado = null; }
      }
    }
    atual = estado || novoEstado();
    return { estado: atual, avisos };
  }

  function salvar(estado) {
    if (somenteLeitura) throw new Error('A fila está só para leitura (gravada por uma versão mais nova do app).');
    fs.mkdirSync(dir, { recursive: true });
    const tmp = arquivo + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ ...estado, versao: VERSAO }, null, 2), 'utf8');
    if (fs.existsSync(arquivo)) { try { fs.copyFileSync(arquivo, arquivo + '.bak'); } catch {} }
    fs.renameSync(tmp, arquivo);
    atual = estado;
    return estado;
  }

  function registrar(eventos) {
    const lista = (Array.isArray(eventos) ? eventos : [eventos]).filter(Boolean);
    if (!lista.length) return;
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(diario, lista.map(e => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  }

  // aplica uma mudança: fn(estado) -> { estado, evento?, eventos? } ; grava e anota no diário
  function aplicar(fn) {
    if (!atual) carregar();
    const r = fn(atual) || {};
    const novo = r.estado || atual;
    if (novo !== atual) salvar(novo);
    registrar([...(r.eventos || []), ...(r.evento ? [r.evento] : [])]);
    return r;
  }

  // ---------------------------------------------------------------- logs
  function caminhoLog(tarefaId, execId) {
    if (!ID_SEGURO.test(String(tarefaId)) || !ID_SEGURO.test(String(execId))) throw new Error('Identificador inválido para o log.');
    return path.join(pastaLogs, String(tarefaId), String(execId) + '.log');
  }
  function anexarLog(tarefaId, execId, texto) {
    const f = caminhoLog(tarefaId, execId);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, texto, 'utf8');
    return f;
  }
  // o fim do log (os últimos maxBytes)
  function lerLog(tarefaId, execId, { maxBytes = 200 * 1024 } = {}) {
    const f = caminhoLog(tarefaId, execId);
    let fd;
    try { fd = fs.openSync(f, 'r'); } catch { return { texto: '', cortado: false, tamanho: 0 }; }
    try {
      const tamanho = fs.fstatSync(fd).size;
      const n = Math.min(tamanho, maxBytes);
      const buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, tamanho - n);
      return { texto: buf.toString('utf8'), cortado: tamanho > n, tamanho };
    } finally { fs.closeSync(fd); }
  }

  function lerEventos({ ultimos = 500, filtro = null } = {}) {
    let txt = '';
    try { txt = fs.readFileSync(diario, 'utf8'); } catch { return []; }
    const out = [];
    for (const linha of txt.split('\n')) {
      if (!linha.trim()) continue;
      try { const e = JSON.parse(linha); if (!filtro || filtro(e)) out.push(e); } catch {}
    }
    return out.slice(-ultimos);
  }

  return {
    dir, arquivo, diario,
    carregar, salvar, registrar, aplicar,
    get estado() { if (!atual) carregar(); return atual; },
    get somenteLeitura() { return somenteLeitura; },
    get migrada() { return migrada; },
    caminhoLog, anexarLog, lerLog, lerEventos,
  };
}

module.exports = { criarStore, VERSAO };
