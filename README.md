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
- [Quadro de agentes e fila de tarefas paralelas](#-quadro-de-agentes-e-fila-de-tarefas-paralelas)
- [Reiniciar sem parar as sessões](#-reiniciar-sem-parar-as-sessões)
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
| 🎚️ **Modelo e esforço por prompt** | Cada prompt pode ter o seu agente, modelo e esforço; sem escolher, vale o padrão do Claude |
| 🖥️ **Terminais integrados** | Claude, Codex, PowerShell e SSH em abas (xterm.js + node-pty) |
| 🔔 **Avisos de “terminou” e “precisa de você”** | Cada projeto mostra *⟳ rodando*, *✓ terminou* ou *● sua vez*; notificação do Windows e ícone piscando na barra de tarefas quando o Claude/Codex conclui ou para pedindo permissão, resposta ou aprovação de plano (não avisa se você já está vendo a sessão) |
| ✨ **Prompts escritos pela IA** | Gerador no app + servidor **MCP** próprio: o agente salva prompts direto na sua fila |
| 🐍 **Django** | Runserver com porta livre automática, `migrate` antes, link clicável e logins de teste |
| 🟩 **Node.js** | Lista os scripts do `package.json` e roda com um clique |
| ⎇ **Git** | Commit, push e pull, com arquivos sensíveis desmarcados e mensagem sugerida pelo Claude |
| 🔑 **Acessos** | VPS (SSH com senha preenchida sozinha) e logins do sistema, criptografados com DPAPI |
| ⇶ **Fila de tarefas paralelas** | Cada tarefa numa worktree Git própria, com dependências, testes (de interface um por vez), revisão e conflitos; sem commit, merge ou push automáticos |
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

**Shift + clique em ▶ Usar** manda direto, sem abrir o diálogo: usa a sessão aberta que estiver no modelo e esforço do prompt
(a ativa primeiro) ou abre uma nova.

### Modelo e esforço
No editor do prompt e no diálogo **▶ Usar** há três campos: **Rodar com**, **Modelo** e **Esforço**.
- **Padrão**: não manda nada, e vale o que está nos argumentos extras do projeto ou no próprio Claude/Codex.
- **Claude**: Fable, Opus, Sonnet e Haiku (sempre a versão mais nova) e esforço de *low* a *max*.
- **Codex**: os modelos e esforços da lista que o próprio Codex mantém em `~/.codex/models_cache.json`.
- **Outro modelo…**: digite o nome completo, por exemplo `claude-opus-5-5`.
- A escolha do prompt substitui a dos argumentos extras do projeto. No **▶ Usar** ela vale só para aquela execução,
  a não ser que você marque *Salvar essas alterações no prompt guardado*.
- Ela vale para **sessão nova**. Uma sessão aberta continua no modelo dela: trocar no meio da conversa (`/model`, `/effort`)
  mudaria também o seu padrão no Claude Code. Por isso, se nenhuma sessão aberta serve, o app já deixa marcada a opção de abrir uma nova.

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

## ⇶ Quadro de agentes e fila de tarefas paralelas
Botão **⇶ Quadro** no cabeçalho do projeto (ou ⋯ → **Mandar para o quadro de agentes** num prompt). Serve para pôr vários agentes
trabalhando ao mesmo tempo sem um mexer no que o outro está fazendo.

### ✨ Modelo pré-definido (primeira vez que o quadro abre)
Na **primeira vez** em que você abre o quadro de um projeto que **ainda não tem agentes nem cartões**, ele já nasce com um modelo:
- **Três agentes**, ligados em fluxo:
  - **🛠 Programador**: escreve o código, sempre na worktree e na branch próprias do cartão (nunca na main).
  - **🧪 Testador**: **só leitura**; roda os testes e revisa o que mudou contra o cartão, com evidência.
  - **🔀 Integrador**: o **único que mexe na main**; integra **um cartão pronto por vez**, resolve conflitos **mantendo as mudanças de todos**
    e roda os testes depois de cada merge. Como o 2M Prompt bloqueia `git merge` e `git commit` para os agentes, ele não tenta contornar:
    deixa tudo verificado, escreve os comandos para você e responde *DUVIDA*.
- **Fluxo padrão**: 📥 Entrada → Programador → Testador → Integrador → ✓ **Pronto** (a última lista, a dos cartões aprovados na revisão).
- **Até 2 agentes ao mesmo tempo** neste projeto (👥). Se você já tinha escolhido um limite próprio para o projeto, ele é mantido.
- **Um cartão de exemplo** na Entrada (selo *exemplo*), parado: título curto, arquivos que podem ser tocados, o que não pode ser tocado
  e como saber que terminou. Nenhum agente começa sozinho.
- **Um aviso** no topo do quadro: *é só um modelo*. Você pode editar, renomear ou excluir tudo e montar o seu do zero (× ou *Entendi* fecha o aviso).

Regras: o modelo só é criado **uma vez** por projeto e **só com o quadro vazio**; projeto que já tinha agentes ou cartões fica como estava,
e quem apagou tudo para começar do zero não recebe o modelo de volta sozinho. Nada do que você já tem é sobrescrito.

**⚙ Quadro** (cabeçalho do quadro) abre as **configurações do quadro**: o nome da última lista (Pronto, Concluído…) e **↺ Restaurar modelo**.
Restaurar mostra antes o que vai acontecer e **só acrescenta o que falta**: agente do modelo que já existe com o mesmo nome fica como está,
conexão só é criada para quem ainda não passa o cartão para ninguém (e nunca formando ciclo), e o cartão de exemplo não é repetido.
A única coisa que volta ao valor do modelo é o limite (2 agentes ao mesmo tempo).

### ▦ Quadro (uma lista por agente)
- **Cada projeto tem os seus agentes**, e cada agente é uma lista do quadro. Em **＋ Agente** você escolhe nome, ícone e cor,
  Claude ou Codex, modelo e esforço e, principalmente, as **instruções**: o que ele faz e como se comporta.
  Há modelos prontos (Programador, Testador, Revisor, Documentador), e dá para copiar os agentes de outro projeto.
  - **Pode alterar arquivos** desmarcado deixa o agente só lendo e relatando: no Claude, `Edit`/`Write`/`NotebookEdit` ficam
    bloqueados; no Codex, o sandbox fica `read-only`. (Comandos do terminal ainda conseguem gravar, então a revisão continua valendo.)
  - **Começar sozinho** chama o agente assim que um cartão é arrastado para a lista dele.
  - ⋯ na lista: editar, mover para a esquerda ou a direita, duplicar, remover. Os cartões de um agente removido voltam para a Entrada.
- **Cartões**: nascem em **📥 Entrada** (ou direto na lista de um agente) com o que precisa ser feito. Arraste o cartão para a lista de um agente
  e clique em **▶ Chamar <agente>**. O agente abre numa aba, **na worktree do cartão**, recebendo as instruções dele mais o texto do cartão.
  Depois arraste para o próximo agente: ele trabalha na mesma pasta e é avisado de quem veio antes (por exemplo, Programador → Testador → Revisor).
  - Enquanto um agente ou um teste trabalha no cartão, ele não muda de lista; *Parar* libera.
  - **✓ Concluído** só recebe cartões aprovados na **revisão**, com as mesmas regras da fila: testes obrigatórios valendo para os arquivos atuais e a sua aprovação.
    Arrastar para lá abre a revisão.
- **📥 Prompts ativos de uma vez**: botão **📥 Ativos → Quadro** na lista de prompts (ou **📥 Prompts ativos** no cabeçalho do quadro).
  Leva para a Entrada todos os prompts ativos do projeto (Pronto, Aguardando e Rascunho, ou seja, os que não estão como *Usado*).
  - Antes abre uma **prévia**: o que vai virar cartão (dá para desmarcar um por um) e o que fica de fora.
  - **Não duplica**: fica de fora o prompt que já tem cartão no projeto (mesmo prompt ou mesmo texto, ignorando espaços nas pontas)
    e o segundo de dois prompts iguais no mesmo envio. Cartão cancelado não conta; concluído conta. Mandar de novo só cria o que falta.
  - **Nada começa sozinho**: os cartões nascem parados na Entrada (sem worktree, fora da fila), mesmo que algum agente tenha *Começar sozinho*.
    Revise as dependências (✎ no cartão) e arraste para um agente quando quiser começar.
  - **Os prompts não mudam**: o cartão recebe o texto exatamente como está, e o status do prompt continua o mesmo
    (ele só vira *Usado* quando o cartão é concluído, se a opção “Marcar como Usado” estiver ligada, como já acontecia).
- **Onde cada coisa roda**: o cartão mostra `⎇ <branch>` (tracejado verde-água) quando tem worktree própria, ou "sem worktree ainda".
  A aba do terminal de um cartão também ganha borda tracejada verde-água e ⎇, com a branch e a pasta na dica, e a lista de projetos mostra `⎇ n`.
  O ponto colorido da aba e a pílula do cartão continuam mostrando o **estado** (rodando, sua vez, terminou): lugar e estado usam sinais diferentes.
- **☰ Lista** mostra as mesmas tarefas no formato de lista, como antes.

### ⛓ Fluxo automático entre agentes
Liga os agentes do projeto para o cartão passar **sozinho** de um para o outro, por exemplo **Programador → Testador → Revisor**,
sempre na mesma worktree. Num projeto sem agentes, **✨ Começar com Programador → Testador → Revisor em fluxo** cria os três já ligados.

**Como configurar**
1. No quadro do projeto, clique em **⛓ Fluxo** (aparece quando há dois agentes ou mais).
2. Para cada agente, escolha em **passa para** o próximo, ou *ninguém (fim do fluxo)*. **⇉ Ligar em sequência** liga as listas
   da esquerda para a direita. Cada agente passa para **um** só; dois agentes podem passar para o mesmo.
3. **🧪 testes antes** (por conexão): roda os testes do projeto (🧪 Testes) na worktree antes de passar; se falharem, o fluxo para.
4. **Salvar**. Ciclos (ex.: Revisor → Programador) são recusados na hora, com o caminho que fecha o ciclo.
5. Ponha um cartão na lista do primeiro agente e clique em **▶ Chamar** (ou use *Começar sozinho* no agente). Daí em diante o fluxo segue.

No quadro, uma seta **➜** liga as listas vizinhas, o cabeçalho de cada lista diz para quem ela passa (clique para editar) e o
cartão mostra **⛓ → próximo** e a trilha das etapas com o resultado de cada uma (✓ OK, ✕ falhou, ? dúvida, … em andamento).

**Quando o cartão passa adiante**: só com **sucesso explícito**. Cada chamada de agente é uma **etapa** com um código próprio
(ex.: `K7Q2XD`), que vai no texto que o agente recebe. Ao terminar, ele escreve `K7Q2XD:OK`, `K7Q2XD:FALHOU motivo` ou
`K7Q2XD:DUVIDA pergunta`. Com **OK** e o agente parado (e os testes passando, se a conexão pedir), o cartão vai para a lista do
próximo e **entra na fila**: a sessão nova do próximo agente abre quando houver vaga, respeitando o limite de agentes,
as dependências, a fila pausada e a confirmação de efeitos externos. A aba nova é **⇶ #n ⛓ <agente>**.

**Quando o fluxo para** (o cartão mostra **⛔ Fluxo parado** com o motivo e fica onde está):
- o agente escreveu FALHOU ou DUVIDA (responda na sessão: se ele depois escrever OK, o fluxo segue sozinho);
- o agente parou **sem** escrever o código, ou a sessão foi encerrada/caiu sem OK: **silêncio não é sucesso**;
- a sessão foi interrompida, deu erro ou você parou;
- os testes da conexão falharam (se passarem depois, em *Rodar de novo*, o fluxo segue sozinho);
- apareceu um conflito de arquivos sem decisão (decisões pendentes fazem o fluxo esperar).

No bloco de parada: **✓ Etapa OK** (você conferiu e confirma; fica registrado que foi você), **⌨ Sessão** e **▶ Tentar seguir**
(olha de novo depois de você resolver algo).

**Pausar, retomar e editar**: *Pausar o fluxo deste projeto* (em ⛓ Fluxo) deixa os cartões terminarem a etapa atual e esperarem;
⋯ no cartão → *Pausar/Retomar o fluxo automático deste cartão*. Dá para editar as conexões a qualquer momento: vale a conexão
existente no momento em que a etapa termina. Mover o cartão à mão ou chamar outro agente encerra a etapa atual.

**Sem duplicar, nem depois de reiniciar**: marcar a etapa como "passou" e criar a próxima é uma gravação só, e cada etapa avança
uma vez. Ao abrir o app, o que ainda roda é reatado (inclusive um OK escrito com o app fechado, lido do que o terminal guardou);
o que perdeu a sessão vira *Interrompida* e **para** o fluxo, nada recomeça sozinho. A pausa também fica gravada.

**Histórico**: 📜 Histórico (ou duplo clique no cartão) lista as etapas: agente, quando começou, a sessão (`#n`), o resultado
e o desfecho (passou adiante, fim do fluxo, movido, substituída). Tudo fica também no diário `eventos.jsonl`.

O fluxo **nunca** faz commit, merge, push ou publicação e **não conclui** o cartão: o último agente deixa o cartão para a sua revisão,
e o **Concluído** continua exigindo os testes válidos e a sua aprovação.

### Por baixo: a fila

- **Uma worktree por tarefa**: cada tarefa ganha uma pasta e uma branch próprias (`2m/<n>-<título>`), criadas a partir da base
  escolhida (padrão: `HEAD`). Ficam em `%LOCALAPPDATA%\2M Prompt\wt\<projeto>\<n>`. A pasta do projeto não é tocada.
  - Antes de criar, o app confere: repositório, base, branch e pasta que já existem, worktrees registradas,
    merge/rebase em andamento. Também avisa quando o projeto tem alterações não commitadas, que **não** vão para a tarefa.
  - `node_modules` (e `venv`) do projeto principal entram por junção quando o lockfile é igual. Se for diferente,
    a tarefa para e pergunta: **o app não instala nada**.
- **O agente** (Claude ou Codex, com o modelo e o esforço escolhidos) abre numa aba **⇶ #n**, na worktree. Você responde às permissões ali mesmo.
  Ele recebe regras no texto (não commitar, não instalar, não fazer deploy…). No Claude também vai `--disallowedTools`
  com `git commit/push/merge/reset/checkout…` e `npm/pip install`.
- **Estados**: Rascunho · Na fila · Esperando dependências · Preparando worktree · Agente trabalhando · Esperando você ·
  Agente terminou · Testando · Testes falharam · Aguardando revisão · Concluída (e Parada, Cancelada, Interrompida, Decisão sua, Erro).
- **Agentes ao mesmo tempo** (botão **👥 ativos/limite** na barra da fila): um limite **por projeto**, padrão 3, sem teto
  somando todos. Dá para ter 10 em um projeto e 10 em outro ao mesmo tempo; um projeto cheio não segura o outro.
  - Qualquer inteiro de 1 para cima. Valores altos mostram avisos de **custo** (cada agente gasta tokens/cota por conta própria;
    os limites de uso do plano chegam mais rápido), **desempenho** (um terminal com o agente, uma worktree no disco e os testes
    de cada tarefa) e **conflitos** (mais tarefas no mesmo projeto, mais arquivos em comum, mais revisão para você).
  - **Reduzir** não para ninguém: o projeto só não começa tarefas novas até ficar abaixo do limite.
    **Aumentar** começa na hora as tarefas da fila que já podem (respeitando dependências, pausa e confirmação de efeitos externos).
  - Continuam valendo para a máquina toda, porque são recursos de fato compartilhados: os testes sem interface
    (🧪 Testes, padrão 2, dividem CPU e memória) e o bloqueio da área de trabalho para testes de interface (um por vez).
  - Configuração antiga (`maxAgentes`, um limite global): o padrão antigo 2 vira 3 por projeto; um valor que você tinha mudado
    vira o padrão de cada projeto. O valor antigo fica em `limiteGlobalAntigo` e a mudança vai para o diário.
- **Dependências**: uma tarefa pode depender de outras e só começa quando elas estiverem concluídas. Se as mudanças delas
  ainda não estão na base, o app pergunta: integrar antes (você faz pelo Git), começar sem elas ou cancelar.
- **Testes** (🧪 Testes, por projeto): comando, *sem interface* ou *usa mouse/teclado*, obrigatório ou não, tempo máximo e bloqueios.
  - Sem interface: rodam em paralelo (até 2), na pasta da worktree, com `TEMP`, `PD_DATA_DIR` e `PORT` próprios.
  - Com interface: ficam na aba **Testes de interface**, compartilham o bloqueio da área de trabalho
    (`desktop:local`), rodam **um por vez** e só depois que você clica em **Liberar a área de trabalho**.
  - Bloqueios com nome (ex.: `banco:clientes`) impedem que dois testes que usam o mesmo recurso rodem juntos.
  - Os logs ficam em `%APPDATA%\2M Prompt\fila\logs`.
- **Revisão**: arquivos alterados com diff, resultado dos testes, conflitos e decisões pendentes.
  **Concluir** só fica disponível quando os testes obrigatórios passaram **no estado exato dos arquivos** (impressão digital
  da worktree: se algo mudou depois dos testes, é preciso rodar de novo) e você marca que aprova.
  Concluir **não** faz commit, merge nem push: integre a branch pelo ⎇ Git ou pelo terminal.
- **Integração** (selo **⇄** no cartão, na lista, na revisão e na dica da aba): o estado **real** no Git da tarefa em relação à
  branch de destino (por padrão, a branch de onde a worktree nasceu; dá para trocar clicando no selo).
  *Concluída* e *revisão aprovada* **não** são *mesclada*: o selo só fica verde quando o Git prova que o trabalho está no destino.
  - **✓ mesclada**: os commits da tarefa são ancestrais do destino (merge ou fast-forward); ou todos os arquivos que a tarefa mudou
    estão idênticos no destino (squash, merge manual); ou `git cherry` mostra todos os commits já aplicados (cherry-pick);
    ou um commit do destino tem o mesmo `patch-id` que a soma dos commits da tarefa (squash).
  - **↑ pendente**: há mudanças fora do destino e a simulação (`git merge-file` em cópias temporárias) não dá conflito.
    Alterações **não commitadas** na worktree contam aqui (e aparecem no detalhe): precisam de commit antes de mesclar.
  - **✕ conflito**: a simulação arquivo a arquivo contra o ponto em comum dá conflito.
  - **? desconhecido**: sem destino, destino ou base inexistentes, ou worktree **e** branch removidas sem um commit registrado.
    O último estado comprovado fica guardado e aparece no detalhe.
  - Atualiza ao terminar o agente ou os testes, ao concluir, ao remover a worktree, quando algo muda nas refs do `.git`
    (commit, merge, branch apagada), ao voltar o foco para a janela, depois de commit/pull pelo ⎇ Git e a cada 60 s.
    Só **lê** o Git: nunca mescla, commita, faz push ou remove worktree.
  - **Limites da detecção**: conteúdo igual pode ser coincidência (outra pessoa fez a mesma mudança) e conta como mesclada;
    um merge depois revertido continua mesclado pela ancestralidade (com aviso se os arquivos mudaram depois); squash que juntou
    outras mudanças ou com contexto diferente não bate o `patch-id` e cai na comparação por arquivo; só os últimos 400 commits
    do destino são examinados para squash; renomeações não são seguidas; conflito em arquivo binário fica “não deu para simular”;
    merge feito só no remoto aparece depois de um `fetch`/`pull`.
- **Conflitos**: o app compara os arquivos da tarefa com as outras tarefas, com as alterações locais do projeto e com
  commits novos na branch base. Quando há sobreposição, ele simula a mesclagem do arquivo (`git merge-file` em cópias
  temporárias, sem tocar em branch nenhuma). Quando conflita, pede sua decisão.
- **Parar, cancelar e repetir**: *Parar* manda Esc ao agente e encerra os testes; *Cancelar* tira da fila.
  Nos dois casos a worktree, a branch e a aba ficam. *Repetir* (sempre com confirmação) pode continuar a conversa do agente, mandar
  a tarefa de novo, recomeçar numa worktree nova (a antiga fica guardada) ou só rodar os testes.
  Tarefas marcadas como **tendo efeitos externos** pedem confirmação a cada execução.
- **Depois de reiniciar**: agentes e testes rodam no mesmo processo dos terminais e continuam vivos. O que perdeu o processo
  vira **Interrompida** e **nunca** roda de novo sozinho.
- O app **nunca** usa `--force`, `reset`, `checkout`, `clean` ou `stash`, e nunca apaga uma branch.
  *Remover worktree* só funciona com ela limpa (o próprio Git recusa se houver alterações).
- Os dados da fila ficam separados dos prompts, em `%APPDATA%\2M Prompt\fila\`: `tarefas.json` (com `.bak`) e `eventos.jsonl` (diário).
- Máquinas virtuais ainda não existem, mas cada execução já registra o *ambiente* (`local`).
  Uma VM entraria como outro ambiente, com a própria área de trabalho e o próprio bloqueio.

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
| F12 | DevTools |

## Dados e privacidade
- Tudo fica **local**, em `%APPDATA%\2M Prompt\2m-prompt-data.json` (com `.bak` da versão anterior). Não há servidor nem conta.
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
| `fila/` | Fila de tarefas paralelas e quadro de agentes: `estados.js` (regras, sem efeitos, incluindo agentes, listas, mover/chamar, o fluxo automático entre agentes e o modelo pré-definido do quadro), `store.js` (gravação), `bloqueios.js`, `worktree.js` (Git) e `orquestrador.js` |
| `renderer/fila.js` | Interface do quadro de agentes e da fila (listas, cartões, fluxo automático, testes de interface, revisão) |
| `test/` | Testes dos avisos das sessões, da escolha de modelo/esforço e da fila, esta com repositórios Git temporários (`npm test`) |
| `launcher.js` | Repassa o prompt intacto quando abre no Windows Terminal |
| `renderer/` | Interface (HTML/CSS/JS + xterm.js) |
