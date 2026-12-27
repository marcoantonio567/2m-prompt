// Bloqueios exclusivos por arquivo (ex.: "desktop:local" para testes que usam mouse, teclado e foco).
// Cada bloqueio é um arquivo criado com 'wx' (falha se já existe): funciona entre processos, então
// scripts de fora do app também podem respeitar. O conteúdo diz quem segura e desde quando.
// Um bloqueio só é tomado de outro dono quando estaVivo(info) diz que ele morreu; o arquivo antigo
// é guardado como ".abandonado-<data>" (evidência), nunca simplesmente apagado.
// Testado em test/fila-bloqueios.test.js.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VAZIO_ABANDONADO_MS = 30 * 1000; // arquivo vazio/ilegível há tanto tempo: quem criava morreu no meio

function pidVivo(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
const estaVivoPadrao = (info) => pidVivo(info?.dono?.pid ?? info?.pid);

// "desktop:local" -> "desktop%3Alocal.lock" (sem caracteres proibidos no Windows)
function nomeArquivo(nome) {
  const n = String(nome || '').trim();
  if (!n || n.length > 120) throw new Error('Nome de bloqueio inválido.');
  return encodeURIComponent(n).replace(/\*/g, '%2A') + '.lock';
}

function criarBloqueios(dir, { estaVivo = estaVivoPadrao } = {}) {
  const arq = (nome) => path.join(dir, nomeArquivo(nome));

  // { info } | { ilegivel: true, idadeMs } | null (não existe)
  function ler(f) {
    let txt;
    try { txt = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    try { const info = JSON.parse(txt); if (info && info.token) return { info }; } catch {}
    let idadeMs = 0;
    try { idadeMs = Date.now() - fs.statSync(f).mtimeMs; } catch { return null; }
    return { ilegivel: true, idadeMs };
  }

  function criar(f, nome, dono) {
    const info = { nome, token: crypto.randomBytes(12).toString('hex'), dono: dono || {}, pid: process.pid, criadoEm: new Date().toISOString() };
    const fd = fs.openSync(f, 'wx');
    try { fs.writeSync(fd, JSON.stringify(info)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return info;
  }

  // tira do caminho um bloqueio morto, conferindo que é o mesmo que foi lido (outro pode ter acabado de criar)
  function aposentar(f, tokenVisto) {
    const destino = `${f}.abandonado-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    try { fs.renameSync(f, destino); } catch (e) { if (e.code === 'ENOENT') return true; return false; }
    const r = ler(destino);
    const mesmo = tokenVisto == null ? !r?.info : r?.info?.token === tokenVisto;
    if (mesmo) return true;
    // levou o bloqueio novo de outra pessoa: devolve (link falha se já recriaram, e aí o novo fica)
    try { fs.linkSync(destino, f); fs.unlinkSync(destino); } catch {}
    return false;
  }

  // { ok: true, token, info } | { ok: false, info (de quem segura) }
  function adquirir(nome, dono) {
    fs.mkdirSync(dir, { recursive: true });
    const f = arq(nome);
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      try {
        const info = criar(f, nome, dono);
        return { ok: true, token: info.token, info };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      const r = ler(f);
      if (!r) continue; // sumiu entre uma coisa e outra: tenta de novo
      if (r.ilegivel) {
        if (r.idadeMs < VAZIO_ABANDONADO_MS) return { ok: false, info: { nome, dono: { descricao: 'sendo criado agora' } } };
        if (!aposentar(f, null)) continue;
        continue;
      }
      let vivo = true;
      try { vivo = estaVivo(r.info) !== false; } catch { vivo = true; }
      if (vivo) return { ok: false, info: r.info };
      aposentar(f, r.info.token);
    }
    const r = ler(f);
    return { ok: false, info: r?.info || { nome } };
  }

  // só quem tem o token libera
  function liberar(nome, token) {
    const f = arq(nome);
    const r = ler(f);
    if (!r?.info || r.info.token !== token) return false;
    try { fs.unlinkSync(f); return true; } catch { return false; }
  }

  function consultar(nome) {
    const r = ler(arq(nome));
    return r?.info || null;
  }

  function listar() {
    let nomes = [];
    try { nomes = fs.readdirSync(dir).filter(n => n.endsWith('.lock')); } catch { return []; }
    const out = [];
    for (const n of nomes) { const r = ler(path.join(dir, n)); if (r?.info) out.push(r.info); }
    return out;
  }

  // bloqueios cujo dono morreu (para mostrar; não remove)
  const abandonados = () => listar().filter(info => { try { return estaVivo(info) === false; } catch { return false; } });

  return { adquirir, liberar, consultar, listar, abandonados };
}

module.exports = { criarBloqueios, pidVivo, nomeArquivo };
