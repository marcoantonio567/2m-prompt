// 2M Prompt — servidor MCP (stdio).
// Deixa o Claude Code / Codex listar projetos e prompts e SALVAR prompts escritos pela IA.
// Não escreve no arquivo de dados direto: deixa cada lote numa "caixa de entrada" (inbox),
// que o app importa (na hora, se estiver aberto; senão, quando abrir).
'use strict';
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.PD_DATA_DIR || path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), '2M Prompt');
const DATA_FILE = path.join(DATA_DIR, '2m-prompt-data.json');
const INBOX = path.join(DATA_DIR, 'inbox');

let clientName = '';

// ------------------------------------------------------------ dados
function readData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8').replace(/^﻿/, '')); }
  catch { return { projects: [], prompts: [] }; }
}
const norm = (p) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
const looksLikeProject = (dir) => ['.git', 'manage.py', 'package.json', 'pyproject.toml', 'requirements.txt'].some(f => fs.existsSync(path.join(dir, f)));

// projeto pelo id / nome / caminho; sem referência, usa a pasta em que a IA está rodando
function resolveProject(data, ref) {
  const projects = data.projects || [];
  if (ref && String(ref).trim()) {
    const r = String(ref).trim();
    const hit = projects.find(p => p.id === r)
      || projects.find(p => p.name.toLowerCase() === r.toLowerCase())
      || projects.find(p => { try { return norm(p.path) === norm(r); } catch { return false; } });
    if (hit) return { project: hit };
    if (path.isAbsolute(r) && fs.existsSync(r) && fs.statSync(r).isDirectory()) return { newProject: { name: path.basename(r), path: r } };
    return { error: `Projeto "${r}" não encontrado. Projetos existentes: ${projects.map(p => p.name).join(', ') || '(nenhum)'}` };
  }
  const cwd = norm(process.cwd());
  const best = projects
    .filter(p => { try { const pp = norm(p.path); return cwd === pp || cwd.startsWith(pp + path.sep); } catch { return false; } })
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (best) return { project: best };
  if (looksLikeProject(process.cwd())) return { newProject: { name: path.basename(process.cwd()), path: process.cwd() } };
  return { error: `A pasta atual (${process.cwd()}) não é um projeto do 2M Prompt. Informe "projeto" (nome ou caminho). Projetos: ${projects.map(p => p.name).join(', ') || '(nenhum)'}` };
}

function originLabel() {
  const n = clientName.toLowerCase();
  if (n.includes('claude')) return 'claude-code';
  if (n.includes('codex')) return 'codex';
  return clientName || 'ia';
}

