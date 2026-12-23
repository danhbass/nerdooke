// Janelinha do som: toca o vídeo do YouTube que o palco manda. Com um clique, ela captura a si mesma
// ("Compartilhar esta aba") e entrega a captura ao palco, que muda o tom e toca o resultado.
// Enquanto é capturada, o som original desta janela fica mudo. O clique também libera o som do vídeo.
// Se o palco for recarregado, a captura é entregue de novo sozinha (sem pedir outro clique).
const $ = (s) => document.querySelector(s);

// o palco que manda nesta janela: quem a abriu, ou um palco novo que a reaproveitou (tom.js → abrirJanela)
function palco() {
  for (const w of [window.__palcoRef, window.opener]) { try { if (w && !w.closed && w.__palcoId) return w; } catch { /* outra origem */ } }
  return null;
}
const avisar = (tipo, valor) => { try { palco()?.__palcoYT?.(tipo, valor); } catch { /* palco fechado */ } };

let captura = null, entregueA = null;
const ativa = () => Boolean(captura?.getTracks().some((t) => t.readyState === "live"));
function mostrarAviso(texto, comBotao = true) {
  $("#aviso-som").classList.remove("escondido");
  $("#som-passos").classList.toggle("escondido", !comBotao);
  $("#som-erro").textContent = texto || "";
}

$("#ligar-som").addEventListener("click", async () => {
  $("#som-erro").textContent = "";
  if (!palco()) { mostrarAviso("O palco foi fechado. Abra o link do palco de novo: ele encontra esta janelinha sozinho."); return; }
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { suppressLocalAudioPlayback: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: true, selfBrowserSurface: "include", surfaceSwitching: "exclude", monitorTypeSurfaces: "exclude", systemAudio: "exclude",
    });
    const [v] = stream.getVideoTracks();
    if (v?.getSettings?.().displaySurface && v.getSettings().displaySurface !== "browser") {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("Escolha “Esta guia” (a janelinha do som), não a tela inteira. Clique no botão amarelo de novo.");
    }
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("O som não veio junto: na pergunta do Chrome, deixe marcado “Compartilhar também o áudio” e tente de novo.");
    }
    captura = stream;
    stream.getTracks().forEach((t) => t.addEventListener("ended", () => {
      captura = null; entregueA = null;
      mostrarAviso("O compartilhamento parou. Clique no botão amarelo para ligar o som de novo.");
    }));
    entregar();
    $("#aviso-som").classList.add("escondido"); // esta janela vai para a TV: nada por cima do vídeo
    try { palco()?.focus(); } catch { /* o navegador pode não deixar */ }
  } catch (e) {
    $("#som-erro").textContent = e.name === "NotAllowedError" ? "O compartilhamento foi cancelado. Clique no botão amarelo e depois em Compartilhar." : e.message;
  }
});

// entrega a captura ao palco (de novo, se ele foi recarregado); sem palco por um tempo, desliga
function entregar() {
  const p = palco();
  if (!p || !ativa() || entregueA === p.__palcoId) return;
  try { p.__palcoCaptura(captura, window); entregueA = p.__palcoId; } catch { /* o palco ainda está carregando */ }
}
let semPalco = 0;
setInterval(() => {
  if (palco()) { semPalco = 0; entregar(); return; }
  if (++semPalco === 15) { // 15 s sem palco (recarregar leva menos): ele foi fechado
    if (ativa()) captura.getTracks().forEach((t) => t.stop());
    player?.pauseVideo?.();
    mostrarAviso("O palco foi fechado. Pode fechar esta janela, ou abrir o link do palco de novo.", false);
  }
}, 1000);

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
