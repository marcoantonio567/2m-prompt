// Telas copiadas do Claude Code 2.1.354 e do Codex 0.166.0
const test = require('node:test');
const assert = require('node:assert');
const { askingOnScreen: ask } = require('../renderer/asking');

const CASES = {
  'permissão do Claude': ['Do you want to proceed?', ` Bash command
 mkdir um
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to
      C:\\projeto from this project
   4. No
 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`],
  'confiar na pasta': ['Trust this folder?', ` Trust this folder?
 C:\\projeto
 ❯ No, exit
   Yes, I trust this folder
 enter to confirm · esc to cancel`],
  'pergunta do Claude': ['Do you prefer tea or coffee?', `  Ask · Drink
  Do you prefer tea or coffee?
  ❯ 1. Tea
    2. Coffee
  ↑/↓ to navigate · enter to select · esc to cancel`],
  'plano do Claude': ['Would you like to proceed?', `   Ready to code?
   Would you like to proceed?
   ❯ 1. Yes, and use auto mode
     3. Tell Claude what to change
        shift+tab to approve with this feedback
   ctrl+g to edit in Notepad · plano.md · esc to cancel`],
  'aprovação do Codex': ['Allow creating the um directory?', `  Would you like to run the following command?
  Reason: Allow creating the um directory?
  $ mkdir um
› 1. Yes, proceed (y)
  3. No, and tell Codex what to do differently (esc)
  Press enter to confirm or esc to cancel`],
};
for (const [name, [question, screen]] of Object.entries(CASES)) test(name, () => assert.deepStrictEqual(ask(screen + '\n\n\n'), { question }));

test('trabalhando, parado ou terminado não é pedido', () => {
  for (const s of ['', `• Working (4s • esc to interrupt)
› Ask Codex to do anything
  ? for shortcuts`, `● OK
✻ Cogitated for 9s · done 20:10
❯ delete the um and dois folders
  ⏸ manual mode on · ? for shortcuts`]) assert.strictEqual(ask(s), null);
});
test('pedido antigo no meio da conversa não conta', () => {
  assert.strictEqual(ask(CASES['permissão do Claude'][1] + `
● Pronto, criei a pasta.
✻ Worked for 5s
────────
❯
  ? for shortcuts`), null);
});
