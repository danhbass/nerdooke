// Tom sem instalar nada: a "janela do som" toca o YouTube e captura a si mesma (um clique dentro dela e
// "Compartilhar esta aba"); o som original dela fica mudo (suppressLocalAudioPlayback). O palco recebe essa
// captura, mostra a imagem, passa o som pelo SoundTouch (muda o tom sem mudar a velocidade) e toca o resultado.
// Precisa de /vendor/soundtouch.js carregado antes (define globalThis.NerdookeSoundTouch).

export const temSuporte = () => Boolean(navigator.mediaDevices?.getDisplayMedia) && typeof window.open === "function";

export function criarProcessador(taxa) {
  const { SoundTouch } = globalThis.NerdookeSoundTouch;
  let st = null, semitons = 0, pronto = false, entrada = new Float32Array(0), saida = new Float32Array(0);
  function novo() {
    st = new SoundTouch();
    st.stretch.setParameters(taxa, 0, 0, 8);
    st.pitchSemitones = semitons;
    pronto = false;
  }
  return {
    setTom(n) {
      const antes = semitons;
      semitons = Math.max(-12, Math.min(12, Math.round(n) || 0));
      if (!semitons) st = null;
      else if (!st || !antes) novo();
      else st.pitchSemitones = semitons;
    },
    processar(inL, inR, outL, outR) {
      const n = inL.length;
      if (!semitons || !st) { outL.set(inL); outR.set(inR); return; }
      if (entrada.length < n * 2) { entrada = new Float32Array(n * 2); saida = new Float32Array(n * 2); }
      for (let i = 0; i < n; i++) { entrada[2 * i] = inL[i]; entrada[2 * i + 1] = inR[i]; }
      st.inputBuffer.putSamples(entrada, 0, n);
      st.process();
      const fifo = st.outputBuffer;
      if (!pronto && fifo.frameCount < n * 2) { outL.fill(0); outR.fill(0); return; } // folga antes de começar
      pronto = true;
      if (fifo.frameCount > n * 6) fifo.receive(fifo.frameCount - n * 3); // não deixa o atraso crescer
      const k = Math.min(n, fifo.frameCount);
      fifo.receiveSamples(saida, k);
      for (let i = 0; i < k; i++) { outL[i] = saida[2 * i]; outR[i] = saida[2 * i + 1]; }
      if (k < n) { outL.fill(0, k); outR.fill(0, k); pronto = false; }
    },
  };
}

// Abre (ou reaproveita) a janela do som. Chame dentro de um clique.
export function abrirJanela() {
  const w = window.open("", "nerdooke-player", "popup,width=1280,height=760");
  if (!w) return null; // bloqueada pelo navegador
  let caminho = "";
  try { caminho = w.location.pathname; } catch { /* ainda carregando */ }
  if (caminho !== "/player") w.location.href = "/player";
  return w;
}

// Usa a captura que a janela do som fez dela mesma: a imagem vai para o <video> do palco e o som passa pelo
// SoundTouch e sai pelo palco. Devolve o controle do tom e do volume.
export function usarCaptura({ stream, video, volume = 100, aoCair }) {
  const [faixaVideo] = stream.getVideoTracks(), [faixaAudio] = stream.getAudioTracks();
  if (!faixaAudio) throw new Error("O som não veio junto. Deixe ligado “Compartilhar áudio da aba” e tente de novo.");
  const ctx = new AudioContext({ latencyHint: "interactive" });
  ctx.resume().catch(() => {});
  const proc = criarProcessador(ctx.sampleRate);
  const fonte = ctx.createMediaStreamSource(new MediaStream([faixaAudio]));
  const no = ctx.createScriptProcessor(1024, 2, 2);
  no.onaudioprocess = (e) => {
    const ent = e.inputBuffer, sai = e.outputBuffer;
    const l = ent.getChannelData(0), r = ent.numberOfChannels > 1 ? ent.getChannelData(1) : l;
    proc.processar(l, r, sai.getChannelData(0), sai.getChannelData(1));
  };
  const ganho = ctx.createGain();
  ganho.gain.value = volume / 100;
  fonte.connect(no).connect(ganho).connect(ctx.destination);
  if (faixaVideo) {
    video.srcObject = new MediaStream([faixaVideo]);
    video.muted = true;
    video.play().catch(() => {});
  }
  let ativo = true;
  const cair = () => {
    if (!ativo) return;
    ativo = false;
    stream.getTracks().forEach((t) => t.stop());
    ctx.close().catch(() => {});
    video.srcObject = null;
    aoCair?.();
  };
  faixaAudio.addEventListener("ended", cair);
  faixaVideo?.addEventListener("ended", cair);
  return {
    get ativo() { return ativo; },
    setTom: (n) => proc.setTom(n),
    setVolume: (v) => { ganho.gain.value = v / 100; },
    desligar: cair,
  };
}
