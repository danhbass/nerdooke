// nerdookê — tom. Roda dentro do player do YouTube embutido (youtube.com/embed) e só age quando a página que o
// embute é um palco do nerdookê (origens abaixo). O palco manda {nerdooke:1, tipo:"tom", semitons} por postMessage;
// a extensão passa o som do <video> pelo SoundTouch (muda o tom sem mudar a velocidade).
(() => {
  "use strict";
  const VERSAO = "1.0.0";
  // Onde o palco pode estar. Se usar um domínio próprio, acrescente-o aqui e recarregue a extensão.
  const ORIGENS = [/^https:\/\/[a-z0-9-]+\.vercel\.app$/, /^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/];

  // ---------------------------------------------------------------- processador (também testado fora do Chrome)
  function criarProcessador(taxa) {
    const { SoundTouch } = globalThis.NerdookeSoundTouch;
    let st = null, semitons = 0, pronto = false, entrada = new Float32Array(0), saida = new Float32Array(0);
    function novo() {
      st = new SoundTouch();
      st.stretch.setParameters(taxa, 0, 0, 8);
      st.pitchSemitones = semitons;
      pronto = false;
    }
    return {
      get semitons() { return semitons; },
      setTom(n) {
        const antes = semitons;
        semitons = Math.max(-12, Math.min(12, Math.round(n) || 0));
        if (!semitons) st = null;
        else if (!st || !antes) novo();
        else st.pitchSemitones = semitons;
      },
      // um bloco: entrada e saída com o mesmo número de amostras por canal
      processar(inL, inR, outL, outR) {
        const n = inL.length;
        if (!semitons || !st) { outL.set(inL); outR.set(inR); return; }
        if (entrada.length < n * 2) { entrada = new Float32Array(n * 2); saida = new Float32Array(n * 2); }
        for (let i = 0; i < n; i++) { entrada[2 * i] = inL[i]; entrada[2 * i + 1] = inR[i]; }
        st.inputBuffer.putSamples(entrada, 0, n);
        st.process();
        const fifo = st.outputBuffer;
        if (!pronto && fifo.frameCount < n * 2) { outL.fill(0); outR.fill(0); return; } // junta uma folga antes de começar
        pronto = true;
        if (fifo.frameCount > n * 6) fifo.receive(fifo.frameCount - n * 3); // não deixa o atraso crescer
        const k = Math.min(n, fifo.frameCount);
        fifo.receiveSamples(saida, k);
        for (let i = 0; i < k; i++) { outL[i] = saida[2 * i]; outR[i] = saida[2 * i + 1]; }
        if (k < n) { outL.fill(0, k); outR.fill(0, k); pronto = false; }
      },
    };
  }
  globalThis.NerdookeTom = { criarProcessador, VERSAO };

  // ---------------------------------------------------------------- só dentro de um palco do nerdookê
  if (typeof window === "undefined" || window === window.top) return;
  const pai = location.ancestorOrigins?.[0] || "";
  if (!ORIGENS.some((r) => r.test(pai))) return;

  let ctx = null, proc = null, no = null, video = null, desejado = 0;
  const avisar = (dados) => window.parent.postMessage({ nerdooke: 1, ...dados }, pai);

  async function montar() {
    const v = document.querySelector("video");
    if (!v) return "O vídeo ainda não carregou.";
    if (!ctx) {
      ctx = new AudioContext({ latencyHint: "interactive" });
      proc = criarProcessador(ctx.sampleRate);
      no = ctx.createScriptProcessor(2048, 2, 2);
      no.onaudioprocess = (e) => {
        const ent = e.inputBuffer, sai = e.outputBuffer;
        const l = ent.getChannelData(0), r = ent.numberOfChannels > 1 ? ent.getChannelData(1) : l;
        proc.processar(l, r, sai.getChannelData(0), sai.getChannelData(1));
      };
      no.connect(ctx.destination);
    }
    if (ctx.state !== "running") await ctx.resume().catch(() => {});
    // só liga o vídeo ao processador com o som liberado (senão o vídeo ficaria mudo)
    if (ctx.state !== "running") return "Clique uma vez no vídeo para liberar o tom.";
    if (v !== video) {
      video = v;
      ctx.createMediaElementSource(v).connect(no);
    }
    return "";
  }

  async function aplicar(n) {
    desejado = Math.max(-12, Math.min(12, Math.round(Number(n)) || 0));
    if (!desejado && !ctx) return avisar({ tipo: "estado", semitons: 0, erro: "" });
    const erro = await montar();
    if (!erro) proc.setTom(desejado);
    avisar({ tipo: "estado", semitons: erro ? 0 : desejado, erro });
  }

  window.addEventListener("message", (ev) => {
    if (ev.origin !== pai || ev.source !== window.parent || !ev.data || ev.data.nerdooke !== 1) return;
    if (ev.data.tipo === "tom") aplicar(ev.data.semitons);
    else if (ev.data.tipo === "ping") avisar({ tipo: "extensao", versao: VERSAO });
  });
  // um clique no vídeo libera o som: tenta de novo o tom pedido
  document.addEventListener("pointerdown", () => { if (desejado && (!ctx || ctx.state !== "running")) aplicar(desejado); }, true);
  // o YouTube pode trocar o elemento <video>: confere quando um vídeo começa
  document.addEventListener("play", () => { if (desejado && document.querySelector("video") !== video) aplicar(desejado); }, true);
  avisar({ tipo: "extensao", versao: VERSAO });
})();
