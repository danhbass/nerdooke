// Tom sem instalar nada: a "janela do som" toca o YouTube e captura a si mesma (um clique dentro dela e
// "Compartilhar esta aba"); o som original dela fica mudo (suppressLocalAudioPlayback). O palco recebe essa
// captura, mostra a imagem, passa o som pelo SoundTouch (muda o tom sem mudar a velocidade, em tom-worklet.js)
// e toca o resultado.

export const temSuporte = () => Boolean(navigator.mediaDevices?.getDisplayMedia) && typeof window.open === "function"
  && typeof AudioWorkletNode === "function";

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
export async function usarCaptura({ stream, video, volume = 100, aoCair }) {
  const [faixaVideo] = stream.getVideoTracks(), [faixaAudio] = stream.getAudioTracks();
  if (!faixaAudio) throw new Error("O som não veio junto. Deixe ligado “Compartilhar áudio da aba” e tente de novo.");
  const ctx = new AudioContext({ latencyHint: "interactive" });
  ctx.resume().catch(() => {});
  try {
    await ctx.audioWorklet.addModule("/vendor/soundtouch.js");
    await ctx.audioWorklet.addModule("/js/tom-worklet.js");
  } catch (e) {
    ctx.close().catch(() => {});
    throw new Error("Não deu para ligar o processador de tom: " + e.message);
  }
  const fonte = ctx.createMediaStreamSource(new MediaStream([faixaAudio]));
  const no = new AudioWorkletNode(ctx, "nerdooke-tom", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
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
    setTom: (n) => no.port.postMessage({ tom: n }),
    setVolume: (v) => { ganho.gain.value = v / 100; },
    desligar: cair,
  };
}
