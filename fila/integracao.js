// Estado de integração de uma tarefa: as mudanças dela já estão na branch de destino?
// Responde com o que dá para PROVAR pelo Git; o resto vira "Impossível determinar". Concluir ou
// aprovar a revisão não entra aqui: só o conteúdo e o histórico do repositório.
//
// Só lê: rev-parse, merge-base, rev-list, diff, status, ls-files, cherry, log, patch-id, cat-file,
// hash-object (sem -w) e merge-file sobre cópias temporárias (via worktree.js). Nunca mescla,
// commita, faz checkout, push nem remove nada. Testado em test/fila-integracao.test.js.
//
// Estados:
//   mesclada      as mudanças da tarefa estão no destino (com o método que provou)
//   pendente      há mudanças da tarefa que não estão no destino; mesclar não daria conflito
//   conflito      há mudanças que não estão no destino e mesclar daria conflito em algum arquivo
//   sem_mudancas  a tarefa não mudou nada em relação à base
//   desconhecido  não deu para comprovar (motivo explica)
'use strict';
const path = require('path');

const INTEGRACAO = {
  mesclada: 'Mesclada',
  pendente: 'Pendente de mesclagem',
  conflito: 'Em conflito',
  sem_mudancas: 'Nada para mesclar',
  desconhecido: 'Impossível determinar',
};
const METODO = {
  merge: 'os commits da tarefa fazem parte do histórico do destino (merge ou fast-forward)',
  conteudo: 'o conteúdo de todos os arquivos alterados é igual no destino (squash, cherry-pick ou cópia)',
  cherry_pick: 'cada commit da tarefa tem um commit equivalente no destino (cherry-pick)',
  squash: 'um commit do destino tem exatamente as mesmas mudanças da tarefa (squash)',
};
const MAX_COMMITS_PATCH = 400; // commits do destino examinados para achar um squash equivalente

