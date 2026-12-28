// Afinação da voz: a altura cantada no microfone e a distância até a escala do tom. Usado pela nota das músicas do
// catálogo (app.js) e pela dos vídeos (nota-video.js).
export const ESCALAS = { maior: [0, 2, 4, 5, 7, 9, 11], menor: [0, 2, 3, 5, 7, 8, 10, 11] }; // menor com a 7ª da harmônica

// quão longe (em semitons) a nota cantada está da nota afinada mais próxima que cabe no tom (notas: classes 0 a 11)
export function desafinacao(midi, notas) {
  const pc = ((midi % 12) + 12) % 12;
  if (!notas) return Math.abs(pc - Math.round(pc)) * 1.6; // sem tom: só a afinação, mais exigente
  return Math.min(...notas.map((n) => { const d = Math.abs(pc - n); return Math.min(d, 12 - d); }));
}

// altura (YIN) do que o analisador está ouvindo agora, em nota MIDI; 0 = silêncio ou sem altura definida.
// fino: acha o ponto exato entre duas amostras (nas notas agudas, uma amostra já vale uns 20 cents)
export function detectarAltura(analisador, buf, fino = false) {
  analisador.getFloatTimeDomainData(buf);
  const sr = analisador.context.sampleRate;
  // reduz para ~16 kHz para ficar leve
  const fator = Math.max(1, Math.round(sr / 16000));
  const n = Math.floor(buf.length / fator);
  const x = new Float32Array(n);
  let energia = 0;
  for (let i = 0; i < n; i++) { x[i] = buf[i * fator]; energia += x[i] * x[i]; }
  if (Math.sqrt(energia / n) < 0.01) return 0;
  const srr = sr / fator;
  const tauMin = Math.floor(srr / 1000), tauMax = Math.min(Math.floor(srr / 70), Math.floor(n / 2));
  const w = n - tauMax;
  const d = new Float32Array(tauMax + 1);
  let soma = 0, achado = -1;
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let j = 0; j < w; j++) { const dif = x[j] - x[j + tau]; s += dif * dif; }
    soma += s;
    d[tau] = soma > 0 ? (s * tau) / soma : 1;
    if (achado < 0 && tau > tauMin && d[tau] < 0.15) achado = tau;
    if (achado > 0 && tau > achado && d[tau] > d[tau - 1]) break;
  }
  if (achado < 0) return 0;
  let t = achado;
  while (t + 1 <= tauMax && d[t + 1] && d[t + 1] < d[t]) t++;
  if (fino && t > 1 && d[t + 1]) {
    const a = d[t - 1], b = d[t], c = d[t + 1], curva = a - 2 * b + c;
    if (curva > 0) t += Math.max(-0.5, Math.min(0.5, (a - c) / (2 * curva)));
  }
  return 69 + 12 * Math.log2(srr / t / 440);
}
