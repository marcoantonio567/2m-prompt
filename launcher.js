// Executado dentro da janela do Windows Terminal (via Electron em modo Node).
// Lê o job e chama o CLI repassando os argumentos sem passar por shell.
const fs = require('fs');
const { spawnSync } = require('child_process');

const jobFile = process.argv[2];
const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
try { fs.unlinkSync(jobFile); } catch {}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const r = spawnSync(job.file, job.args, { cwd: job.cwd, stdio: 'inherit', env });
if (r.error) {
  console.error('\nErro ao iniciar: ' + r.error.message);
  spawnSync('cmd.exe', ['/c', 'pause'], { stdio: 'inherit' });
}
process.exit(r.status ?? 0);
