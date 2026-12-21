const list = document.getElementById('list');
const act = (name, ...args) => window.assistant.do(name, ...args);
let at = null; // última posição do mouse nesta aparição

function card(m) {
  const el = document.createElement('div'), text = document.createElement('div');
  const close = document.createElement('button'), more = document.createElement('button');
  el.className = 'msg ' + m.kind; el.dataset.id = m.id;
  text.className = 'text'; text.textContent = m.text;
  close.className = 'close'; close.textContent = '×'; close.title = 'Dispensar'; close.setAttribute('aria-label', 'Dispensar mensagem');
  close.onclick = () => act('dismiss', m.id);
  more.className = 'more'; more.textContent = 'Abrir a conversa';
  more.onclick = () => act('open');
  el.append(text, close, more);
  list.append(el);
  more.hidden = !m.more && text.scrollHeight <= text.clientHeight; // só quando o texto foi cortado
}

window.assistant.onEvent(({ items }) => {
  if (!list.children.length) at = null;
  for (const el of [...list.children]) if (!items.some(m => String(m.id) === el.dataset.id)) el.remove();
  for (const m of items) if (!list.querySelector(`[data-id="${m.id}"]`)) card(m);
  const r = list.getBoundingClientRect();
  act('size', Math.ceil(r.width), Math.ceil(r.height));
});
// com o mouse em cima, a mensagem não some; mouse parado que já estava ali não conta
document.addEventListener('mousemove', (e) => {
  const p = `${e.screenX},${e.screenY}`;
  if (at && at !== p) act('hover');
  at = p;
});
act('ready');