// ------------------------------------------------------------ ferramentas
const TOOLS = [
  {
    name: 'listar_projetos',
    description: 'Lista os projetos cadastrados no app 2M Prompt do usuário (nome, pasta, quantos prompts).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Listar projetos do 2M Prompt', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'listar_prompts',
    description: 'Lista os prompts guardados no 2M Prompt para um projeto (por padrão, o da pasta atual). Use antes de sugerir novos prompts para não repetir o que já existe.',
    inputSchema: {
      type: 'object',
      properties: {
        projeto: { type: 'string', description: 'Nome, id ou caminho do projeto. Omitido = projeto da pasta atual.' },
        incluir_usados: { type: 'boolean', description: 'Incluir prompts já usados (padrão: false).' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Listar prompts do 2M Prompt', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'adicionar_prompts',
    description: 'Salva no app 2M Prompt prompts que VOCÊ (a IA) escreveu, marcados como "feitos por IA", para o usuário revisar e usar depois. '
      + 'Use quando o usuário pedir sugestões de prompts, pedir para você escrever/guardar prompts, ou planejar próximos passos em forma de prompts. '
      + 'Cada prompt deve ser autocontido e pronto para colar no Claude Code ou no Codex: diga o que fazer, onde (arquivos/apps), e como saber que ficou pronto. '
      + 'Escreva em português do Brasil, a menos que o usuário peça outro idioma.',
    inputSchema: {
      type: 'object',
      properties: {
        projeto: { type: 'string', description: 'Nome, id ou caminho do projeto. Omitido = projeto da pasta atual.' },
        pedido: { type: 'string', description: 'Resumo curto do que o usuário pediu (fica registrado junto dos prompts).' },
        prompts: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              titulo: { type: 'string', description: 'Título curto (até ~70 caracteres).' },
              prompt: { type: 'string', description: 'O texto completo do prompt.' },
              status: { type: 'string', enum: ['rascunho', 'pronto', 'espera'], description: 'rascunho (padrão) = para o usuário revisar; pronto = pode usar já; espera = depende de algo antes.' },
              nota: { type: 'string', description: 'Quando usar / o que precisa acontecer antes (obrigatório se status = espera).' },
              agente: { type: 'string', enum: ['claude', 'codex'], description: 'Agente recomendado (opcional).' },
            },
            required: ['titulo', 'prompt'],
            additionalProperties: false,
          },
        },
      },
      required: ['prompts'],
      additionalProperties: false,
    },
    annotations: { title: 'Salvar prompts no 2M Prompt', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

function callTool(name, args = {}) {
  const data = readData();
  if (name === 'listar_projetos') {
    const ps = data.projects || [];
    if (!ps.length) return 'Nenhum projeto cadastrado ainda.';
    return ps.map(p => {
      const n = (data.prompts || []).filter(x => x.projectId === p.id && x.status !== 'usado').length;
      return `- ${p.name}  (id: ${p.id})\n  pasta: ${p.path}\n  prompts ativos: ${n}`;
    }).join('\n');
  }
  if (name === 'listar_prompts') {
    const r = resolveProject(data, args.projeto);
    if (r.error) throw new Error(r.error);
    if (r.newProject) return `O projeto "${r.newProject.name}" ainda não existe no 2M Prompt (nenhum prompt).`;
    const list = (data.prompts || [])
      .filter(p => p.projectId === r.project.id && (args.incluir_usados || p.status !== 'usado'))
      .sort((a, b) => a.order - b.order);
    if (!list.length) return `Nenhum prompt ${args.incluir_usados ? '' : 'ativo '}em "${r.project.name}".`;
    return `Prompts de "${r.project.name}":\n` + list.map(p =>
      `- [${p.status}${p.source === 'ia' ? ', IA' : ''}] ${p.title}${p.note ? `  (nota: ${p.note})` : ''}\n  ${p.body.replace(/\s+/g, ' ').slice(0, 220)}${p.body.length > 220 ? '…' : ''}`).join('\n');
  }
  if (name === 'adicionar_prompts') {
    const prompts = Array.isArray(args.prompts) ? args.prompts : [];
    const clean = prompts
      .map(p => ({
        titulo: String(p.titulo || '').trim().slice(0, 120),
        prompt: String(p.prompt || '').trim(),
        status: ['rascunho', 'pronto', 'espera'].includes(p.status) ? p.status : 'rascunho',
        nota: String(p.nota || '').trim(),
        agente: ['claude', 'codex'].includes(p.agente) ? p.agente : '',
      }))
      .filter(p => p.prompt);
    if (!clean.length) throw new Error('Nenhum prompt válido (cada item precisa de "prompt").');
    const r = resolveProject(data, args.projeto);
    if (r.error) throw new Error(r.error);
    const item = {
      at: new Date().toISOString(),
      origin: originLabel(),
      pedido: String(args.pedido || '').trim(),
      project: r.project ? { id: r.project.id } : { newProject: r.newProject },
      prompts: clean,
    };
    fs.mkdirSync(INBOX, { recursive: true });
    const base = path.join(INBOX, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    fs.writeFileSync(base + '.tmp', JSON.stringify(item, null, 2), 'utf8');
    fs.renameSync(base + '.tmp', base + '.json');
    const pname = r.project ? r.project.name : r.newProject.name;
    return `${clean.length} prompt(s) salvo(s) no 2M Prompt, projeto "${pname}"${r.newProject ? ' (projeto novo, criado agora)' : ''}, marcados como ✨ IA:\n`
      + clean.map(p => `- [${p.status}] ${p.titulo || p.prompt.slice(0, 60)}`).join('\n')
      + '\nO usuário vê no app na hora (ou quando abrir o 2M Prompt).';
  }
  throw new Error('Ferramenta desconhecida: ' + name);
}

// ------------------------------------------------------------ JSON-RPC (MCP) por stdio
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  try {
    if (method === 'initialize') {
      clientName = params?.clientInfo?.name || '';
      return send({ jsonrpc: '2.0', id, result: {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: '2m-prompt', version: '1.0.0' },
        instructions: 'Integração com o app 2M Prompt do usuário (biblioteca de prompts por projeto). '
          + 'Quando o usuário pedir sugestões de prompts ou para você escrever prompts para ele usar depois, '
          + 'escreva os prompts e salve-os com a ferramenta adicionar_prompts (eles ficam marcados como feitos por IA). '
          + 'Use listar_prompts antes, para não repetir prompts existentes.',
      } });
    }
    if (!isRequest) return; // notificações (ex.: notifications/initialized)
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      try {
        const text = callTool(params?.name, params?.arguments || {});
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Erro: ' + e.message }], isError: true } });
      }
    }
    if (method === 'resources/list') return send({ jsonrpc: '2.0', id, result: { resources: [] } });
    if (method === 'prompts/list') return send({ jsonrpc: '2.0', id, result: { prompts: [] } });
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Método não suportado: ' + method } });
  } catch (e) {
    if (isRequest) send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
