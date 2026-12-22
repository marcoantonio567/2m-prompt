// Prepara o texto das respostas para a voz natural. Usado na janela (dividir) e no processo da voz (porExtenso).
// O modelo tropeça em algarismos, valores e datas: aqui eles viram palavras. Testado em test/voice.test.js.
(function (root) {
  const UNITS = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
  const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
  const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const ORDINALS = ['', 'primeiro', 'segundo', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo', 'nono', 'décimo'];

  function below1000(n, fem) {
    if (n === 100) return 'cem';
    const out = [], h = Math.floor(n / 100), r = n % 100;
    if (h) out.push(fem && h > 1 ? HUNDREDS[h].replace(/os$/, 'as') : HUNDREDS[h]);
    const unit = (u) => (fem && u === 1 ? 'uma' : fem && u === 2 ? 'duas' : UNITS[u]);
    if (r && r < 20) out.push(unit(r));
    else if (r) { out.push(TENS[Math.floor(r / 10)]); if (r % 10) out.push(unit(r % 10)); }
    return out.join(' e ');
  }
  function cardinal(n, fem = false) {
    if (n === 0) return 'zero';
    const groups = [];
    for (let rest = n, i = 0; rest > 0; rest = Math.floor(rest / 1000), i++) if (rest % 1000) groups.unshift({ i, v: rest % 1000 });
    const words = groups.map(({ i, v }) => {
      if (i === 0) return below1000(v, fem);
      if (i === 1) return v === 1 ? 'mil' : below1000(v, fem) + ' mil';
      return below1000(v) + ' ' + [['milhão', 'milhões'], ['bilhão', 'bilhões'], ['trilhão', 'trilhões']][i - 2][v === 1 ? 0 : 1];
    });
    const last = groups[groups.length - 1];
    // “mil e vinte”, “mil e duzentos”, mas “mil duzentos e cinquenta”
    return words.reduce((a, w, k) => a + (k === words.length - 1 && last.i === 0 && (last.v < 100 || last.v % 100 === 0) ? ' e ' : ' ') + w);
  }
  const digits = (s) => [...s].map(d => UNITS[d]).join(' ');
  const toInt = (s) => Number(s.replace(/\./g, ''));
  // número solto: códigos (zero à esquerda, muito compridos) são lidos algarismo por algarismo
  const integer = (s, fem) => { const bare = s.replace(/\./g, ''); return (bare.length > 1 && bare[0] === '0') || (bare === s && bare.length > 7) || bare.length > 15 ? digits(bare) : cardinal(Number(bare), fem); };
  const feminine = (word) => /(as?|ção|ções|dades?|gem|gens)$/i.test(word || '') && !/(^|[^a-zà-ÿ])(dias?|mapas?|[a-zà-ÿ]*[eoãi]mas?|para|da|das|na|nas|a|as|cada)$/i.test(word);

  function porExtenso(text) {
    return String(text)
      .replace(/https?:\/\/(www\.)?/gi, '')
      .replace(/[*_`#~|<>{}[\]\\]+/g, ' ')
      .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ')
      .replace(/US\$\s?/g, 'R$US')
      .replace(/R\$(US)?\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?(?:\s+(mil|milh(?:ão|ões)|bilh(?:ão|ões))(?![a-zà-ÿ]))?/gi, (_, us, a, c, scale) => {
        const n = toInt(a), cents = c ? Number(c.padEnd(2, '0')) : 0, [one, many] = us ? ['dólar', 'dólares'] : ['real', 'reais'];
        if (scale) return `${cardinal(n)}${c ? ' vírgula ' + cardinal(Number(c)) : ''} ${scale} ${/^mil$/i.test(scale) ? '' : 'de '}${many}`;
        const main = n || !cents ? `${cardinal(n)} ${n >= 1e6 && n % 1e6 === 0 ? 'de ' : ''}${n === 1 ? one : many}` : '';
        const rest = cents ? `${cardinal(cents)} ${cents === 1 ? 'centavo' : 'centavos'}` : '';
        return [main, rest].filter(Boolean).join(' e ');
      })
      .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g, (all, d, m, y) => {
        if (!(+d >= 1 && +d <= 31 && +m >= 1 && +m <= 12)) return all;
        return `${+d === 1 ? 'primeiro' : cardinal(+d)} de ${MONTHS[m - 1]}${y ? ' de ' + cardinal(y.length === 2 ? 2000 + +y : +y) : ''}`;
      })
      .replace(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g, (all, y, m, d) => (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31 ? `${+d === 1 ? 'primeiro' : cardinal(+d)} de ${MONTHS[m - 1]} de ${cardinal(+y)}` : all))
      .replace(/(?<![\d:])([01]?\d|2[0-3])(?::|h)([0-5]\d)(?:min)?(?![\d:])/gi, (_, h, m) => `${cardinal(+h, true)} ${+h === 1 ? 'hora' : 'horas'}${+m ? ' e ' + cardinal(+m) : ''}`)
      .replace(/(?<![\d:])([01]?\d|2[0-3])\s?h(?![a-zà-ÿ])/gi, (_, h) => `${cardinal(+h, true)} ${+h === 1 ? 'hora' : 'horas'}`)
      .replace(/(?<!\d)(\d{1,2})\s?([ºª°])(?!\s?C)/g, (all, n, g) => {
        const t = Math.floor(n / 10), u = n % 10;
        if (+n < 1 || t > 1) return cardinal(+n, g === 'ª');
        const w = +n <= 10 ? ORDINALS[+n] : `décimo ${ORDINALS[u]}`;
        return g === 'ª' ? w.replace(/o(?= |$)/g, 'a') : w;
      })
      .replace(/(?<![a-zà-ÿ])n[º°]\.?\s?/gi, 'número ')
      // e-mail, site e nome de arquivo
      .replace(/([\wà-ÿ-])@([\wà-ÿ])/gi, '$1 arroba $2')
      .replace(/([a-zà-ÿ\d])\.(?=[a-zà-ÿ])/gi, '$1 ponto ')
      .replace(/(?<=[a-zà-ÿ])\/(?=[a-zà-ÿ])/gi, ' barra ')
      .replace(/(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+),(\d+)(?!\d)/g, (_, a, b) => `${integer(a)} vírgula ${b[0] === '0' || b.length > 3 ? digits(b) : cardinal(Number(b))}`)
      .replace(/(\d{1,3}(?:\.\d{3})+(?![\d.])|\d+)(?=(\s+[a-zà-ÿ]+)?)/gi, (_, a, next) => integer(a, feminine((next || '').trim())))
      .replace(/\s?%/g, ' por cento').replace(/\s?&\s?/g, ' e ').replace(/\s\+\s/g, ' mais ').replace(/\s=\s/g, ' igual a ')
      .replace(/\s+/g, ' ').replace(/\s([.,!?;:])/g, '$1').trim();
  }

  // Divide em frases: a primeira começa a tocar enquanto as outras ainda estão sendo geradas.
  const ABBREV = /(^|\s)(sr|sra|dr|dra|prof|profa|av|art|pág|obs|ex|etc|núm)\.$/i;
  function dividir(text, max = 90) {
    const out = [];
    for (const line of String(text).split(/\n+/)) {
      let cur = '';
      for (const piece of line.trim().split(/(?<=[.!?…]["”')]*)\s+/)) {
        cur = cur ? cur + ' ' + piece : piece;
        if (ABBREV.test(cur) || /^\d+\.$/.test(cur)) continue;
        out.push(cur); cur = '';
      }
      if (cur) out.push(cur);
    }
    return out.flatMap((s) => {
      const parts = [];
      while (s.length > max) {
        // vírgula seguida de espaço (a de “2,5” não conta); sem nenhuma, corta num espaço
        let at = -1;
        for (const m of s.slice(0, max).matchAll(/[,;:](?=\s)/g)) if (m.index >= 25) at = m.index + 1;
        if (at < 0) at = s.lastIndexOf(' ', max);
        if (at <= 0) at = max;
        parts.push(s.slice(0, at).trim()); s = s.slice(at).trim();
      }
      return [...parts, s];
    }).filter(s => /[\p{L}\d]/u.test(s));
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { cardinal, porExtenso, dividir };
  else root.voiceText = { dividir };
})(this);
