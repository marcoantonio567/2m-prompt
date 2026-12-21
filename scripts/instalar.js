// Instala (ou remove) os atalhos do 2M Prompt no Menu Iniciar e na Área de Trabalho.
//   npm run instalar      npm run desinstalar
// Os atalhos abrem o app direto desta pasta, sem terminal. Assim o "↻ Aplicar mudanças"
// continua funcionando: não existe uma segunda cópia do código para manter atualizada.
const { app, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const APP_ID = 'br.local.2mprompt'; // o mesmo do main.js: junta a janela ao atalho na barra de tarefas
const links = [
  path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', '2M Prompt.lnk'),
  path.join(app.getPath('desktop'), '2M Prompt.lnk'),
];

let failed = false;
for (const link of links) {
  try {
    if (process.argv.includes('--remover')) {
      fs.rmSync(link, { force: true });
      console.log('Removido: ' + link);
      continue;
    }
    const ok = shell.writeShortcutLink(link, 'create', {
      target: process.execPath,
      args: `"${ROOT}"`,
      cwd: ROOT,
      icon: path.join(ROOT, 'icon.ico'),
      iconIndex: 0,
      appUserModelId: APP_ID,
      description: 'Biblioteca de prompts por projeto para Claude Code e Codex',
    });
    if (!ok) throw new Error('o Windows recusou a criação do atalho');
    console.log('Criado: ' + link);
  } catch (e) {
    failed = true;
    console.error(`Erro em ${link}: ${e.message}`);
  }
}
app.exit(failed ? 1 : 0);
