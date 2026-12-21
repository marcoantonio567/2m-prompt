const fx = document.getElementById('fx'), body = document.body;
function put(cls, ms) {
  const el = document.createElement('div');
  el.className = cls;
  fx.append(el);
  if (ms) setTimeout(() => el.remove(), ms);
  return el;
}
function click(button, left) {
  put('ring ' + button, 500);
  body.classList.add('down');
  setTimeout(() => body.classList.remove('down'), 130);
  if (left > 1) setTimeout(() => click(button, left - 1), 170);
}
window.assistant.onEvent((ev) => {
  if (ev.type === 'show') { fx.replaceChildren(); body.classList.remove('down'); body.classList.add('on'); }
  else if (ev.type === 'hide') body.classList.remove('on');
  else if (ev.kind === 'click') click(ev.button, ev.count);
  else if (ev.kind === 'press') { put('hold'); body.classList.add('down'); }
  else if (ev.kind === 'release') { fx.replaceChildren(); body.classList.remove('down'); put('ring', 500); }
  else if (ev.kind === 'scroll') put('wheel ' + ev.to, 750).append(document.createElement('i'), document.createElement('i'));
});
