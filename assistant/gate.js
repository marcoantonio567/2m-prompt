// Decide o que precisa de confirmação do usuário. Funções puras (testadas em test/gate.test.js).
// Cada função devolve null (pode seguir) ou o motivo da confirmação.
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const RISKY = new RegExp('\\b(' + [
  'enviar', 'envie', 'send', 'responder', 'reply', 'encaminhar', 'forward', 'publicar', 'publish', 'postar', 'post', 'tweet', 'tweetar',
  'compartilhar', 'share', 'convidar', 'invite', 'comentar', 'comprar', 'compre', 'buy', 'purchase', 'checkout', 'finalizar', 'fechar pedido', 'place order',
  'pagar', 'pay', 'pagamento', 'transferir', 'transfer', 'pix', 'doar', 'donate', 'assinar', 'subscribe', 'inscrever-se', 'unsubscribe',
  'excluir', 'exclua', 'apagar', 'deletar', 'delete', 'remover', 'remove', 'descartar', 'discard', 'esvaziar', 'empty', 'formatar', 'format',
  'confirmar', 'confirm', 'aceitar', 'aceito', 'accept', 'concordo', 'agree', 'autorizar', 'authorize', 'permitir', 'allow', 'aprovar', 'approve',
  'instalar', 'install', 'desinstalar', 'uninstall', 'commit', 'push', 'merge', 'deploy', 'implantar', 'submeter', 'submit', 'protocolar',
  'cadastrar', 'agendar', 'schedule', 'desligar', 'shut down', 'reiniciar', 'restart', 'ligar', 'call', 'upload',
].join('|') + ')\\b');
const CLICKABLE = new Set(['Button', 'Hyperlink', 'MenuItem', 'SplitButton', 'ListItem', 'TabItem', 'CheckBox', 'Text', 'Image', 'Group', 'Custom', '']);
const TERMINAL = /^(windowsterminal|powershell|powershell_ise|pwsh|cmd|conhost|openconsole|mintty|putty|wezterm-gui|alacritty)$/;
const MESSENGER = /^(whatsapp.*|telegram|slack|teams|ms-teams|discord|signal|outlook|olk|hxoutlook|thunderbird)$/;
const MESSAGE_BOX = /mensagem|message|comentario|comment|chat|responder|reply|resposta|prompt|digite aqui|escreva|write/;

const where = (el) => `${el.title || el.process || 'janela sem título'}`;

function forClick(el = {}) {
  // nome comprido é conteúdo (título de notícia, e-mail da lista), não rótulo de botão
  const label = el.name && el.name.length <= 60 ? el.name : '';
  if (CLICKABLE.has(el.type || '') && RISKY.test(plain(label))) return `Clicar em “${label}” em ${where(el)}`;
  return null;
}

// combo normalizado: minúsculas, sem espaços
const normKeys = (k) => plain(k).replace(/\s+/g, '').replace(/control/g, 'ctrl').replace(/return/g, 'enter').replace(/escape/g, 'esc')
  .replace(/windows|super|meta/g, 'win').replace(/\bdel\b/g, 'delete').replace(/espaco/g, 'space');

function forEnter(el = {}) {
  const proc = plain(el.process);
  if (TERMINAL.test(proc)) return `Executar o comando digitado em ${where(el)}`;
  if (proc === 'explorer' && /^(executar|run)$/.test(plain(el.title))) return 'Executar o comando na janela Executar do Windows';
  if (MESSENGER.test(proc)) return `Apertar Enter em ${where(el)} (pode enviar uma mensagem)`;
  if (MESSAGE_BOX.test(plain(`${el.name} ${el.help}`))) return `Apertar Enter em “${el.name || 'campo de mensagem'}” em ${where(el)} (pode enviar)`;
  return forClick(el); // foco num botão: Enter equivale a clicar
}

function forKeys(keys, el = {}) {
  const k = normKeys(keys);
  const parts = k.split('+');
  const key = parts[parts.length - 1];
  if (key === 'enter') return parts.includes('ctrl') || parts.includes('alt') ? `Apertar ${keys} em ${where(el)} (costuma enviar)` : forEnter(el);
  if (key === 'space' && parts.length === 1) return forClick(el);
  if (key === 'delete' && el.type !== 'Edit' && el.type !== 'Document') return `Apertar ${keys} em ${where(el)} (pode excluir itens)`;
  if (k === 'ctrl+d' && plain(el.process) === 'explorer') return 'Excluir os itens selecionados no Explorador';
  return null;
}

const forText = (text, el = {}) => (/[\r\n]/.test(text) ? forEnter(el) : null);

const SAFE_DOC = /\.(txt|md|pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|webp|bmp|mp3|wav|mp4|mkv|kml|kmz|json|log)$/i;
const forOpenFile = (file) => (SAFE_DOC.test(file) ? null : `Abrir o arquivo ${file} (pode executar um programa)`);

// ---- ferramentas do Claude que não são as do desktop (arquivos, PowerShell e conectores)
const SENSITIVE = /[\\/]\.(ssh|aws|gnupg|azure|kube|claude|codex)([\\/]|$)|[\\/]\.env(\.|$)|\.(pem|key|pfx|p12|kdbx|ppk)$|id_(rsa|ed25519|ecdsa)|credential|senha|password|login data|cookies|2m-prompt-data/i;
const READ_VERB = /^(get|list|search|read|find|buscar|listar|detalhes|consultar|ver|resumo|agenda|pendencias|quadros|tarefas|minhas|historico|banco)(_|$)/;

function forTool(name, input = {}) {
  if (name === 'WebSearch' || name === 'ToolSearch') return null;
  if (['Read', 'Glob', 'Grep'].includes(name)) {
    const target = [input.file_path, input.path, input.pattern, input.glob].filter(Boolean).join(' ');
    return SENSITIVE.test(target) ? `Ler um arquivo que pode ter senhas ou chaves: ${target}` : null;
  }
  if (name === 'PowerShell') return 'Executar um comando no PowerShell';
  if (name === 'Write' || name === 'Edit') return `Alterar o arquivo ${input.file_path || ''}`;
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  if (m) return READ_VERB.test(plain(m[2])) ? null : `Usar “${m[2]}” em ${m[1].replace(/^claude_ai_/, '').replace(/_/g, ' ')}`;
  return `Usar a ferramenta ${name}`;
}

// ---- comandos de voz tratados pelo próprio app, sem passar pela IA
// “Pare” dito sozinho soa como “pári”, e o reconhecimento local às vezes escreve em outro idioma.
// Só vale quando é a fala inteira: parar à toa não faz mal, deixar de parar faz.
const STOP_SOUND = /^(par|pari|parii|pary|party|parti|padre|padi|body|paras|parash|parai|no|non|nam)$/;
const latin = (s) => s.replace(/[а-я]/g, c => ({ а: 'a', е: 'e', и: 'i', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', ш: 'sh' }[c] || c));
function voiceCommand(text) {
  const t = latin(plain(text)).replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
  if (/^(encerrar|encerre|terminar|finalizar|fechar) (a )?(sessao|secao)$/.test(t)) return 'encerrar';
  if (/^(pare|para|parar|cancela|cancelar|cancele|stop|nao|espera)( (tudo|agora|ai|isso|por favor|pare|para))*$/.test(t)) return 'parar';
  if (STOP_SOUND.test(t)) return 'parar';
  return null;
}

module.exports = { forClick, forKeys, forText, forOpenFile, forTool, voiceCommand, normKeys };
