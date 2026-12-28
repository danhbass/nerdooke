// Tela da nota: frases por faixa, contagem de 0 até a nota, sons (se houver arquivos) e a festa das notas boas.
import { BOCA_BAIXA, VISUAIS, cobreSobrancelha } from "./mascote.js";

export const FAIXAS = [
  { nome: "alta", min: 90, frases: [
    "Show completo! Já pode cobrar ingresso na próxima.",
    "Afinação de estúdio! O microfone agradece.",
    "Aplausos de pé! Você dominou o palco hoje.",
    "Nota de respeito! Esse refrão agora é oficialmente seu.",
    "Lenda do karaokê! Pode pedir bis sem medo."] },
  { nome: "boa", min: 70, frases: [
    "Mandou muito bem! Faltou só um detalhe para gabaritar.",
    "Presença de palco garantida! A plateia cantou junto.",
    "Quase lá! Na próxima rodada o 100 vem.",
    "Voz firme e carisma em dia! Belo desempenho.",
    "Aprovado com folga! Já escolhe a próxima da fila."] },
  { nome: "media", min: 40, frases: [
    "Valeu pela coragem! O importante é soltar a voz.",
    "O sentimento compensou! Emoção acima da técnica.",
    "Versão remix exclusiva! Nem o artista original esperava.",
    "Aquecimento concluído! Agora já dá para tentar valendo.",
    "Metade afinação, metade ousadia! Saldo positivo."] },
  { nome: "baixa", min: 0, frases: [
    "Pelo menos o microfone sobreviveu! Tenta de novo.",
    "Nova melodia desbloqueada! Você inventou outro arranjo.",
    "A amizade continua! Mesmo depois desse refrão.",
    "O sistema ficou sem palavras! Mas a risada valeu.",
    "Próxima rodada de revanche! Escolhe uma mais calma dessa vez."] },
];
export const faixaDa = (n) => FAIXAS.find((f) => n >= f.min) || FAIXAS.at(-1);

const ultimas = {};
export function fraseDa(n) { // sorteia sem repetir a última daquela faixa
  const f = faixaDa(n), opcoes = f.frases.filter((x) => x !== ultimas[f.nome]);
  return (ultimas[f.nome] = opcoes[Math.floor(Math.random() * opcoes.length)]);
}

// Arquivos opcionais em static/sons/: suspense, nota-alta, nota-boa, nota-media, nota-baixa (.mp3, .ogg ou .wav)
export async function carregarSons(ctx) {
  const nomes = ["suspense", ...FAIXAS.map((f) => `nota-${f.nome}`)], sons = {};
  await Promise.all(nomes.map(async (nome) => {
    for (const ext of ["mp3", "ogg", "wav"]) {
      try {
        const r = await fetch(`/static/sons/${nome}.${ext}`, { cache: "no-store" });
        if (r.ok) { sons[nome] = await ctx.decodeAudioData(await r.arrayBuffer()); return; }
      } catch (ex) { console.warn(`som ${nome}.${ext}:`, ex); }
    }
  }));
  return sons;
}
// A nota aparece junto com a batida (o momento mais forte) do rufar; o resto do arquivo soa por baixo da festa.
function momentoDaBatida(buffer) {
  const d = buffer.getChannelData(0), n = Math.round(buffer.sampleRate * 0.03), fim = Math.min(d.length, buffer.sampleRate * 8);
  const nivel = [];
  for (let i = 0; i + n <= fim; i += n) { let q = 0; for (let k = i; k < i + n; k++) q += d[k] * d[k]; nivel.push(Math.sqrt(q / n)); }
  const topo = Math.max(...nivel), i = nivel.findIndex((v) => v >= topo * 0.8);
  return Math.max(1.5, i * 0.03);
}
function tocarSom(ctx, destino, buffer, maximo) { // corta com um sumiço suave o que passar do máximo
  if (!ctx || !buffer) return () => {};
  const f = ctx.createBufferSource(), g = ctx.createGain(), t = ctx.currentTime;
  f.buffer = buffer;
  f.connect(g).connect(destino);
  f.start();
  if (buffer.duration > maximo) {
    g.gain.setValueAtTime(1, t + maximo - 0.6);
    g.gain.linearRampToValueAtTime(0, t + maximo);
    f.stop(t + maximo);
  }
  return () => {
    g.gain.cancelScheduledValues(ctx.currentTime);
    g.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    try { f.stop(ctx.currentTime + 0.3); } catch {}
  };
}

// O mascote (os óculos do nerdookê) em cima da caixa: o humor fica em data-humor e os movimentos, no estilo.css
const ESTRELA = "M0-15 4.2-5 15-4.4 6.6 2.4 9.4 13 0 7-9.4 13-6.6 2.4-15-4.4-4.2-5Z";
const olho = (x) => `<g transform="translate(${x} 42)"><g class="n-olho"><circle r="23.3" fill="#fff"/>
  <g class="n-pupila"><circle r="9.8" fill="#14152a"/><circle cx="3.4" cy="-3.7" r="2.7" fill="#fff"/></g>
  <path class="n-estrela" d="${ESTRELA}" fill="#ff5d73"/></g>
  <path class="n-feliz" d="M-12 6Q0-13 12 6" fill="none" stroke="#14152a" stroke-width="6" stroke-linecap="round"/>
  <circle r="23.3" fill="none" class="n-aro" stroke-width="11.5"/></g>`;
