// Liga e desliga o processo da voz natural (voice-local.js) e pede o som de cada frase.
// say() devolve null sempre que ela não puder falar: aí a janela usa a voz do Windows.
class Voice {
  // open(handlers) -> { call, kill };  note(texto) mostra um aviso
  constructor({ open, note, limitMs = (text) => 8000 + text.length * 120 }) {
    Object.assign(this, { open, note, limitMs });
    this.proc = null; this.ready = false; this.late = false; this.round = 0; this.tail = Promise.resolve();
  }
  start() {
    if (this.proc) return;
    let told = false;
    const fail = (why) => { if (!told) { told = true; this.note(`A voz natural não está disponível (${why}). Usando a voz do Windows nesta sessão.`); } };
    const proc = this.proc = this.open({
      onEvent: (e) => {
        if (this.proc !== proc) return;
        if (e.ev === 'ready') this.ready = true;
        else if (e.ev === 'downloading') this.note('Baixando a voz natural (145 MB, só desta vez). Até ficar pronta, uso a voz do Windows.');
        else if (e.ev === 'error') fail(e.message);
      },
      onExit: () => { if (this.proc === proc) { this.ready = false; fail('ela parou sem aviso'); } }, // proc fica: só tenta de novo na próxima sessão
    });
    this.late = false;
  }
  stop() { const p = this.proc; this.proc = null; this.ready = false; this.hush(); if (p) p.kill(); }
  hush() { this.round++; } // o que estava na fila não é mais gerado
  say(text) {
    const round = this.round;
    const r = this.tail.then(() => (round === this.round ? this.one(text) : null));
    this.tail = r;
    return r;
  }
  one(text) {
    // travou ou está lenta demais: nem espera, até ela responder o pedido atrasado
    if (!this.ready || this.late) return null;
    const proc = this.proc;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.late = true; resolve(null); }, this.limitMs(text));
      const done = (v) => { clearTimeout(t); if (this.proc === proc) this.late = false; resolve(v); };
      proc.call('say', { text }).then(m => done({ rate: m.rate, pcm: Buffer.from(m.pcm, 'base64') }), () => done(null));
    });
  }
}

module.exports = { Voice };
