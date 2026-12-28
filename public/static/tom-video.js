// Tom dos vídeos do YouTube, sem instalar nada: a janela principal compartilha o som da janela do palco (que fica
// muda), passa pelo SoundTouch (tom-worklet.js) e toca o resultado. O vídeo continua no palco, na qualidade dele.
// Só os navegadores Chromium do computador (Chrome, Edge, Brave, Opera) compartilham o som de uma guia.
export const PALCO_ID = "nerdooke-palco"; // o palco se identifica com isto (setCaptureHandleConfig)
export const podeMudarTom = () => !!navigator.userAgentData?.brands?.some((b) => /Chromium/i.test(b.brand))
  && !navigator.userAgentData.mobile && !!navigator.mediaDevices?.getDisplayMedia && typeof AudioWorkletNode === "function";

// Chame dentro de um clique: o navegador pergunta qual guia compartilhar.
export async function ligarTomDoVideo(aoCair) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "browser", frameRate: 1 },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      selfBrowserSurface: "exclude", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude", systemAudio: "exclude",
    });
  } catch (e) {
    throw e.name === "NotAllowedError" ? new Error("O compartilhamento foi cancelado: o vídeo segue no tom original.") : e;
  }
  const largar = () => stream.getTracks().forEach((t) => t.stop());
  const [imagem] = stream.getVideoTracks(), [som] = stream.getAudioTracks();
  if (imagem?.getCaptureHandle?.()?.handle !== PALCO_ID) {
    largar();
    throw new Error("Essa não é a guia do palco. Tente de novo e escolha “nerdookê: palco”.");
  }
  if (!som) {
    largar();
    throw new Error("O som não veio junto. Tente de novo com “Compartilhar também o áudio da guia” ligado.");
  }
  imagem.stop(); // só o som interessa: sem a imagem, a tela cheia do palco continua normal
  const ctx = new AudioContext({ latencyHint: "interactive" });
  try {
    await ctx.audioWorklet.addModule("/static/tom-worklet.js");
    await ctx.resume();
  } catch (e) {
    largar();
    ctx.close().catch(() => {});
    throw new Error("Não deu para ligar a mudança de tom: " + e.message);
  }
  const no = new AudioWorkletNode(ctx, "nerdooke-tom", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
  const fonte = ctx.createMediaStreamSource(new MediaStream([som]));
  fonte.connect(no).connect(ctx.destination);
  let ativo = true;
  const desligar = () => {
    if (!ativo) return;
    ativo = false;
    largar(); // o som volta a sair pelo palco
    ctx.close().catch(() => {});
    aoCair();
  };
  som.addEventListener("ended", desligar); // "Parar de compartilhar" ou palco fechado
  return { ctx, fonte, setTom: (n) => no.port.postMessage({ tom: n }), desligar };
}