// chave: o visual do estilo da música; os olhos ficam livres para mostrar o humor
const mascote = (chave, v = VISUAIS[chave] || {}) => `<svg viewBox="-12 -14 170 136"><g class="n-corpo">${v.atras || ""}${cobreSobrancelha(chave) ? "" : `
  <path class="n-sobrancelha" d="M22 4Q38-6 54 2" fill="none" stroke="#14152a" stroke-width="5" stroke-linecap="round"/>
  <path class="n-sobrancelha" d="M91 2Q107-6 123 4" fill="none" stroke="#14152a" stroke-width="5" stroke-linecap="round"/>`}
  ${olho(40)}${olho(105)}
  <path d="M65.6 36.8Q72.5 24 79.5 36.8" fill="none" class="n-aro" stroke-width="9.2" stroke-linecap="round"/>
  <g class="n-boca" ${v.bocaBaixa ? BOCA_BAIXA : ""} stroke-linecap="round" stroke-linejoin="round" stroke-width="5">
    <ellipse class="n-b-suspense" cx="72.5" cy="88" rx="6" ry="7" fill="#14152a" stroke="#fff" stroke-width="3"/>
    <path class="n-b-alta" d="M50 80H95Q93 108 72.5 108T50 80Z" fill="#c2334b" stroke="#fff"/>
    <path class="n-b-boa" d="M52 82Q72.5 104 93 82" fill="none" stroke="#fff"/>
    <path class="n-b-media" d="M58 89Q74 94 88 84" fill="none" stroke="#fff"/>
    <path class="n-b-baixa" d="M54 91q6-8 12 0t12 0t12 0" fill="none" stroke="#fff"/>
  </g>${v.frente || ""}
  <path class="n-gota" d="M137 8q9 13 0 18q-9-5 0-18Z" fill="#5aa9ff"/></g>
  <g class="n-mic"><rect x="126" y="90" width="9" height="28" rx="4" fill="#2b2e47" stroke="#8a90ad" stroke-width="1.5"/>
    <circle cx="130.5" cy="84" r="11" fill="#cfd3e6" stroke="#8a90ad" stroke-width="2"/>
    <path d="M122 81h17M121 86h19M124 76.5h13" stroke="#8a90ad" stroke-width="1.4"/></g></svg>`;
function chamarMascote(caixa, chave) {
  let m = caixa.querySelector(".nota-mascote");
  if (!m) {
    m = document.createElement("div");
    m.setAttribute("aria-hidden", "true");
    caixa.querySelector(".resultado-caixa").prepend(m);
  }
  m.className = `nota-mascote${chave === "padrao" ? "" : " vestido"}`;
  m.innerHTML = mascote(chave);
}

const parado = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
let encerrar = null;
// Mostra a nota n na caixa (#resultado). Devolve quantos ms dura até a nota aparecer.
export function formarNota(caixa, n, { ctx, destino, sons = {}, visual = "padrao", aoAparecer } = {}) {
  encerrar?.();
  const num = caixa.querySelector(".resultado-nota"), arco = caixa.querySelector(".resultado-roda circle:last-child");
  const mostrar = (v) => { num.textContent = Math.round(v); arco.style.strokeDasharray = `${v} 100`; };
  const susp = sons.suspense;
  const dura = susp ? momentoDaBatida(susp) * 1000 : parado() ? 0 : 1200 + n * 18, t0 = performance.now();
  let vivo = true, apareceu = false, pararFesta = null;
  if (ctx) { // batida e festa somadas não passam do limite da caixa de som
    const teto = ctx.createDynamicsCompressor();
    teto.threshold.value = -2; teto.knee.value = 0; teto.ratio.value = 20; teto.attack.value = 0.002; teto.release.value = 0.12;
    teto.connect(destino);
    destino = teto;
  }
  const paradas = [tocarSom(ctx, destino, susp, 12)];
  const vigia = setInterval(() => { if (caixa.classList.contains("escondido")) fim(); }, 200);
  function fim() { // a tela saiu: nada continua tocando nem desenhando por trás
    if (!vivo) return;
    vivo = false;
    clearInterval(vigia);
    paradas.forEach((p) => p());
    pararFesta?.();
    caixa.classList.remove("formando", "festa");
  }
  encerrar = fim;
  function aparecer() {
    if (!vivo || apareceu) return;
    apareceu = true;
    mostrar(n);
    caixa.classList.remove("formando");
    caixa.classList.add("pronta");
    const faixa = (caixa.dataset.humor = faixaDa(n).nome);
    paradas.push(tocarSom(ctx, destino, sons[`nota-${faixa}`], 12));
    if (!parado() && (faixa === "alta" || faixa === "boa")) {
      caixa.classList.add("festa");
      pararFesta = festa(caixa, faixa === "alta");
    }
    aoAparecer?.();
  }
  chamarMascote(caixa, visual);
  caixa.dataset.humor = "suspense";
  caixa.classList.remove("pronta", "festa");
  caixa.classList.add("formando");
  mostrar(0);
  const passo = () => {
    if (!vivo || apareceu) return;
    const p = dura ? Math.min(1, (performance.now() - t0) / dura) : 1;
    if (p >= 1) return aparecer();
    mostrar(n * (1 - (1 - p) ** 3));
    requestAnimationFrame(passo);
  };
  passo();
  setTimeout(aparecer, dura + 300); // janela coberta: o navegador para de desenhar, a nota aparece do mesmo jeito
  return dura;
}

