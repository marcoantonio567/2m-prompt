// Voz natural das respostas, gerada no próprio computador: o texto não sai daqui (só o primeiro uso baixa o modelo).
// Roda num processo à parte:  electron(como node) voice-local.js <pasta do modelo>
// Entra {id, op:'say', text} por linha; sai {id, ok, rate, pcm} (PCM de 16 bits mono em base64) e os avisos {ev}.
const path = require('path');
const { download } = require('./speech-local');
const { porExtenso } = require('./voice-text');

const HF = 'https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/cca5a0e6c96e1d2c720986bf7e75fcc81dee3ae4/';
// tamanho e sha256 fixos: só entra o arquivo que foi testado
const FILES = [
  ['duration_predictor.int8.onnx', 3700147, 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db'],
  ['text_encoder.int8.onnx', 36416150, 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff'],
  ['vector_estimator.int8.onnx', 78400833, '20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd'],
  ['vocoder.int8.onnx', 25991073, 'e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152'],
  ['unicode_indexer.bin', 262144, '8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30'],
  ['voice.bin', 517168, '67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8'],
  ['tts.json', 8253, '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09'],
].map(([name, size, sha]) => ({ name, size, sha, url: HF + name }));

// 0 a 4: vozes femininas F1 a F5; 5 a 9: masculinas M1 a M5. A F5 é a suave e tranquila.
const SPEAKER = 4;
const STEPS = 4; // mais passos refinam pouco o som e demoram na mesma proporção
const COMMON = 'Preciso da sua confirmação.'; // dita pelo painel em toda confirmação: já fica pronta

async function main([dir]) {
  const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  let tts;
  const cache = new Map(); // frases curtas se repetem muito (“Pronto.”)
  async function say(text) {
    const words = porExtenso(text);
    if (cache.has(words)) return cache.get(words);
    const a = await tts.generateAsync({ text: words, sid: SPEAKER, speed: 1, enableExternalBuffer: false, generationConfig: { sid: SPEAKER, speed: 1, numSteps: STEPS, extra: { lang: 'pt' } } });
    if (!a.samples.length) throw new Error('a voz não gerou som');
    const pcm = Buffer.alloc(a.samples.length * 2);
    a.samples.forEach((x, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2));
    const out = { rate: a.sampleRate, pcm: pcm.toString('base64') };
    if (words.length <= 40) { cache.set(words, out); if (cache.size > 20) cache.delete(cache.keys().next().value); }
    return out;
  }
  try {
    let told = false;
    await download(dir, () => { if (!told) { told = true; emit({ ev: 'downloading' }); } }, FILES);
    const f = (n) => path.join(dir, n);
    tts = await require('sherpa-onnx-node').OfflineTts.createAsync({
      model: {
        supertonic: {
          durationPredictor: f('duration_predictor.int8.onnx'), textEncoder: f('text_encoder.int8.onnx'), vectorEstimator: f('vector_estimator.int8.onnx'),
          vocoder: f('vocoder.int8.onnx'), ttsJson: f('tts.json'), unicodeIndexer: f('unicode_indexer.bin'), voiceStyle: f('voice.bin'),
        },
        provider: 'cpu', numThreads: Math.max(1, Math.min(4, require('os').cpus().length >> 1)),
      },
      maxNumSentences: 1,
    });
    await say(COMMON); // só se anuncia pronta depois de falar de verdade uma vez
  } catch (e) { return process.stdout.write(JSON.stringify({ ev: 'error', message: e.message }) + '\n', () => process.exit(1)); }
  emit({ ev: 'ready' });

  let queue = Promise.resolve();
  require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    queue = queue.then(() => say(m.text)).then(r => emit({ id: m.id, ok: true, ...r }), e => emit({ id: m.id, ok: false, error: e.message }));
  });
}

module.exports = { FILES };
if (require.main === module) {
  process.stdin.on('end', () => process.exit(0)); // quem abriu este processo saiu
  main(process.argv.slice(2));
}
