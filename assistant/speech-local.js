// Reconhecimento de fala no próprio computador, sem internet (só o primeiro uso baixa o modelo).
// Roda num processo à parte:  electron(como node) speech-local.js <pasta do modelo> <programa que envia o som> [args]
// O programa do som (helper.exe mic) escreve PCM 16 kHz mono de 16 bits; aqui saem os mesmos eventos do modo "speech" do helper.exe.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const gate = require('./gate');

const RATE = 16000, WINDOW = 512;
const HF = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/47ae16ffe8296c615b38407145d645adf5f9e8c0/';
// tamanho e sha256 fixos: só entra o arquivo que foi testado
const FILES = [
  { name: 'encoder.int8.onnx', url: HF + 'encoder.int8.onnx', size: 653312901, sha: '269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8' },
  { name: 'decoder.int8.onnx', url: HF + 'decoder.int8.onnx', size: 11845274, sha: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5' },
  { name: 'joiner.int8.onnx', url: HF + 'joiner.int8.onnx', size: 6355277, sha: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98' },
  { name: 'tokens.txt', url: HF + 'tokens.txt', size: 93939, sha: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d' },
  { name: 'silero_vad.onnx', url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx', size: 643854, sha: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6' },
];
const sizeOf = (f) => { try { return fs.statSync(f).size; } catch { return -1; } };

// Baixa o que faltar; se cair no meio, continua de onde parou na próxima vez.
async function download(dir, progress, files = FILES) {
  const missing = files.filter(f => sizeOf(path.join(dir, f.name)) !== f.size);
  if (!missing.length) return;
  fs.mkdirSync(dir, { recursive: true });
  const total = missing.reduce((n, f) => n + f.size, 0);
  let before = 0;
  for (const f of missing) {
    const file = path.join(dir, f.name), part = file + '.part';
    let have = Math.max(0, sizeOf(part));
    if (have > f.size) { fs.rmSync(part); have = 0; }
    if (have < f.size) {
      const res = await fetch(f.url, { headers: have ? { Range: `bytes=${have}-` } : {} });
      if (!res.ok) throw new Error(`o servidor respondeu ${res.status} para ${f.name}`);
      if (res.status !== 206) have = 0;
      const out = fs.openSync(part, have ? 'a' : 'w');
      try {
        for await (const chunk of res.body) { fs.writeSync(out, chunk); have += chunk.length; progress(Math.floor((before + have) / total * 100)); }
      } finally { fs.closeSync(out); }
    }
    const hash = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
    if (hash.digest('hex') !== f.sha) { fs.rmSync(part); throw new Error(`o arquivo ${f.name} chegou corrompido`); }
    fs.renameSync(part, file);
    before += f.size;
  }
}

// ruídos que o modelo transforma em palavra
const NOISE = /^(yeah|yep|uh|um|hum|hm+|mm+|mhm|mm-?hmm|ah|eh|oh|thank you|you)$/i;

// Junta os trechos de fala em pedidos. Quem parou para pensar e continuou falando faz um pedido só.
// decode(samples) -> texto; talking() -> a pessoa está falando agora?
class Joiner {
  constructor({ decode, talking, emit }) { Object.assign(this, { decode, talking, emit }); this.jobs = []; this.parts = []; this.at = 0; this.busy = false; }
  async push(samples, at) {
    this.jobs.push({ samples, at });
    if (this.busy) return;
    this.busy = true;
    while (this.jobs.length) {
      const job = this.jobs.shift();
      let text = '';
      try { text = String(await this.decode(job.samples)).trim(); } catch (e) { this.emit({ ev: 'error', code: 'outro', message: e.message }); }
      if (gate.voiceCommand(text)) { this.parts = []; this.emit({ ev: 'final', text, at: job.at }); continue; } // “pare” não espera nada
      const bare = text.replace(/[.,!?…]+/g, '').trim();
      // letras de outro alfabeto: o modelo errou o idioma
      if (!bare || NOISE.test(bare) || !/[a-z0-9à-ÿ]/i.test(bare)) { if (bare || job.samples.length > RATE) this.missed = true; }
      else { if (!this.parts.length) this.at = job.at; this.parts.push(text); }
      this.flush();
    }
    this.busy = false;
  }
  flush() {
    if (this.jobs.length || this.talking()) return;
    if (this.parts.length) this.emit({ ev: 'final', text: this.parts.join(' '), at: this.at });
    else if (this.missed) this.emit({ ev: 'rejected', text: '' });
    this.parts = []; this.missed = false;
  }
}

// nível para o medidor: -65 dB = 0, -20 dB = 100
function level(samples) {
  let sum = 0; for (const x of samples) sum += x * x;
  return Math.round(Math.max(0, Math.min(100, (20 * Math.log10(Math.max(1 / 32768, Math.sqrt(sum / samples.length))) + 65) / 45 * 100)));
}

async function main([dir, cmd, ...args]) {
  const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  const fail = (code, message) => { process.stdout.write(JSON.stringify({ ev: 'error', code, message }) + '\n', () => process.exit(1)); };
  let sherpa, rec, vad;
  try {
    let last = -1;
    await download(dir, (p) => { if (p !== last) { last = p; emit({ ev: 'preparing', text: `Baixando o reconhecimento de voz (só desta vez): ${p}%` }); } });
    emit({ ev: 'preparing', text: 'Preparando o microfone…' });
    sherpa = require('sherpa-onnx-node');
    const f = (n) => path.join(dir, n);
    rec = await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: f('encoder.int8.onnx'), decoder: f('decoder.int8.onnx'), joiner: f('joiner.int8.onnx') },
        tokens: f('tokens.txt'), modelType: 'nemo_transducer', provider: 'cpu', numThreads: Math.max(1, Math.min(4, require('os').cpus().length >> 1)),
      },
    });
    vad = new sherpa.Vad({ sileroVad: { model: f('silero_vad.onnx'), threshold: 0.5, minSilenceDuration: 0.7, minSpeechDuration: 0.2, maxSpeechDuration: 25, windowSize: WINDOW }, sampleRate: RATE, numThreads: 1 }, 60);
  } catch (e) { return fail('modelo', e.message); }

  const joiner = new Joiner({
    emit, talking: () => vad.isDetected(),
    decode: async (samples) => { const s = rec.createStream(); s.acceptWaveform({ samples, sampleRate: RATE }); return (await rec.decodeAsync(s)).text; },
  });
  // guarda os últimos 40 s para recortar a fala com uma folga: o detector come o começo das palavras curtas
  const ring = new Float32Array(RATE * 40);
  const cut = (from, to) => { const a = new Float32Array(to - from); for (let i = from; i < to; i++) a[i - from] = ring[i % ring.length]; return a; };
  let total = 0, rest = Buffer.alloc(0), talking = false, lastLevel = -1, zeros = 0, started = false;

  const mic = spawn(cmd, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  mic.stderr.on('data', d => { err += d; });
  mic.on('error', e => fail('outro', e.message));
  mic.on('close', () => {
    const n = (/erro:(-?\d+)/.exec(err) || [])[1];
    fail(n === '1' ? 'microfone' : 'outro', { 2: 'nenhum microfone encontrado. Conecte um e tente de novo.', 6: 'nenhum microfone encontrado. Conecte um e tente de novo.', 4: 'o microfone está sendo usado só por outro programa.' }[n] || 'o microfone parou de enviar som. Confira se ele está conectado.');
  });
  mic.stdout.on('data', (d) => {
    if (!started) { started = true; emit({ ev: 'listening' }); }
    rest = rest.length ? Buffer.concat([rest, d]) : d;
    const n = Math.floor(rest.length / 2 / WINDOW) * WINDOW;
    for (let o = 0; o < n; o += WINDOW) {
      const w = new Float32Array(WINDOW);
      let peak = 0;
      for (let i = 0; i < WINDOW; i++) { w[i] = rest.readInt16LE((o + i) * 2) / 32768; ring[(total + i) % ring.length] = w[i]; peak = Math.max(peak, Math.abs(w[i])); }
      total += WINDOW;
      vad.acceptWaveform(w);
      const now = vad.isDetected();
      if (now !== talking) { talking = now; emit({ ev: 'hearing', on: now }); if (!now) setImmediate(() => { if (!joiner.busy) joiner.flush(); }); }
      while (!vad.isEmpty()) {
        const s = vad.front(false); vad.pop();
        const from = Math.max(0, total - ring.length, s.start - RATE * 0.3), to = Math.min(total, s.start + s.samples.length + RATE * 0.1);
        joiner.push(cut(Math.floor(from), Math.floor(to)), Date.now() - Math.round((total - s.start) / RATE * 1000));
      }
      if (total % (WINDOW * 5) === 0) { const v = level(w); if (v !== lastLevel) { lastLevel = v; emit({ ev: 'level', v }); } }
      zeros = peak === 0 ? zeros + 1 : 0;
      if (zeros === 125) emit({ ev: 'problem', problem: 'Mute' }); // 4 s de silêncio digital: mudo ou sem sinal
    }
    rest = Buffer.from(rest.subarray(n * 2));
  });
  // quem abriu este processo fechou a entrada: desliga o microfone e sai
  process.stdin.on('end', () => { mic.kill(); process.exit(0); });
  process.stdin.resume();
}

module.exports = { Joiner, download, level };
if (require.main === module) main(process.argv.slice(2));
