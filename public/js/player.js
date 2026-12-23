// Janelinha do som: toca o vídeo do YouTube que o palco manda. Com um clique, ela captura a si mesma
// ("Compartilhar esta aba") e entrega a captura ao palco, que muda o tom e toca o resultado.
// Enquanto é capturada, o som original desta janela fica mudo. O clique também libera o som do vídeo.
const avisar = (tipo, valor) => { try { window.opener?.__palcoYT?.(tipo, valor); } catch { /* palco fechado */ } };
const $ = (s) => document.querySelector(s);

$("#ligar-som").addEventListener("click", async () => {
  $("#som-erro").textContent = "";
  if (!window.opener || window.opener.closed) { $("#som-erro").textContent = "O palco foi fechado. Abra o palco de novo."; return; }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude", systemAudio: "exclude",
    });
    const [v] = stream.getVideoTracks();
    if (v?.getSettings?.().displaySurface && v.getSettings().displaySurface !== "browser") {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("Escolha “Esta aba” (a janela do som), não a tela inteira.");
    }
    window.opener.__palcoCaptura(stream, window);
    $("#aviso-som").classList.add("escondido");
    stream.getTracks().forEach((t) => t.addEventListener("ended", () => $("#aviso-som").classList.remove("escondido")));
    try { window.opener.focus(); } catch { /* o navegador pode não deixar */ }
  } catch (e) {
    $("#som-erro").textContent = e.name === "NotAllowedError" ? "O compartilhamento foi cancelado. Clique de novo." : e.message;
  }
});

let player = null;
const pronto = new Promise((ok) => {
  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player("alvo", {
      width: "100%", height: "100%",
      playerVars: { autoplay: 1, rel: 0, playsinline: 1, iv_load_policy: 3, enablejsapi: 1, origin: location.origin },
      events: { onReady: ok, onStateChange: (e) => avisar("estado", e.data), onError: (e) => avisar("erro", e.data) },
    });
  };
});
const s = document.createElement("script");
s.src = "https://www.youtube.com/iframe_api";
document.head.append(s);

window.nerd = {
  async carregar(id, inicio = 0) { await pronto; player.unMute(); player.setVolume(100); player.loadVideoById({ videoId: id, startSeconds: inicio }); },
  tocar: () => player?.playVideo(),
  pausar: () => player?.pauseVideo(),
  parar: () => player?.stopVideo(),
  estado: () => player?.getPlayerState?.() ?? -1,
  tempo: () => player?.getCurrentTime?.() ?? 0,
};
window.addEventListener("pagehide", () => avisar("fechou"));
