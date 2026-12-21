// Mensagens do assistente na tela, ao lado do botão flutuante, quando o painel está recolhido.
// Aqui ficam só as regras (testadas em test/messages.test.js); a janela é criada em index.js.
const MAX = 3;          // mais que isso vira parede de texto; o resto fica no painel
const GAP = 8, INSET = 6; // INSET: a folga do botão dentro da própria janela (ui.css)

// o que, do que acontece na sessão, é o assistente falando com o usuário
function fromEvent(ev) {
  if (ev.type === 'reply') return { kind: 'resposta', text: ev.text, ms: /\?\s*$/.test(ev.text) ? 0 : readMs(ev.text) }; // pergunta espera a resposta
  if (ev.type === 'log' && (ev.kind === 'aviso' || ev.kind === 'erro')) return { kind: ev.kind, text: ev.text, ms: readMs(ev.text) };
  if (ev.type === 'micError') return { kind: 'erro', text: ev.text, ms: 0, more: true }; // o botão que resolve está no painel
  return null;
}
const readMs = (text) => Math.min(45000, 5000 + text.length * 70);

class Messages {
  constructor(onChange) { this.items = []; this.rid = 0; this.onChange = onChange; }
  add(m) {
    this.items = [...this.items, { ...m, id: ++this.rid, left: m.ms || Infinity }].slice(-MAX);
    this.onChange();
  }
  keep(fn) {
    const left = this.items.filter(fn);
    if (left.length === this.items.length) return;
    this.items = left;
    this.onChange();
  }
  dismiss(id) { this.keep(m => m.id !== id); }
  dropOldest() { this.keep(m => m !== this.items[0]); }
  clear() { this.keep(() => false); }
  tick(ms) { for (const m of this.items) m.left -= ms; this.keep(m => m.left > 0); }
}

// acima do botão se ele está na metade de baixo da tela, abaixo se está na de cima: nunca em cima dele
function place(btn, size, area) {
  const below = btn.y + btn.height / 2 < area.y + area.height / 2;
  const left = btn.x + btn.width / 2 < area.x + area.width / 2;
  const maxH = below ? area.y + area.height - (btn.y + btn.height + GAP) : btn.y - GAP - area.y;
  const x = left ? btn.x + INSET : btn.x + btn.width - INSET - size.width;
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - size.width))),
    y: Math.round(below ? btn.y + btn.height + GAP : btn.y - GAP - Math.min(size.height, maxH)),
    width: size.width, height: Math.min(size.height, maxH), maxH,
  };
}

module.exports = { Messages, fromEvent, place };
