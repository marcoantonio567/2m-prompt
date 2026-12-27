// Git para a fila: uma worktree (pasta isolada) e uma branch por tarefa.
// Só usa comandos que não destroem nada: nunca --force, reset, checkout, clean, stash, commit, merge
// nem apaga branch. Para comparar arquivos usa "hash-object" sem -w (não grava nada no repositório)
// e "merge-file" sobre cópias temporárias (simula a mesclagem sem tocar em branch nenhuma).
// Testado em test/fila-worktree.test.js.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

function criarGit({ bin = 'git', env = process.env } = {}) {
  return function git(cwd, args, { input = null, timeout = 60000 } = {}) {
    return new Promise((resolve) => {
      const out = [], err = [];
      let p;
      try {
        p = spawn(bin, args, { cwd, windowsHide: true, env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } });
      } catch (e) { resolve({ code: -1, stdout: '', stderr: e.message, buf: Buffer.alloc(0) }); return; }
      const timer = setTimeout(() => { try { p.kill(); } catch {} }, timeout);
      p.stdout.on('data', d => out.push(d));
      p.stderr.on('data', d => err.push(d));
      p.on('error', e => { clearTimeout(timer); resolve({ code: -1, stdout: '', stderr: e.message, buf: Buffer.alloc(0) }); });
      p.on('close', code => {
        clearTimeout(timer);
        const buf = Buffer.concat(out);
        resolve({ code, stdout: buf.toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), buf });
      });
      if (input != null) p.stdin.end(input); else p.stdin.end();
    });
  };
}

const saida = (r) => (r.stdout + (r.stderr ? (r.stdout ? '\n' : '') + r.stderr : '')).trim();
const mesmoCaminho = (a, b) => path.resolve(a).toLowerCase().replace(/[\\/]+$/, '') === path.resolve(b).toLowerCase().replace(/[\\/]+$/, '');
const sha1 = (x) => crypto.createHash('sha1').update(x).digest('hex');
const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
const REQS = ['requirements.txt', 'requirements-dev.txt', 'Pipfile.lock', 'poetry.lock'];

