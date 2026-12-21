// Reconhece, pelo que está na tela do terminal, se o Claude/Codex parou esperando uma ação do usuário
// (permissão, pergunta, plano, confiar na pasta). Testado em test/asking.test.js.
// Não dá para usar o silêncio do terminal: o Claude continua redesenhando a tela enquanto espera a permissão.
(function (root) {
  // rodapé das telas de escolha; o de quem está trabalhando é "esc to interrupt"
  const FOOTER = /\b(esc|enter|return)\b\s+(to\s+)?(cancel|confirm|select|submit|continue|exit|reject|decline)\b/i;
  const CURSOR = /^[\s│┃|]*[❯›>]\s+\S/; // a opção marcada

  // null = não está pedindo nada; senão { question } (question pode ser '')
  function askingOnScreen(text) {
    const lines = String(text || '').split('\n').filter(l => l.trim());
    // só vale no fim da tela: o mesmo texto no meio da conversa é histórico
    if (!FOOTER.test(lines.slice(-3).join(' '))) return null;
    const tail = lines.slice(-30);
    let at = tail.length - 1;
    while (at >= 0 && !CURSOR.test(tail[at])) at--;
    if (at < 0) return null;
    for (let i = at - 1; i >= 0; i--) {
      const q = tail[i].replace(/^[\s│┃|]+|[\s│┃|]+$/g, '').replace(/^Reason:\s*/, '');
      if (/\?$/.test(q)) return { question: q.length > 140 ? q.slice(0, 139) + '…' : q };
    }
    return { question: '' };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { askingOnScreen };
  else root.askingOnScreen = askingOnScreen;
})(this);
