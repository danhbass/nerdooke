// Nota dos vídeos do YouTube: ouve a música (o som do palco) e o cantor (o microfone) ao mesmo tempo. Durante o vídeo
// só anota: quanto cada nota soou na música e a altura cantada a cada 50 ms (números, nada de áudio). No fim, descobre
// o tom e o campo harmônico pela música inteira e confere cada momento cantado.
import { ESCALAS, desafinacao, detectarAltura } from "./afinacao.js";

const PASSO_MUSICA = 0.4, PASSO_VOZ = 0.05; // segundos
const FINO = 120;           // divisões da oitava no histograma (10 cents)
const MIN_MUSICA = 45, MIN_VOZ = 8; // segundos ouvidos para poder dar nota
const CANTO = 0.35;         // sem a melodia original, espera voz em pelo menos 35% da música: calado abaixo disso conta contra
// perfis de Krumhansl-Kessler, como no tonalidade.py
const PERFIS = { maior: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  menor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17] };
const NOTAS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
const mod = (a, b) => ((a % b) + b) % b;

function correlacao(a, b) {
  const ma = a.reduce((x, y) => x + y) / 12, mb = b.reduce((x, y) => x + y) / 12;
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { const p = a[i] - ma, q = b[i] - mb; n += p * q; da += p * p; db += q * q; }
  return n / (Math.sqrt(da * db) || 1);
}
export function acharTom(croma) {
  const r = [];
  for (const [modo, p] of Object.entries(PERFIS)) for (let t = 0; t < 12; t++) r.push({ tonica: t, modo, c: correlacao(croma, p.map((_, i) => p[mod(i - t, 12)])) });
  r.sort((a, b) => b.c - a.c);
  return { ...r[0], margem: r[0].c - r[1].c };
}

export function ouvirVideo(ctx, musica, microfone, tomAgora) {
  const am = ctx.createAnalyser(), av = ctx.createAnalyser();
  am.fftSize = 16384; am.smoothingTimeConstant = 0; av.fftSize = 2048;
  musica.connect(am);
  const fonteVoz = ctx.createMediaStreamSource(microfone);
  fonteVoz.connect(av);
  const hz = ctx.sampleRate / am.fftSize, i0 = Math.ceil(100 / hz), i1 = Math.floor(2100 / hz);
  const db = new Float32Array(am.frequencyBinCount), onda = new Float32Array(2048), voz = new Float32Array(2048);
  let hist, seno, cosseno, blocos, cantado, tocando = false;
  const zerar = () => { hist = new Float64Array(FINO); seno = cosseno = blocos = 0; cantado = []; tocando = false; };
  zerar();
  const posicao = (i) => 12 * Math.log2((i * hz) / 440) + 69; // nota MIDI

  const ouvirMusica = () => {
    am.getFloatTimeDomainData(onda);
    let e = 0;
    for (const x of onda) e += x * x;
    tocando = Math.sqrt(e / onda.length) > 0.002; // pausado, entre um vídeo e outro: não conta
    if (!tocando) return;
    am.getFloatFrequencyData(db);
    const mag = new Float64Array(i1 + 2);
    for (let i = i0 - 1; i <= i1 + 1; i++) mag[i] = 10 ** (db[i] / 20);
    const chiado = mag.slice(i0, i1 + 1).sort()[(i1 - i0) >> 1], picos = [], bloco = new Float64Array(FINO);
    let soma = 0;
    for (let i = i0; i <= i1; i++) {
      const v = Math.sqrt(Math.max(0, mag[i] - chiado)) / i; // cada nota vale o mesmo: as agudas ocupam mais faixas
      bloco[mod(Math.round((posicao(i) * FINO) / 12), FINO)] += v;
      soma += v;
      if (mag[i] > mag[i - 1] && mag[i] > mag[i + 1]) picos.push(i);
    }
    if (!soma) return;
    for (let k = 0; k < FINO; k++) hist[k] += bloco[k] / soma;
    blocos++;
    // quanto a gravação está fora de Lá = 440 Hz: média circular dos 8 picos mais fortes
    for (const i of picos.sort((a, b) => mag[b] - mag[a]).slice(0, 8)) {
      const [a, b, c] = [db[i - 1], db[i], db[i + 1]], st = posicao(i + (0.5 * (a - c)) / (a - 2 * b + c || -1e-9));
      const ang = 2 * Math.PI * (st - Math.round(st)), peso = mag[i] / mag[picos[0]];
      seno += peso * Math.sin(ang);
      cosseno += peso * Math.cos(ang);
    }
  };
  const ouvirVoz = () => {
    if (!tocando) return;
    const midi = detectarAltura(av, voz, true);
    if (midi > 0) cantado.push({ t: ctx.currentTime, midi, tom: tomAgora() });
  };
  const timers = [setInterval(ouvirMusica, PASSO_MUSICA * 1000), setInterval(ouvirVoz, PASSO_VOZ * 1000)];

  return {
    zerar,
    parar() { timers.forEach(clearInterval); fonteVoz.disconnect(); microfone.getTracks().forEach((t) => t.stop()); },
    resultado() {
      const segundos = blocos * PASSO_MUSICA;
      if (segundos < MIN_MUSICA) return { motivo: "a nota foi ligada tarde demais neste vídeo" };
      if (cantado.length * PASSO_VOZ < MIN_VOZ) return { motivo: "quase não ouvi a sua voz. Confira o microfone" };
      const desvio = Math.atan2(seno, cosseno) / (2 * Math.PI), croma = new Array(12).fill(0);
      hist.forEach((v, k) => { croma[mod(Math.round((k * 12) / FINO - desvio), 12)] += v; });
      const ton = acharTom(croma), certo = ton.c >= 0.55; // o mesmo corte do servidor: abaixo disso vale qualquer nota, com a afinação mais exigente
      const escala = certo && ESCALAS[ton.modo].map((g) => (ton.tonica + g) % 12);
      let pontos = 0, quase = 0, errado = 0, ini = 0;
      cantado.forEach((p, i) => {
        while (cantado[ini].t < p.t - 0.15) ini++; // nota firme (mediana): o vibrato não conta como desafinar
        const firme = cantado.slice(ini, i + 1).map((q) => q.midi).sort((a, b) => a - b)[(i - ini + 1) >> 1];
        const d = desafinacao(firme - desvio, escala && escala.map((n) => mod(n + p.tom, 12)));
        if (d <= 0.3) pontos++; else if (d <= 0.5) { pontos += 0.5; quase++; } else errado++;
      });
      const mudo = Math.max(0, (segundos * CANTO) / PASSO_VOZ - cantado.length), total = cantado.length + mudo;
      return { nota: Math.round(100 * Math.sqrt(pontos / total)), total, tom: certo ? NOTAS[ton.tonica] + (ton.modo === "menor" ? "m" : "") : "", desvio, confianca: ton.c,
        partes: [["afinado", pontos - quase / 2], ["quase", quase], ["fora do tom", errado], ["calado", mudo]] };
    },
  };
}
