<div align="center">

<img src="renderer/icon.png" width="72" alt="2M Prompt">

# 2M Prompt

**Sua fila de prompts por projeto, com o Claude Code e o Codex rodando do lado.**

Guarde os prompts de cada projeto, marque o que ainda depende de alguma coisa e mande para uma sessão do agente com um clique,
sem sair do app. Terminais integrados, Runserver do Django, Git, acessos de VPS e prompts escritos pela própria IA, tudo num lugar só.

![Electron](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=nodedotjs&logoColor=white)
![xterm.js](https://img.shields.io/badge/xterm.js-6-1f1f1f)
![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-servidor%20próprio-8A63D2)

![Visão geral do 2M Prompt](docs/screenshots/01-visao-geral.png)

</div>

> As telas deste README usam **dados de demonstração** (projetos, prompts, senhas e servidores fictícios).

## Sumário
- [Por que existe](#por-que-existe)
- [Recursos](#recursos)
- [Instalação](#instalação)
- [Como funciona](#como-funciona)
- [Prompts feitos por IA](#prompts-feitos-por-ia)
- [Terminal, Django e Node.js](#terminal-django-e-nodejs)
- [Git (commit e push)](#git-commit-e-push)
- [Acessos (VPS e logins)](#-acessos-vps-e-logins-do-sistema)
- [O próprio 2M Prompt como projeto](#o-próprio-2m-prompt-como-projeto)
- [Reiniciar sem parar as sessões](#-reiniciar-sem-parar-as-sessões)
- [Assistente do computador (voz)](#-assistente-do-computador-voz)
- [Atalhos](#atalhos)
- [Dados e privacidade](#dados-e-privacidade)
- [Arquitetura](#arquitetura)

## Por que existe
Quem trabalha com agentes de código acaba com uma pilha de ideias de prompt espalhadas em bloco de notas, no chat, na cabeça…
e várias delas **ainda não podem ser usadas** ("só depois que o cliente mandar a chave", "depois do merge da branch X").

O 2M Prompt organiza isso **por projeto (pasta de código)**: cada prompt tem um status, uma nota de "quando usar" e um botão
**▶ Usar** que abre (ou reaproveita) uma sessão do Claude Code ou do Codex na pasta certa, já com o texto.

## Recursos
| | |
|---|---|
| 🗂️ **Prompts por projeto** | Status *Pronto · Aguardando · Rascunho · Usado*, notas, busca, arrastar para ordenar |
| ▶️ **Usar com um clique** | Manda para uma sessão aberta, abre uma nova no app (ou no lugar da atual), ou só copia |
| 🖥️ **Terminais integrados** | Claude, Codex, PowerShell e SSH em abas (xterm.js + node-pty) |
| 🔔 **Avisos de “terminou” e “precisa de você”** | Cada projeto mostra *⟳ rodando*, *✓ terminou* ou *● sua vez*; notificação do Windows e ícone piscando na barra de tarefas quando o Claude/Codex conclui ou para pedindo permissão, resposta ou aprovação de plano (não avisa se você já está vendo a sessão) |
| ✨ **Prompts escritos pela IA** | Gerador no app + servidor **MCP** próprio: o agente salva prompts direto na sua fila |
| 🐍 **Django** | Runserver com porta livre automática, `migrate` antes, link clicável e logins de teste |
| 🟩 **Node.js** | Lista os scripts do `package.json` e roda com um clique |
| ⎇ **Git** | Commit, push e pull, com arquivos sensíveis desmarcados e mensagem sugerida pelo Claude |
| 🔑 **Acessos** | VPS (SSH com senha preenchida sozinha) e logins do sistema, criptografados com DPAPI |
| ↻ **Reinício sem perder nada** | Os terminais vivem num processo separado: o app reinicia e as sessões continuam |

## Instalação
Pré-requisitos: **Windows 10/11**, **Node.js 20+** e pelo menos um dos agentes instalados e no `PATH`:
[Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`) e/ou [Codex](https://github.com/openai/codex) (`codex`).
Git, Python e Windows Terminal são opcionais (cada recurso aparece se a ferramenta existir).

```bash
git clone https://github.com/marcoantonio567/2m-prompt.git
cd 2m-prompt
npm install
npm run instalar
```

O `npm run instalar` cria o atalho **2M Prompt** no Menu Iniciar e na Área de Trabalho: daí em diante é só abrir pelo ícone, sem terminal.
O atalho usa esta pasta, então não a apague. Se mudar a pasta de lugar, rode `npm run instalar` de novo.
Para tirar os atalhos: `npm run desinstalar`. Para abrir pelo terminal: `npm start`.

> O `node-pty` usado é o `@lydell/node-pty`, que já vem com binários prontos para Windows: não precisa de Visual Studio / build tools.

Os caminhos do `claude` e do `codex` são detectados sozinhos. Se não estiverem no `PATH`, informe em **⚙ Configurações**.

## Como funciona
- **Projeto** = uma pasta de código. Define o agente padrão (Claude/Codex) e argumentos extras opcionais (ex.: `--model opus`).
- **Prompt** tem um status:
  - **Pronto**: pode usar quando quiser
  - **Aguardando**: antes precisa mudar algo no projeto (a nota aparece em destaque no card e um aviso aparece antes de executar)
  - **Rascunho**: ainda está sendo escrito
  - **Usado**: já executado (fica de histórico, com data e agente)

<table>
<tr>
<td width="50%"><img src="docs/screenshots/02-editor-prompt-ia.png" alt="Editor de prompt"><br><sub><b>Editor</b>: status, nota de "quando usar", agente e inserção de caminhos de arquivo/pasta.</sub></td>
<td width="50%"><img src="docs/screenshots/06-historico-usados.png" alt="Histórico de prompts usados"><br><sub><b>Usados</b>: o histórico guarda quantas vezes, quando e com qual agente.</sub></td>
</tr>
</table>

### ▶ Usar
**▶ Usar** abre um diálogo em que você pode ajustar o texto só para aquela execução e escolher onde rodar:
- enviar para uma sessão **já aberta** (o prompt é colado e enviado na conversa em andamento)
- abrir uma **nova sessão** no terminal integrado, já com o prompt
- abrir uma **nova sessão no lugar de uma aberta** (fecha a sessão antiga e começa uma limpa com o prompt)
- só copiar

**Shift + clique em ▶ Usar** manda direto para a sessão ativa, sem abrir o diálogo.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/03-usar-prompt.png" alt="Diálogo Usar"><br><sub>Escolha onde rodar e ajuste o texto só para esta execução.</sub></td>
<td width="50%"><img src="docs/screenshots/04-prompt-aguardando.png" alt="Aviso de prompt aguardando"><br><sub>Prompt <b>Aguardando</b>: o app lembra do que ele depende antes de executar.</sub></td>
</tr>
</table>

Outros detalhes:
- Arraste os cards para ordenar a fila.
- **📄 Arquivo / 📁 Pasta** (acima do campo do prompt): escolha arquivos ou pastas e o caminho é inserido onde está o cursor.
  Também dá para **arrastar** arquivos e pastas do Explorer para o campo. Dentro do projeto o caminho fica relativo
  (`loja/models.py`); fora dele, completo. Caminhos com espaço vão entre aspas.

## Prompts feitos por IA
Os prompts são separados por **origem**: na linha **Origem** dá para ver Todos · 👤 Meus · ✨ Feitos por IA.
Os prompts de IA têm o selo **✨ IA**. Passe o mouse sobre o selo para ver quem escreveu, quando e o que foi pedido.
Se você editar o texto, o selo vira **✨ IA · editado**.
No editor (ou no menu ⋯ do card) dá para **Marcar como meu**. Também dá para marcar como feito por IA.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/05-feitos-por-ia.png" alt="Filtro feitos por IA"><br><sub>Filtro <b>✨ Feitos por IA</b>, com o selo de quem escreveu.</sub></td>
<td width="50%"><img src="docs/screenshots/10-gerar-com-ia.png" alt="Gerar prompts com IA"><br><sub><b>✨ Gerar com IA</b>: o Claude Code lê o projeto (só leitura) e propõe prompts.</sub></td>
</tr>
</table>

Há três formas de a IA escrever prompts para você:
1. **✨ Gerar com IA** (linha Origem): você descreve o que quer. O Claude Code lê o projeto (só leitura: Read/Glob/Grep) e escreve
   3, 5 ou 8 prompts. Você revisa, edita e escolhe quais salvar.
2. **Dentro de uma sessão aberta pelo app** (＋ Claude / ＋ Codex): é só pedir, por exemplo
   *"sugira 5 prompts para melhorar o cadastro de clientes e salve no 2M Prompt"*. As sessões já vêm conectadas ao app
   e os prompts aparecem na hora, com um aviso.
3. **Em qualquer outra sessão** (terminal, VS Code…): em ⚙ Configurações → Integração com IA → **Conectar**
   (Claude Code e/ou Codex). Isso registra o servidor `2m-prompt` na sua configuração de usuário. **Desconectar** remove.
   No Codex conectado assim, ele pode pedir sua aprovação na primeira vez que usar a ferramenta.

Por padrão, os prompts que chegam pela IA entram como **Rascunho** (a IA pode escolher Pronto/Aguardando quando faz sentido)
e vão para o projeto da pasta em que a sessão está. Se a pasta ainda não for um projeto do app, ele é criado.
O app não precisa estar aberto: os prompts esperam em `%APPDATA%\2M Prompt\inbox` e entram quando você abrir.

O servidor MCP (`mcp-server.js`) expõe três ferramentas:

| Ferramenta | O que faz |
|---|---|
| `listar_projetos` | Lista os projetos cadastrados no app |
| `listar_prompts` | Lista os prompts de um projeto (para a IA não repetir ideias) |
| `adicionar_prompts` | Salva um ou mais prompts, marcados como feitos por IA |

## Terminal, Django e Node.js
- **＋ Nova sessão**: Claude, Codex ou PowerShell na pasta do projeto (o PowerShell já vem com o venv ativado, `venv` ou `.venv`).
  Também dá para continuar a última conversa do Claude ou retomar a última sessão do Codex.
- URLs no terminal são clicáveis. Ctrl+C com seleção copia, Ctrl+V cola.

### Tipo do projeto e fixar no topo
Em ✎ projeto:
- **Tipo**:
  - **Django**: Runserver com migrate.
  - **Node.js**: o botão vira **▶ npm run…** e lista os scripts do `package.json`.
  - **Outro**: sem botão de rodar.

  Projetos novos detectam o tipo sozinhos (`manage.py` → Django, `package.json` → Node.js).
- **📌 Fixar no topo**: o projeto vai para cima da lista, separado dos outros.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/09-editar-projeto.png" alt="Editar projeto"><br><sub>Agente padrão, argumentos extras, tipo e configurações do Django.</sub></td>
<td width="50%"><img src="docs/screenshots/12-projeto-node.png" alt="Projeto Node.js"><br><sub>Projeto <b>Node.js</b>: os scripts do <code>package.json</code> viram um menu.</sub></td>
</tr>
</table>

### ▶ Runserver (Django)
- Já abre com uma **porta livre**. Usa a porta de sempre do projeto se ela estiver livre; senão escolhe a próxima livre,
  pulando as portas em uso (inclusive por outros projetos e servidores só-IPv6 como Vite/Node) e as portas de sempre dos outros projetos.
  Diz quem está ocupando a porta (projeto do app ou processo + PID).
- Roda `python manage.py migrate` e **só se o migrate der certo** roda `runserver host:porta`.
- Quando o servidor sobe, aparece uma **barra com o link** em cima do terminal (🌐 Abrir / ⧉ copiar) e um aviso com o link.
  Com acesso pela rede (0.0.0.0) aparece também o link com o IP do PC, para abrir no celular.
- Opção **abrir no navegador sozinho quando o servidor subir** no diálogo do Runserver.
- A porta na barra lateral também é um link. Em ✎ projeto → Django → **Página do link** dá para o link abrir direto em `/admin/`.
- Na aba do servidor: **↗** abre no navegador, **↻** reinicia (migrate + runserver de novo), **×** para. Ctrl+C também para.
- Um servidor por projeto. Rodar de novo reinicia o atual.
- Se o projeto tiver um layout diferente, ajuste em **✎ projeto → Django** (Python, pasta do manage.py, porta padrão).

## Git (commit e push)
- No cabeçalho do projeto: **⎇ Commit** (com o número de arquivos alterados) e uma linha com branch, ↑ commits para enviar, ↓ commits para puxar.
- O diálogo mostra os arquivos alterados com caixas de seleção. Clique no nome para ver o diff.
  - Coisas que não deveriam ir para o Git (`venv`, `.env`, `db.sqlite3`, `__pycache__`, `node_modules`…) vêm **desmarcadas**,
    e há um atalho **adicionar ao .gitignore**.
- **✨ Sugerir com Claude**: gera a mensagem do commit a partir do diff (Claude Code, modelo Haiku).
- Botões: **Só commit**, **Commit e push** (Ctrl+Enter), **Só push** (commits já feitos), **⭳ Pull**.
- Push recusado porque o remoto tem commits novos: faça ⭳ Pull e depois ⇡ Push (o app avisa).
- Pasta sem Git: botão **git init**. Sem remote: campo para colar a URL do GitHub (vira `origin`).
- No primeiro push de um repositório, o Windows pode abrir o login do GitHub (Git Credential Manager). Depois disso ele lembra.

<p align="center"><img src="docs/screenshots/07-git-commit.png" width="85%" alt="Diálogo de commit"></p>
<p align="center"><sub>O <code>.env</code> veio desmarcado por segurança, com a sugestão de mandar para o <code>.gitignore</code>.</sub></p>

## 🔑 Acessos (VPS e logins do sistema)
Botão **🔑** no cabeçalho do projeto.
- **VPS / servidor**: IP ou domínio, porta SSH, usuário, senha e uma observação.
  - **▶ Conectar via SSH** abre um terminal SSH no app e **preenche a senha sozinho** na primeira vez que o servidor pedir.
    Se errar, você digita. A pergunta de "fingerprint" da primeira conexão continua sendo sua.
  - **⧉ copiar comando ssh**.
- **Logins do sistema**: quantos quiser (Admin, usuário de teste, produção…), com link de entrada, usuário e senha.
  - Com o Runserver rodando, os logins aparecem na barra do link. Clicar no nome abre a página de login **na porta que está rodando**
    (um link `127.0.0.1:8000/admin/` vira `:8001/admin/` se o servidor subiu na 8001). Há botões para copiar **usuário** e **senha**.
- As senhas ficam **criptografadas com a sua conta do Windows** (DPAPI). Não ficam em texto puro no arquivo de dados
  e não vão para a IA. Senha copiada some da área de transferência depois de 45 s.
  Um backup exportado leva as senhas criptografadas: elas só abrem neste computador e com este usuário do Windows.

<p align="center"><img src="docs/screenshots/08-acessos.png" width="85%" alt="Acessos do projeto"></p>

## O próprio 2M Prompt como projeto
O app se cadastra sozinho como projeto **2M Prompt**, fixado no topo com um visual próprio (selo **ESTE APP**).
- É um projeto **Node.js**: em vez do Runserver, o botão vira **↻ Aplicar mudanças**, que reinicia o app sem parar as sessões.
- Para mudar o app: abra um ＋ Claude nele, peça a mudança e, quando terminar, clique em ↻ Aplicar mudanças.
  Quando o código muda, o projeto mostra **⟳ atualizado** e o botão fica destacado.
- Excluir esse projeto da lista é permanente (ele não volta sozinho).

<p align="center"><img src="docs/screenshots/11-este-app.png" width="85%" alt="O próprio app como projeto"></p>

## ↻ Reiniciar sem parar as sessões
Os terminais (Claude, Codex, runserver, SSH, PowerShell) rodam num processo separado, o `pty-host.js`.
Por isso dá para reiniciar o app, por exemplo depois de atualizar o código do 2M Prompt, sem derrubar nada.
- Botão **↻** ao lado de ⚙ Configurações, ou **Ctrl+Shift+R**: o app fecha e abre de novo.
  As abas voltam com o histórico, os servidores continuam no ar e o Claude continua de onde estava.
- Quando o código do app muda (`main.js`, `preload.js`, `renderer/…`), aparece o aviso **"O 2M Prompt foi atualizado"**
  com o botão **Reiniciar agora**.
- Ao fechar pelo X com sessões rodando, você escolhe:
  - **Deixar rodando em segundo plano**: elas voltam quando você abrir o app de novo.
  - **Encerrar as sessões**.
- A única parte que não troca com o app aberto é o próprio `pty-host.js`. Ele é atualizado na próxima vez que não houver nenhuma sessão aberta.
  O `mcp-server.js` já vale na próxima sessão do Claude/Codex, sem reiniciar.

## 🎙 Assistente do computador (voz)
Um **botão flutuante** fica por cima de qualquer programa. Clique nele, depois em **Iniciar sessão**, e fale o que quer fazer no computador.
O assistente (Claude Code) vê a tela, usa mouse e teclado e também os conectores da sua conta do Claude (Gmail, Drive etc.).
- **Só funciona em sessão**: antes de iniciar, nada ouve nem captura. A borda do botão indica o estado (verde = ativa, amarela = controlando) e o **✕** encerra.
  A sessão também acaba depois de 10 minutos sem uso.
- **Mensagens na tela**: com o painel recolhido, o que o assistente tem a dizer aparece ao lado do botão, por cima dos programas e sem tirar o foco deles.
  A mensagem some sozinha depois do tempo de leitura (com o mouse em cima, espera) ou no **×**. Perguntas ficam até você responder ou dispensar. A conversa completa continua no painel.
- **Cursor do assistente**: uma seta laranja, por cima dos programas, vai até cada ponto onde ele vai clicar, arrastar ou rolar e destaca o clique com um anel. É só um desenho: não recebe cliques e não aparece nas capturas.
- **Parar**: diga “pare” ou clique em **■ Interromper**, que aparece ao lado do botão flutuante (e no painel) enquanto ele trabalha; a sessão continua. **Ctrl+Alt+P** encerra tudo.
  Mexer no mouse não para a tarefa. Se você estiver usando o mouse, ele volta para onde estava depois de cada clique do assistente; se estiver indo até o botão, o assistente espera você clicar.
- **Confirmação**: enviar, comprar, excluir, instalar, rodar comandos, alterar arquivos e afins esperam o seu clique em **Permitir uma vez**. Por voz só dá para recusar.
- **Voz**: a fala vira texto no próprio computador, sem internet e sem depender do ditado do Windows. No primeiro uso o app baixa o modelo (cerca de 670 MB, em `%APPDATA%\2M Prompt\assistente-voz`).
  Com o microfone ligado, ele usa por volta de 1 GB de memória. O texto sai 1 a 3 segundos depois que você para de falar; para interromper, “pare agora” é mais certeiro que só “pare”.
  Se o reconhecimento local não abrir, o app avisa e usa o do Windows (*Privacidade → Fala → Reconhecimento de fala online*), que envia o áudio à Microsoft.
- **Voz das respostas**: voz neural em português do Brasil, gerada no próprio computador: grátis, sem conta e sem enviar o texto. No primeiro uso o app baixa o modelo (145 MB, em `%APPDATA%\2M Prompt\assistente-fala`); durante a sessão ela usa perto de 400 MB de memória.
  Enquanto baixa, ou se ela falhar ou demorar demais, quem fala é a voz instalada no Windows. O botão **🔊** do painel desliga a fala. Para trocar de voz, mude `SPEAKER` em `assistant/voice-local.js`.
- **Privacidade**: durante a sessão, capturas da tela vão para o Claude e o áudio do microfone fica no computador (salvo na reserva do Windows, acima). O painel e as mensagens não aparecem nas capturas.
- **Limites**: janelas abertas como administrador e a tela do UAC não podem ser controladas. A confirmação se baseia no nome do botão e no aviso da própria IA: acompanhe tarefas delicadas.
- Botão direito no botão: abrir o 2M Prompt, ocultar ou sair. O modelo e a exibição ficam em ⚙ Configurações.

## Atalhos
| Tecla | Ação |
|---|---|
| Ctrl+N | novo prompt |
| Ctrl+F | buscar |
| Ctrl+S / Ctrl+Enter | salvar / executar no diálogo |
| Ctrl+C (com seleção) / Ctrl+V | copiar / colar no terminal |
| Ctrl+V com um print copiado | no prompt ou no terminal: salva a imagem em `%APPDATA%\2M Prompt\imagens` e cola o caminho, que o Claude/Codex anexam |
| Ctrl+Shift+R | reiniciar o app (as sessões continuam) |
| Shift+Enter (Claude) | nova linha |
| Ctrl+Alt+P | encerrar a sessão do assistente (funciona em qualquer programa) |
| F12 | DevTools |

## Dados e privacidade
- Tudo fica **local**, em `%APPDATA%\2M Prompt\2m-prompt-data.json` (com `.bak` da versão anterior). Não há servidor nem conta.
  A exceção é o [assistente](#-assistente-do-computador-voz), que envia capturas da tela e os seus pedidos ao Claude enquanto a sessão está ativa.
- Em ⚙ Configurações dá para exportar/importar um backup.
- Senhas: criptografadas com DPAPI (veja [Acessos](#-acessos-vps-e-logins-do-sistema)).
- Para testar com outra pasta de dados (por exemplo, dados de demonstração), defina `PD_DATA_DIR` antes de abrir:
  ```powershell
  $env:PD_DATA_DIR = "C:\temp\2m-demo"; npm start
  ```

<p align="center"><img src="docs/screenshots/13-configuracoes.png" width="70%" alt="Configurações"></p>

## Arquitetura
```
┌──────────────────────────── Electron ─────────────────────────────┐
│  renderer/ (HTML + CSS + JS, xterm.js)                            │
│        │  contextBridge (preload.js)                              │
│        ▼                                                          │
│  main.js ── dados (JSON), Git, Django, DPAPI, Windows Terminal    │
│        │  named pipe                                              │
│        ▼                                                          │
│  pty-host.js ── node-pty: Claude · Codex · PowerShell · SSH       │
│                 (processo separado: sobrevive ao reinício)        │
└───────────────────────────────────────────────────────────────────┘
  mcp-server.js ◄── stdio ── Claude Code / Codex
        └── grava em %APPDATA%\2M Prompt\inbox ──► o app importa
```

| Arquivo | Papel |
|---|---|
| `main.js` | Processo principal: dados, Git, Django, portas, criptografia, Windows Terminal |
| `preload.js` | Ponte segura (`contextIsolation` + `sandbox`) entre a interface e o processo principal |
| `pty-host.js` | Segura os terminais num processo separado (sobrevive ao reiniciar o app) |
| `mcp-server.js` | Servidor MCP (`listar_projetos`, `listar_prompts`, `adicionar_prompts`) usado pelo Claude Code / Codex |
| `assistant/` | Assistente do computador: janela flutuante, mensagens na tela (`messages.js`), reconhecimento de voz local (`speech-local.js`, com [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) e o modelo [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) da NVIDIA, CC BY 4.0), voz das respostas (`voice.js`, `voice-local.js` e `voice-text.js`, com o modelo [Supertonic 3](https://huggingface.co/Supertone/supertonic-3) da Supertone, licença OpenRAIL-M), sessão do Claude, regras de confirmação (`gate.js`) e auxiliar do Windows (`helper.cs`, compilado no primeiro uso com o `csc.exe` do Windows) |
| `test/` | Testes do assistente e dos avisos das sessões (`npm test`) |
| `launcher.js` | Repassa o prompt intacto quando abre no Windows Terminal |
| `renderer/` | Interface (HTML/CSS/JS + xterm.js) |