const CORES = ["#ffcf3f", "#ff5d73", "#4fd1a5", "#5aa9ff", "#c58bff", "#ffffff"];
const sorteio = (a, b) => a + Math.random() * (b - a);
const cor = () => CORES[Math.floor(Math.random() * CORES.length)];
// confetes (nota boa) e, na nota alta, também foguetes; as luzes girando são CSS (.festa)
function festa(caixa, foguetes) {
  const tela = document.createElement("canvas"), c = tela.getContext("2d");
  tela.className = "festa-tela";
  tela.setAttribute("aria-hidden", "true");
  caixa.append(tela);
  const L = (tela.width = caixa.clientWidth), A = (tela.height = caixa.clientHeight), e = Math.max(0.6, A / 900);
  let papeis = [], subindo = [], faiscas = [], raf = 0, antes = performance.now(), chuva = 0, proximo = 0.2;
  const t0 = antes, papel = (x, y, vx, vy) => papeis.push({ x, y, vx, vy, w: sorteio(7, 13) * e, h: sorteio(10, 18) * e, a: sorteio(0, 6), va: sorteio(-6, 6), g: sorteio(0, 6), cor: cor() });
  for (let i = 0; i < 70; i++) { // dois canhões, um de cada lado
    papel(0, A * 0.75, sorteio(200, 900) * e, sorteio(-1150, -500) * e);
    papel(L, A * 0.75, -sorteio(200, 900) * e, sorteio(-1150, -500) * e);
  }
  const quadro = (agora) => {
    const dt = Math.min(0.05, (agora - antes) / 1000), t = (agora - t0) / 1000;
    antes = agora;
    c.clearRect(0, 0, L, A);
    if (t < 5) for (chuva += dt * 26; chuva > 1; chuva--) papel(sorteio(0, L), -20, sorteio(-40, 40), sorteio(80, 200) * e);
    if (foguetes && t < 9 && t > proximo) {
      proximo = t + sorteio(0.35, 0.8);
      const x = Math.random() < 0.5 ? sorteio(0.06, 0.3) : sorteio(0.7, 0.94); // dos lados, para não cobrir a nota
      subindo.push({ x: x * L, y: A, alvo: sorteio(0.12, 0.42) * A, v: A * 0.95, cor: cor() });
    }
    papeis = papeis.filter((p) => p.y < A + 30);
    for (const p of papeis) {
      p.vx *= 1 - 1.2 * dt; p.vy = Math.min(p.vy + 900 * e * dt, 210 * e);
      p.x += (p.vx + Math.sin(t * 3 + p.g) * 30) * dt; p.y += p.vy * dt; p.a += p.va * dt;
      c.save();
      c.translate(p.x, p.y); c.rotate(p.a); c.scale(1, Math.cos(t * 5 + p.g));
      c.fillStyle = p.cor; c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      c.restore();
    }
    c.lineCap = "round";
    subindo = subindo.filter((f) => {
      f.y -= f.v * dt;
      c.strokeStyle = f.cor; c.lineWidth = 4 * e;
      c.beginPath(); c.moveTo(f.x, f.y); c.lineTo(f.x, f.y + 34 * e); c.stroke();
      if (f.y > f.alvo) return true;
      for (let i = 0, q = 60; i < q; i++) {
        const v = sorteio(150, 390) * e, a = (i / q) * 2 * Math.PI;
        faiscas.push({ x: f.x, y: f.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vida: 1, dura: sorteio(0.9, 1.6), cor: Math.random() < 0.2 ? "#fff" : f.cor });
      }
      return false;
    });
    faiscas = faiscas.filter((f) => (f.vida -= dt / f.dura) > 0);
    c.lineWidth = 3 * e;
    for (const f of faiscas) {
      f.vx *= 1 - 1.6 * dt; f.vy = f.vy * (1 - 1.6 * dt) + 130 * e * dt;
      f.x += f.vx * dt; f.y += f.vy * dt;
      c.globalAlpha = f.vida; c.strokeStyle = f.cor;
      c.beginPath(); c.moveTo(f.x, f.y); c.lineTo(f.x - f.vx * 0.05, f.y - f.vy * 0.05); c.stroke();
    }
    c.globalAlpha = 1;
    if (t < 9 || papeis.length || subindo.length || faiscas.length) raf = requestAnimationFrame(quadro);
    else tela.remove();
  };
  raf = requestAnimationFrame(quadro);
  return () => { cancelAnimationFrame(raf); tela.remove(); };
}