async function verificarIntegracao(W, { top, pasta = null, branch = null, baseSha, destino, pontaConhecida = null }) {
  const git = W.git;
  const r = {
    estado: 'desconhecido', destino: destino || null, destinoSha: null, ponta: null, origem: null,
    metodo: null, motivo: '', arquivos: 0, noDestino: 0, pendentes: [], conflitantes: [], incertos: [],
    naoCommitadas: 0, commits: 0, avisos: [],
  };
  const desconhecido = (motivo) => ({ ...r, estado: 'desconhecido', motivo });
  const ok = async (cwd, args) => (await git(cwd, args)).code === 0;
  const revParse = async (cwd, ref) => { const x = await git(cwd, ['rev-parse', '--verify', '--quiet', ref]); return x.code === 0 ? x.stdout.trim() : null; };

  // ---------------------------------------------------------------- repositório e destino
  if (!top || !(await W.topo(top))) return desconhecido('o repositório do projeto não foi encontrado');
  if (!destino) return desconhecido('não há branch de destino (a worktree nasceu de um commit, não de uma branch): escolha a branch de destino');
  if (branch && (destino === branch || destino === `refs/heads/${branch}`)) return desconhecido('a branch de destino é a própria branch da tarefa');
  // branch local primeiro; depois qualquer ref (ex.: origin/main)
  r.destinoSha = (await revParse(top, `refs/heads/${destino}^{commit}`)) || (await revParse(top, `${destino}^{commit}`));
  if (!r.destinoSha) return desconhecido(`a branch de destino “${destino}” não existe no repositório`);
  const dsha = r.destinoSha;

  // ---------------------------------------------------------------- de onde vem o trabalho da tarefa
  let naWorktree = false;
  if (pasta && (await W.existe(pasta))) {
    // a pasta precisa ser uma worktree deste mesmo repositório
    const comum = async (d) => {
      const x = await git(d, ['rev-parse', '--git-common-dir']); // relativo à pasta em Gits antigos
      return x.code === 0 ? path.resolve(d, x.stdout.trim()).toLowerCase().replace(/[\\/]+$/, '') : null;
    };
    const [a, b] = await Promise.all([comum(pasta), comum(top)]);
    if (a && a === b) naWorktree = true;
    else r.avisos.push('a pasta da worktree não pertence mais a este repositório; ela foi ignorada');
  }
  if (naWorktree) {
    r.origem = 'worktree';
    r.ponta = await revParse(pasta, 'HEAD');
    const hb = await git(pasta, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    const atual = hb.code === 0 ? hb.stdout.trim() : null;
    if (branch && atual !== branch) r.avisos.push(`a worktree está em ${atual ? `“${atual}”` : 'um commit solto'}, não na branch da tarefa “${branch}”: comparando o que está na pasta`);
    try { r.naoCommitadas = (await W.status(pasta)).length; }
    catch (e) { return desconhecido('não deu para ler as alterações da worktree: ' + e.message); }
  } else {
    const bsha = branch ? await revParse(top, `refs/heads/${branch}^{commit}`) : null;
    if (bsha) {
      r.origem = 'branch'; r.ponta = bsha;
      r.avisos.push('a worktree não existe mais: comparando pela branch da tarefa');
    } else if (pontaConhecida && (await ok(top, ['cat-file', '-e', `${pontaConhecida}^{commit}`]))) {
      r.origem = 'commit_registrado'; r.ponta = pontaConhecida;
      r.avisos.push('a worktree e a branch não existem mais: comparando pelo último commit registrado da tarefa');
    } else {
      return desconhecido(branch ? `a worktree e a branch “${branch}” não existem mais, e não há commit registrado para comparar` : 'a worktree não existe mais e não há branch nem commit para comparar');
    }
  }
  if (!r.ponta) return desconhecido('a worktree não tem nenhum commit');
  if (!baseSha || !(await ok(top, ['cat-file', '-e', `${baseSha}^{commit}`]))) return desconhecido('o commit de base da tarefa não existe mais no repositório');

  // ---------------------------------------------------------------- o que a tarefa mudou
  let arquivos;
  try {
    if (naWorktree) arquivos = await W.arquivosAlterados(pasta, baseSha);
    else {
      const d = await git(top, ['diff', '--name-status', '-z', '--no-renames', baseSha, r.ponta]);
      if (d.code !== 0) throw new Error(d.stderr.trim() || 'git diff falhou');
      const p = d.stdout.split('\0').filter(Boolean);
      arquivos = [];
      for (let i = 0; i + 1 < p.length; i += 2) arquivos.push({ path: p[i + 1], status: p[i][0] });
    }
  } catch (e) { return desconhecido('não deu para listar os arquivos da tarefa: ' + e.message); }
  r.arquivos = arquivos.length;
  const rc = await git(top, ['rev-list', '--count', `${baseSha}..${r.ponta}`]);
  r.commits = rc.code === 0 ? Number(rc.stdout.trim()) || 0 : 0;
  if (!arquivos.length) return { ...r, estado: 'sem_mudancas', motivo: 'a tarefa não mudou nenhum arquivo em relação à base' };

  // ---------------------------------------------------------------- 1. histórico (merge / fast-forward)
  const anc = await git(top, ['merge-base', '--is-ancestor', r.ponta, dsha]);
  if (anc.code > 1 || anc.code < 0) return desconhecido('o Git não conseguiu comparar o histórico: ' + (anc.stderr.trim() || `código ${anc.code}`));
  const commitsNoDestino = anc.code === 0 && r.commits > 0;

  // ---------------------------------------------------------------- 2. conteúdo arquivo a arquivo
  const blobTarefa = async (f) => (naWorktree ? W.blobDoArquivo(pasta, f) : W.blobNoCommit(top, r.ponta, f));
  const iguais = [], diferentes = [];
  for (const f of arquivos) {
    const [bt, bd] = [await blobTarefa(f.path), await W.blobNoCommit(top, dsha, f.path)];
    if (typeof bt === 'string' && bt.startsWith('erro:')) return desconhecido(`não deu para ler ${f.path} na worktree`);
    (bt === bd ? iguais : diferentes).push({ path: f.path, blob: bt });
  }
  r.noDestino = iguais.length;
  r.pendentes = diferentes.map(f => f.path);

  if (commitsNoDestino && !r.naoCommitadas) {
    if (diferentes.length) r.avisos.push(`${diferentes.length} arquivo(s) mudaram no destino depois do merge (ou o merge foi revertido): ${resumo(r.pendentes)}`);
    return { ...r, estado: 'mesclada', metodo: 'merge' };
  }
  if (!diferentes.length) return { ...r, estado: 'mesclada', metodo: 'conteudo' };
  if (commitsNoDestino) r.avisos.push(`os commits da tarefa já estão em “${destino}”, mas há ${r.naoCommitadas} alteração(ões) não commitada(s) na worktree que não estão`);

  // ---------------------------------------------------------------- 3. patch equivalente (cherry-pick / squash)
  const mbr = await git(top, ['merge-base', r.ponta, dsha]);
  const mb = mbr.code === 0 ? mbr.stdout.trim() : null;
  if (!r.naoCommitadas && r.commits > 0 && !commitsNoDestino) {
    const ch = await git(top, ['cherry', dsha, r.ponta, baseSha]);
    const linhas = ch.code === 0 ? ch.stdout.split(/\r?\n/).filter(Boolean) : [];
    if (linhas.length && linhas.every(l => l.startsWith('- '))) return { ...r, estado: 'mesclada', metodo: 'cherry_pick' };
  }
  // arquivos novos não rastreados não entram no diff comparado: só vale se todos já estiverem no destino
  const novosFora = arquivos.filter(f => f.status === 'N' && !iguais.some(i => i.path === f.path));
  if (mb && !commitsNoDestino && !novosFora.length) {
    // o diff inteiro da tarefa (com o que não foi commitado, menos arquivos novos não rastreados)
    const dt = naWorktree ? await git(pasta, ['diff', '--no-color', '--no-ext-diff', baseSha]) : await git(top, ['diff', '--no-color', '--no-ext-diff', baseSha, r.ponta]);
    const pidTarefa = dt.code === 0 && dt.stdout.trim() ? await patchIds(git, top, dt.buf) : [];
    if (pidTarefa.length) {
      const lg = await git(top, ['log', '-p', '--no-merges', '--no-color', '--no-ext-diff', '-n', String(MAX_COMMITS_PATCH), `${mb}..${dsha}`], { timeout: 120000 });
      const pidsDestino = lg.code === 0 && lg.stdout.trim() ? await patchIds(git, top, lg.buf) : [];
      if (pidsDestino.includes(pidTarefa[0])) return { ...r, estado: 'mesclada', metodo: 'squash' };
      const n = await git(top, ['rev-list', '--count', '--no-merges', `${mb}..${dsha}`]);
      if (n.code === 0 && Number(n.stdout.trim()) > MAX_COMMITS_PATCH) r.avisos.push(`só os últimos ${MAX_COMMITS_PATCH} commits do destino foram examinados à procura de um squash equivalente`);
    }
  }

  // ---------------------------------------------------------------- 4. não está no destino: mesclar daria conflito?
  if (!mb) return desconhecido(`a tarefa e “${destino}” não têm histórico em comum`);
  if (iguais.length) r.avisos.push(`${iguais.length} de ${arquivos.length} arquivo(s) já estão iguais no destino`);
  for (const f of diferentes) {
    const base = await W.conteudoNoCommit(top, mb, f.path);
    const nosso = await W.conteudoNoCommit(top, dsha, f.path);
    const deles = naWorktree ? W.lerArquivo(pasta, f.path) : await W.conteudoNoCommit(top, r.ponta, f.path);
    const sim = await W.simularArquivo({ cwd: top, base, nosso, deles });
    if (sim === 'conflita') r.conflitantes.push(f.path);
    else if (sim === 'desconhecido') r.incertos.push(f.path);
  }
  if (r.incertos.length && !r.conflitantes.length) r.avisos.push(`não deu para simular a mesclagem de ${resumo(r.incertos)} (binário): pode haver conflito`);

  // integração em andamento no projeto principal (destino aberto lá, ainda sem commit)
  const cur = await git(top, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (cur.code === 0 && cur.stdout.trim() === destino) {
    const mh = await git(top, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
    if (mh.code === 0) r.avisos.push(`há um merge em andamento no projeto principal (em “${destino}”), ainda não commitado`);
    let aplicados = 0;
    for (const f of diferentes) if ((await W.blobDoArquivo(top, f.path)) === f.blob) aplicados++;
    if (aplicados) r.avisos.push(`${aplicados} arquivo(s) pendente(s) já estão iguais na pasta do projeto principal, mas não foram commitados em “${destino}”`);
  }
  return { ...r, estado: r.conflitantes.length ? 'conflito' : 'pendente' };
}

// "git patch-id --stable": a mesma mudança dá o mesmo id, mesmo em outro commit ou linha
async function patchIds(git, cwd, diffBuf) {
  const r = await git(cwd, ['patch-id', '--stable'], { input: diffBuf, timeout: 120000 });
  if (r.code !== 0) return [];
  return r.stdout.split(/\r?\n/).filter(Boolean).map(l => l.split(' ')[0]);
}
const resumo = (lista, n = 4) => lista.slice(0, n).join(', ') + (lista.length > n ? ` e mais ${lista.length - n}` : '');

// muda algo que a interface mostra? (ignora a hora da verificação)
function mesmoResultado(a, b) {
  if (!a || !b) return false;
  const k = (x) => JSON.stringify([x.estado, x.destino, x.destinoSha, x.ponta, x.origem, x.metodo, x.motivo, x.arquivos, x.noDestino,
    x.pendentes, x.conflitantes, x.incertos, x.naoCommitadas, x.commits, x.avisos, x.ultimoConhecido || null]);
  return k(a) === k(b);
}

module.exports = { verificarIntegracao, mesmoResultado, INTEGRACAO, METODO };