function criarWorktrees({ git = criarGit() } = {}) {
  // ---------------------------------------------------------------- leitura
  async function topo(cwd) {
    if (!cwd || !fs.existsSync(cwd)) return null;
    const r = await git(cwd, ['rev-parse', '--show-toplevel']);
    return r.code === 0 ? path.normalize(r.stdout.trim()) : null;
  }

  async function listar(top) {
    const r = await git(top, ['worktree', 'list', '--porcelain']);
    if (r.code !== 0) return [];
    const out = [];
    let cur = null;
    for (const linha of r.stdout.split(/\r?\n/)) {
      if (linha.startsWith('worktree ')) { cur = { pasta: path.normalize(linha.slice(9)) }; out.push(cur); }
      else if (!cur) continue;
      else if (linha.startsWith('HEAD ')) cur.head = linha.slice(5);
      else if (linha.startsWith('branch ')) cur.branch = linha.slice(7).replace(/^refs\/heads\//, '');
      else if (linha === 'detached') cur.detached = true;
      else if (linha.startsWith('locked')) cur.travada = linha.slice(7) || true;
      else if (linha.startsWith('prunable')) cur.orfa = linha.slice(9) || true;
    }
    return out;
  }

  // arquivos com alteração (inclui novos não ignorados): [{ x, y, path }]
  async function status(dir) {
    const r = await git(dir, ['status', '--porcelain=v1', '-z', '-uall']);
    if (r.code !== 0) throw new Error(saida(r) || 'git status falhou');
    const partes = r.stdout.split('\0');
    const out = [];
    for (let i = 0; i < partes.length; i++) {
      const e = partes[i];
      if (!e) continue;
      const f = { x: e[0], y: e[1], path: e.slice(3) };
      if (f.x === 'R' || f.x === 'C') f.orig = partes[++i];
      out.push(f);
    }
    return out;
  }

  // ---------------------------------------------------------------- antes de criar
  // { ok, erros[], avisos[], top, baseSha, baseRef, alteracoesLocais }
  async function verificarAntes({ repo, base = 'HEAD', branch, pasta }) {
    const erros = [], avisos = [];
    const top = await topo(repo);
    if (!top) return { ok: false, erros: ['A pasta do projeto não é um repositório Git (ou não existe).'], avisos };
    const head = await git(top, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head.code !== 0) erros.push('O repositório ainda não tem nenhum commit: não dá para criar uma worktree.');
    const b = await git(top, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
    const baseSha = b.code === 0 ? b.stdout.trim() : null;
    if (!baseSha && !erros.length) erros.push(`A base “${base}” não é um commit nem uma branch deste repositório.`);
    let baseRef = null;
    if (base === 'HEAD') {
      const s = await git(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      baseRef = s.code === 0 ? s.stdout.trim() : null;
    } else {
      const s = await git(top, ['rev-parse', '--symbolic-full-name', base]);
      const full = s.code === 0 ? s.stdout.trim() : '';
      baseRef = full.startsWith('refs/heads/') ? full.slice(11) : full.startsWith('refs/remotes/') ? full.slice(13) : null;
    }
    if (branch) {
      const f = await git(top, ['check-ref-format', '--branch', branch]);
      if (f.code !== 0) erros.push(`“${branch}” não é um nome de branch válido.`);
      const ex = await git(top, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
      if (ex.code === 0) erros.push(`A branch “${branch}” já existe. Nada foi alterado.`);
    }
    if (pasta) {
      if (fs.existsSync(pasta)) erros.push(`A pasta ${pasta} já existe. Nada foi alterado.`);
      for (const w of await listar(top)) {
        if (mesmoCaminho(w.pasta, pasta)) erros.push(`O Git já tem uma worktree registrada em ${pasta}.`);
        if (w.orfa) avisos.push(`Há uma worktree registrada cuja pasta sumiu (${w.pasta}). Ela não atrapalha; “git worktree prune” limpa o registro, se você quiser.`);
      }
    }
    let alteracoesLocais = [];
    try { alteracoesLocais = await status(top); } catch {}
    if (alteracoesLocais.length) {
      avisos.push(`O projeto principal tem ${alteracoesLocais.length} arquivo(s) com alterações não commitadas. Elas não vão para a tarefa: a worktree nasce do commit ${baseSha ? baseSha.slice(0, 7) : base}.`);
    }
    for (const [arq, txt] of [['MERGE_HEAD', 'um merge'], ['rebase-merge', 'um rebase'], ['rebase-apply', 'um rebase'], ['CHERRY_PICK_HEAD', 'um cherry-pick']]) {
      const g = await git(top, ['rev-parse', '--git-path', arq]);
      const p = g.code === 0 ? path.resolve(top, g.stdout.trim()) : null;
      if (p && fs.existsSync(p)) avisos.push(`O projeto principal está no meio de ${txt}. A worktree não é afetada, mas confira antes de integrar.`);
    }
    return { ok: !erros.length, erros, avisos, top, baseSha, baseRef, alteracoesLocais: alteracoesLocais.map(f => f.path) };
  }

  // cria a worktree com uma branch nova a partir do commit base. Nada é criado se algo não estiver certo.
  async function criar({ repo, base = 'HEAD', branch, pasta }) {
    const v = await verificarAntes({ repo, base, branch, pasta });
    if (!v.ok) { const e = new Error(v.erros.join('\n')); e.verificacao = v; throw e; }
    fs.mkdirSync(path.dirname(pasta), { recursive: true });
    const r = await git(v.top, ['worktree', 'add', '-b', branch, pasta, v.baseSha], { timeout: 300000 });
    if (r.code !== 0) { const e = new Error('git worktree add falhou:\n' + saida(r)); e.verificacao = v; throw e; }
    return { pasta: path.normalize(pasta), branch, baseSha: v.baseSha, baseRef: v.baseRef, top: v.top, avisos: v.avisos, criadaEm: new Date().toISOString() };
  }

  // ---------------------------------------------------------------- dependências do projeto
  // node_modules (e venv do Python) do checkout principal entram por junção quando o arquivo de
  // versões é igual: não instala nada. Diferente: devolve a pendência para uma pessoa decidir.
  async function ligarDependencias({ top, pasta }) {
    const ligados = [], pendencias = [];
    const igual = (rel) => {
      const a = path.join(top, rel), b = path.join(pasta, rel);
      const ea = fs.existsSync(a), eb = fs.existsSync(b);
      if (!ea && !eb) return null;
      if (ea !== eb) return false;
      return sha1(fs.readFileSync(a)) === sha1(fs.readFileSync(b));
    };
    // com a barra no fim o Git entende como pasta ("node_modules/" no .gitignore só vale para pastas)
    const ignorado = async (rel) => (await git(pasta, ['check-ignore', '-q', rel + '/'])).code === 0;
    const ligar = async (rel, quais) => {
      const origem = path.join(top, rel), destino = path.join(pasta, rel);
      if (!fs.existsSync(origem) || fs.existsSync(destino)) return;
      const difs = quais.filter(f => igual(f) === false);
      if (difs.length) { pendencias.push(`${difs.join(', ')} mudou em relação ao projeto principal: ${rel} precisa ser instalado na worktree (decisão sua).`); return; }
      if (!(await ignorado(rel))) { pendencias.push(`${rel} não está no .gitignore: não vou ligar a pasta do projeto principal.`); return; }
      fs.symlinkSync(origem, destino, 'junction');
      ligados.push(rel);
    };
    if (fs.existsSync(path.join(pasta, 'package.json'))) await ligar('node_modules', LOCKFILES);
    for (const nome of ['venv', '.venv', 'env']) {
      if (fs.existsSync(path.join(top, nome, 'pyvenv.cfg'))) await ligar(nome, REQS);
    }
    return { ligados, pendencias };
  }

  // ---------------------------------------------------------------- estado dos arquivos
  // impressão digital: muda se qualquer arquivo (rastreado ou novo, não ignorado) mudar
  async function impressao(pasta) {
    const h = crypto.createHash('sha1');
    const head = await git(pasta, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    h.update('HEAD ' + head.stdout.trim() + '\n');
    const st = await git(pasta, ['status', '--porcelain=v1', '-z', '-uall']);
    if (st.code !== 0) throw new Error(saida(st) || 'git status falhou');
    h.update(st.buf);
    const diff = await git(pasta, ['diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv'], { timeout: 120000 });
    if (diff.code !== 0) throw new Error(saida(diff) || 'git diff falhou');
    h.update(diff.buf);
    for (const e of st.stdout.split('\0')) {
      if (!e.startsWith('?? ')) continue;
      const rel = e.slice(3), f = path.join(pasta, rel);
      try {
        const s = fs.statSync(f);
        if (s.isFile() && s.size <= 20 * 1024 * 1024) h.update(rel + '\0' + sha1(fs.readFileSync(f)) + '\n');
        else h.update(rel + '\0' + s.size + ':' + s.mtimeMs + '\n');
      } catch { h.update(rel + '\0?\n'); }
    }
    return h.digest('hex').slice(0, 20);
  }

  // o que a tarefa mudou em relação à base: [{ path, status: 'M'|'A'|'D'|'R'|'N', orig? }]
  async function arquivosAlterados(pasta, baseSha) {
    const out = new Map();
    const d = await git(pasta, ['diff', '--name-status', '-z', '--no-renames', baseSha]);
    if (d.code !== 0) throw new Error(saida(d) || 'git diff falhou');
    const p = d.stdout.split('\0').filter(Boolean);
    for (let i = 0; i + 1 < p.length; i += 2) out.set(p[i + 1], { path: p[i + 1], status: p[i][0] });
    const n = await git(pasta, ['ls-files', '--others', '--exclude-standard', '-z']);
    for (const f of n.stdout.split('\0').filter(Boolean)) out.set(f, { path: f, status: 'N' });
    return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async function diffArquivo(pasta, baseSha, arquivo) {
    const novo = await git(pasta, ['ls-files', '--others', '--exclude-standard', '--', arquivo]);
    const r = novo.stdout.trim()
      ? await git(pasta, ['diff', '--no-index', '--no-ext-diff', '--', '/dev/null', arquivo])
      : await git(pasta, ['diff', '--no-ext-diff', baseSha, '--', arquivo]);
    return r.stdout.length > 200000 ? r.stdout.slice(0, 200000) + '\n…(cortado)' : r.stdout;
  }

  // ---------------------------------------------------------------- comparar conteúdo
  // id do blob que o arquivo teria (com os filtros de fim de linha do repositório), sem gravar nada.
  // null = o arquivo não existe
  async function blobDoArquivo(repoDir, rel) {
    const f = path.join(repoDir, rel);
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
    const r = await git(repoDir, ['hash-object', `--path=${rel}`, '--', f]);
    return r.code === 0 ? r.stdout.trim() : 'erro:' + rel;
  }
  async function blobNoCommit(repoDir, ref, rel) {
    const r = await git(repoDir, ['rev-parse', '--verify', '--quiet', `${ref}:${rel}`]);
    return r.code === 0 ? r.stdout.trim() : null;
  }
  async function conteudoNoCommit(repoDir, ref, rel) {
    const r = await git(repoDir, ['show', `${ref}:${rel}`]);
    return r.code === 0 ? r.buf : null;
  }

  // arquivos que mudaram no repositório entre dois commits
  async function mudouEntre(top, de, ate) {
    const r = await git(top, ['diff', '--name-only', '-z', '--no-renames', de, ate]);
    return r.code === 0 ? r.stdout.split('\0').filter(Boolean) : [];
  }

  // as mudanças de uma tarefa já estão em "ref" (ex.: main depois que você integrou)?
  // { integrada, faltando: [arquivos] }
  async function mudancasPresentes({ pasta, baseSha, top, ref = 'HEAD' }) {
    const faltando = [];
    for (const f of await arquivosAlterados(pasta, baseSha)) {
      const naTarefa = await blobDoArquivo(pasta, f.path);
      const noRef = await blobNoCommit(top, ref, f.path);
      if (naTarefa !== noRef) faltando.push(f.path);
    }
    return { integrada: !faltando.length, faltando };
  }

  // Simula mesclar um arquivo: base (commit), "nosso" e "deles" (Buffer ou null = apagado).
  // 'sem_conflito' | 'conflita' | 'desconhecido' (binário ou erro)
  async function simularArquivo({ cwd, base, nosso, deles }) {
    const texto = (b) => (b || Buffer.alloc(0)).toString('utf8').replace(/\r\n/g, '\n');
    if (nosso == null && deles == null) return 'sem_conflito';
    if (nosso == null || deles == null) {
      // não existia na base: só um lado criou o arquivo, não há o que conflitar
      if (base == null) return 'sem_conflito';
      // um lado apagou: só não conflita se o outro não mudou nada
      const outro = nosso == null ? deles : nosso;
      return base && texto(base) === texto(outro) ? 'sem_conflito' : 'conflita';
    }
    const binario = [base, nosso, deles].some(b => b && b.includes(0));
    if (!binario && texto(nosso) === texto(deles)) return 'sem_conflito';
    if (binario) return 'desconhecido';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '2m-merge-'));
    try {
      const [a, o, b] = ['nosso', 'base', 'deles'].map(n => path.join(tmp, n));
      fs.writeFileSync(a, texto(nosso)); fs.writeFileSync(o, texto(base)); fs.writeFileSync(b, texto(deles));
      const r = await git(cwd, ['merge-file', '-p', '--diff3', a, o, b]);
      if (r.code === 0) return 'sem_conflito';
      return r.code > 0 ? 'conflita' : 'desconhecido';
    } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
  }
  const lerArquivo = (dir, rel) => { try { const f = path.join(dir, rel); return fs.statSync(f).isFile() ? fs.readFileSync(f) : null; } catch { return null; } };

  // ---------------------------------------------------------------- remover
  // Só remove worktree limpa. Antes, desfaz as junções (node_modules, venv) para o Git
  // não entrar nelas e apagar o que é do projeto principal. A branch fica.
  async function remover({ top, pasta }) {
    if (!fs.existsSync(pasta)) return { ok: false, log: 'A pasta da worktree não existe mais.' };
    let pend;
    try { pend = await status(pasta); } catch (e) { return { ok: false, log: e.message }; }
    if (pend.length) return { ok: false, log: `A worktree tem ${pend.length} arquivo(s) com alterações. Nada foi removido.` };
    for (const nome of ['node_modules', 'venv', '.venv', 'env']) {
      const p = path.join(pasta, nome);
      try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch {}
    }
    const r = await git(top, ['worktree', 'remove', pasta]);
    return { ok: r.code === 0, log: saida(r) };
  }

  async function existe(pasta) { return !!pasta && fs.existsSync(pasta) && !!(await topo(pasta)); }

  return {
    git, topo, listar, status, verificarAntes, criar, ligarDependencias, impressao, arquivosAlterados, diffArquivo,
    blobDoArquivo, blobNoCommit, conteudoNoCommit, mudouEntre, mudancasPresentes, simularArquivo, lerArquivo, remover, existe,
  };
}

module.exports = { criarGit, criarWorktrees, mesmoCaminho };
