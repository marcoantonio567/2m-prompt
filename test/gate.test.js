const test = require('node:test');
const assert = require('node:assert');
const g = require('../assistant/gate');
const yes = (v) => assert.ok(v), no = (v) => assert.strictEqual(v, null);

test('cliques em botões consequentes pedem confirmação', () => {
  for (const name of ['Enviar', 'Send', 'Excluir conversa', 'Finalizar compra', 'Publicar', 'Aceito os termos', 'Transferir', 'Não permitir']) yes(g.forClick({ type: 'Button', name }));
  for (const name of ['Pesquisar', 'Voltar', 'Próxima página', 'Início', 'Posts']) no(g.forClick({ type: 'Button', name }));
  no(g.forClick({ type: 'Hyperlink', name: 'Como enviar um e-mail com anexos grandes sem estourar o limite do provedor' }));
  no(g.forClick({ type: 'Edit', name: 'Enviar para' }));
});
test('Enter pede confirmação em mensagens, terminais e botões', () => {
  yes(g.forKeys('enter', { process: 'WhatsApp.Root', type: 'Edit' }));
  yes(g.forKeys('Return', { process: 'WindowsTerminal' }));
  yes(g.forKeys('enter', { process: 'explorer', title: 'Executar' }));
  yes(g.forKeys('enter', { process: 'msedge', type: 'Edit', name: 'Digite uma mensagem' }));
  yes(g.forKeys('space', { process: 'msedge', type: 'Button', name: 'Comprar' }));
  yes(g.forKeys('Ctrl + Enter', { process: 'msedge' }));
  no(g.forKeys('enter', { process: 'msedge', type: 'Edit', name: 'Barra de endereços e de pesquisa' }));
});
test('Delete só passa direto dentro de um campo de texto', () => {
  yes(g.forKeys('shift+del', { process: 'explorer', type: 'List' }));
  no(g.forKeys('delete', { process: 'notepad', type: 'Edit' }));
});
test('quebra de linha digitada vale como Enter', () => {
  yes(g.forText('dir\n', { process: 'cmd' }));
  no(g.forText('dir', { process: 'cmd' }));
  no(g.forText('a\nb', { process: 'notepad', type: 'Edit' }));
});
test('ferramentas do Claude: leitura passa, o resto confirma', () => {
  no(g.forTool('Read', { file_path: 'C:\\x\\notas.txt' }));
  yes(g.forTool('Read', { file_path: 'C:\\Users\\a\\.ssh\\id_ed25519' }));
  yes(g.forTool('Grep', { path: 'C:\\proj', glob: '.env' }) || g.forTool('Read', { file_path: 'C:\\proj\\.env' }));
  yes(g.forTool('PowerShell', { command: 'dir' }));
  yes(g.forTool('Write', { file_path: 'a' }));
  no(g.forTool('mcp__claude_ai_Gmail__search_threads'));
  no(g.forTool('mcp__claude_ai_sistema_agropassos__buscar_clientes'));
  for (const t of ['mcp__claude_ai_Gmail__send_message', 'mcp__claude_ai_Gmail__reply', 'mcp__claude_ai_sistema_agropassos__criar_demanda', 'mcp__x__getaway', 'Nova']) yes(g.forTool(t));
});
test('abrir arquivos: documentos passam, programas confirmam', () => {
  no(g.forOpenFile('C:\\a.pdf'));
  for (const f of ['C:\\a.exe', 'C:\\a.bat', 'C:\\a.pdf.lnk', 'C:\\a.html', 'C:\\a.ps1']) yes(g.forOpenFile(f));
});
test('comandos de voz', () => {
  for (const t of ['Pare.', 'para', 'Não!', 'Pare agora', 'cancelar']) assert.strictEqual(g.voiceCommand(t), 'parar');
  assert.strictEqual(g.voiceCommand('Encerrar sessão.'), 'encerrar');
  for (const t of ['para o João escreva um e-mail', 'não gostei, volte', 'abra o navegador']) no(g.voiceCommand(t));
});
