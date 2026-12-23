// Palco (TV). Guarda a fila no próprio navegador, recebe os pedidos dos celulares pelo ntfy e publica o estado.
// O vídeo toca no player oficial do YouTube. O tom muda pela extensão do nerdookê (quando instalada).
import { $, $$, api, aleatorio, desenharQR, esc, gravarJSON, lerJSON, mmss, ouvir, publicar, toast, topicoPedidos } from "/js/comum.js";

const MAX_FILA = 100, MAX_POR_PESSOA = 3, SEGUNDOS_CHAMADA = 8, ORIGEM_YT = "https://www.youtube.com";

// ---------------------------------------------------------------- estado guardado no navegador da TV
const salvo = lerJSON("palco", {});
const st = {
  sala: salvo.sala || null, convite: salvo.convite || null, exp: salvo.exp || 0,
  fila: Array.isArray(salvo.fila) ? salvo.fila : [],
  agora: salvo.agora || null,
  vistos: Array.isArray(salvo.vistos) ? salvo.vistos : [],
  recusados: [],
  ultimoPedido: salvo.ultimoPedido || null,
  tons: salvo.tons || {},
  qr: salvo.qr || "nenhum",
  volume: salvo.volume ?? 100,
  historico: salvo.historico || {},
};
function guardar() {
  gravarJSON("palco", { sala: st.sala, convite: st.convite, exp: st.exp, fila: st.fila, agora: st.agora,
    vistos: st.vistos.slice(-300), ultimoPedido: st.ultimoPedido, tons: st.tons, qr: st.qr, volume: st.volume,
    historico: st.historico });
}

let ligado = false, player = null, playerPronto = null, chamando = null, contagemTimer = null;
let extensao = { ok: false, versao: "", erro: "" };
let pararDeOuvir = null;

// ---------------------------------------------------------------- admin e sala
async function iniciar() {
  let eu;
  try { eu = await api("/api/eu"); } catch { eu = { admin: false }; }
  if (!eu.admin) { location.replace("/login?volta=/palco"); return; }
  if (!eu.youtube) $("#espera-dica").textContent = "Sem chave do YouTube (YOUTUBE_API_KEY): usando só a busca gratuita.";
  await garantirSala();
  desenhar();
  conectar();
  publicarEstado(true);
}

async function garantirSala(nova = false) {
  const vence = st.exp - Date.now();
  if (!nova && st.sala && vence > 2 * 864e5) return;
  const d = await api("/api/sala", { corpo: nova || !st.sala ? {} : { sala: st.sala } });
  if (d.sala !== st.sala) { st.fila = []; st.agora = null; st.vistos = []; st.ultimoPedido = null; }
  Object.assign(st, { sala: d.sala, convite: d.convite, exp: d.exp });
  guardar();
}
const linkConvite = () => `${location.origin}/c#${st.convite}`;

function conectar() {
  pararDeOuvir?.();
  pararDeOuvir = ouvir(topicoPedidos(st.sala), receberPedido, {
    desde: st.ultimoPedido || "all",
    aoMudarConexao: (ok) => { if (!ok) toast("Sem conexão com a sala (tentando de novo)…", 3000); },
  });
}

// ---------------------------------------------------------------- pedidos dos celulares
const ehUid = (x) => typeof x === "string" && /^[a-z0-9]{8,24}$/.test(x);
const ehDono = (x) => typeof x === "string" && /^[a-z0-9]{16,40}$/.test(x);
const texto = (x, n) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "");

let ultimoOi = 0;
function receberPedido(m, id) {
  st.ultimoPedido = id;
  if (!m || typeof m !== "object") return guardar();
  if (m.tipo === "pedir") {
    const v = m.v || {};
    if (!ehUid(m.u) || !ehDono(m.dono) || !/^[A-Za-z0-9_-]{11}$/.test(v.id || "")) return guardar();
    if (st.vistos.includes(m.u)) return guardar();
    st.vistos.push(m.u);
    const nome = texto(m.n, 40) || "Sem nome";
    const recusar = (motivo) => { st.recusados = [...st.recusados.slice(-9), { u: m.u, motivo }]; };
    if (st.fila.length >= MAX_FILA) recusar("A fila está cheia.");
    else if (st.fila.filter((x) => x.dono === m.dono).length >= MAX_POR_PESSOA) recusar(`Cada celular pode ter até ${MAX_POR_PESSOA} músicas esperando.`);
    else {
      st.fila.push({ uid: m.u, dono: m.dono, nome, pedido: Date.now(),
        video: { id: v.id, titulo: texto(v.t, 150) || "Vídeo do YouTube", canal: texto(v.c, 80), dur: Number(v.d) || 0 },
        tom: Number.isInteger(m.tom) ? Math.max(-12, Math.min(12, m.tom)) : null });
    }
  } else if (m.tipo === "remover") {
    const i = st.fila.findIndex((x) => x.uid === m.u && x.dono === m.dono);
    if (i >= 0) st.fila.splice(i, 1);
    if (chamando && chamando.uid === m.u && chamando.dono === m.dono) cancelarChamada();
  } else if (m.tipo === "ctl") {
    if (!st.agora || st.agora.dono !== m.dono) return guardar();
    if (m.a === "tom") mudarTom(Math.sign(Number(m.v)) || 0);
    else if (m.a === "fim") terminar();
  } else if (m.tipo === "oi") {
    if (Date.now() - ultimoOi < 4000) return guardar();
    ultimoOi = Date.now();
  } else return guardar();
  guardar();
  desenhar();
  publicarEstado();
  verificarFila();
}

// ---------------------------------------------------------------- estado publicado (o que os celulares veem)
let pubTimer = null, pubPendente = false;
function publicarEstado(ja = false) {
  pubPendente = true;
  if (pubTimer) return;
  pubTimer = setTimeout(async () => {
    pubTimer = null;
    if (!pubPendente || !st.sala) return;
    pubPendente = false;
    const a = st.agora;
    const est = { v: 1, ts: Date.now(),
      agora: a && { u: a.uid, n: a.nome, t: a.video.titulo, d: a.video.dur, i: a.inicio, tom: tomAtual() },
      prox: chamando?.uid || null,
      fila: st.fila.map((x) => ({ u: x.uid, n: x.nome, t: x.video.titulo.slice(0, 70), d: x.video.dur })),
      total: st.fila.length, recusados: st.recusados };
    while (JSON.stringify(est).length > 3800 && est.fila.length) est.fila.pop(); // o ntfy aceita até 4 KB
    try { await publicar("e", est, { sala: st.sala }); }
    catch (e) { toast("Não deu para avisar os celulares: " + e.message, 4000); pubPendente = true; setTimeout(() => publicarEstado(), 8000); }
  }, ja ? 0 : 700);
}

// ---------------------------------------------------------------- fila e chamada
function verificarFila() {
  if (!ligado || st.agora || chamando || !st.fila.length) return;
  chamar(st.fila[0]);
}

function chamar(item) {
  chamando = item;
  $("#ch-nome").textContent = item.nome;
  $("#ch-musica").textContent = item.video.titulo;
  $("#chamada").classList.remove("escondido");
  let n = SEGUNDOS_CHAMADA;
  $("#ch-contagem").textContent = n;
  clearInterval(contagemTimer);
  contagemTimer = setInterval(() => {
    n -= 1;
    $("#ch-contagem").textContent = Math.max(n, 0);
    if (n <= 0) comecar(item);
  }, 1000);
  publicarEstado();
}

function cancelarChamada() {
  clearInterval(contagemTimer);
  chamando = null;
  $("#chamada").classList.add("escondido");
}

function comecar(item) {
  cancelarChamada();
  st.fila = st.fila.filter((x) => x.uid !== item.uid);
  st.agora = { ...item, inicio: Date.now() };
  if (item.tom === null || item.tom === undefined) st.agora.tom = st.tons[item.video.id] ?? 0;
  guardar();
  tocarVideo(item.video.id);
  desenhar();
  publicarEstado();
  mostrarFaixa(`🎤 ${item.nome} — ${item.video.titulo}`);
}

function terminar() {
  if (st.agora) {
    const h = st.historico[st.agora.video.id] || { t: st.agora.video.titulo, n: 0 };
    h.n += 1;
    st.historico[st.agora.video.id] = h;
  }
  st.agora = null;
  try { player?.stopVideo(); } catch {}
  guardar();
  desenhar();
  publicarEstado();
  setTimeout(verificarFila, 1200);
}

function pular() { // chamada: este vai para o fim da fila
  if (!chamando) return;
  const item = chamando;
  cancelarChamada();
  st.fila = [...st.fila.filter((x) => x.uid !== item.uid), item];
  guardar();
  desenhar();
  publicarEstado();
  if (st.fila.length > 1) setTimeout(verificarFila, 600);
}

// ---------------------------------------------------------------- player do YouTube
function carregarApiYT() {
  if (playerPronto) return playerPronto;
  playerPronto = new Promise((ok) => {
    window.onYouTubeIframeAPIReady = ok;
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.append(s);
  });
  return playerPronto;
}

async function tocarVideo(id) {
  await carregarApiYT();
  $("#video").classList.remove("escondido");
  if (player) { player.loadVideoById(id); return; }
  await new Promise((ok) => {
    player = new YT.Player("video-alvo", {
      videoId: id,
      playerVars: { autoplay: 1, rel: 0, playsinline: 1, iv_load_policy: 3, enablejsapi: 1, origin: location.origin },
      events: {
        onReady: () => { player.setVolume(st.volume); ok(); },
        onStateChange: (e) => {
          if (e.data === YT.PlayerState.PLAYING) { enviarTom(); pingExtensao(); }
          if (e.data === YT.PlayerState.PAUSED) mostrarBarra();
          if (e.data === YT.PlayerState.ENDED) terminar();
        },
        onError: (e) => {
          toast(e.data === 101 || e.data === 150 ? "Este vídeo não pode tocar fora do YouTube. Pulando…" : "O vídeo não abriu. Pulando…", 5000);
          terminar();
        },
      },
    });
  });
}

// ---------------------------------------------------------------- tom (extensão do nerdookê)
const tomAtual = () => (st.agora ? st.agora.tom ?? 0 : 0);
function enviarTom() {
  const f = player?.getIframe?.();
  f?.contentWindow?.postMessage({ nerdooke: 1, tipo: "tom", semitons: tomAtual() }, ORIGEM_YT);
}
function pingExtensao() {
  player?.getIframe?.()?.contentWindow?.postMessage({ nerdooke: 1, tipo: "ping" }, ORIGEM_YT);
}
function mudarTom(d) {
  if (!st.agora) return toast("O tom muda durante a música.");
  const v = Math.max(-12, Math.min(12, tomAtual() + d));
  st.agora.tom = v;
  st.tons[st.agora.video.id] = v;
  guardar();
  enviarTom();
  desenharTom();
  publicarEstado();
  if (!extensao.ok) toast("A extensão do nerdookê não respondeu: o tom não vai mudar (veja ⚙).", 4500);
  else toast(`Tom: ${v > 0 ? "+" : ""}${v}`, 1500);
}
window.addEventListener("message", (ev) => {
  if (ev.origin !== ORIGEM_YT || !ev.data || ev.data.nerdooke !== 1) return;
  if (ev.data.tipo === "extensao") {
    const novo = !extensao.ok;
    extensao = { ok: true, versao: ev.data.versao || "", erro: "" };
    if (novo) enviarTom();
  } else if (ev.data.tipo === "estado") {
    extensao.erro = ev.data.erro || "";
    if (ev.data.erro) toast(ev.data.erro, 5000);
  }
  desenharTom();
});

// ---------------------------------------------------------------- desenho
function desenhar() {
  const tocando = Boolean(st.agora);
  $("#espera").classList.toggle("escondido", tocando);
  $("#video").classList.toggle("escondido", !tocando);
  $("#n-fila").textContent = st.fila.length ? `(${st.fila.length})` : "";
  // espera
  desenharQR($("#espera-qr"), linkConvite());
  $("#espera-fila").classList.toggle("escondido", !st.fila.length);
  $("#espera-lista").innerHTML = st.fila.slice(0, 5).map((x) => `<li><b>${esc(x.nome)}</b> <span class="apagado">— ${esc(x.video.titulo)}</span></li>`).join("");
  // QR no canto, durante a música
  const q = $("#qr-canto");
  q.className = `qr-canto ${st.qr}`;
  q.classList.toggle("escondido", !tocando || st.qr === "nenhum");
  if (tocando && st.qr !== "nenhum" && !q.childElementCount) desenharQR(q, linkConvite());
  $$("#cfg-qr [data-qr]").forEach((b) => b.classList.toggle("btn-primario", b.dataset.qr === st.qr));
  // painel da fila
  $("#fila-cont").textContent = st.fila.length ? `(${st.fila.length})` : "";
  $("#fila-vazia").classList.toggle("escondido", st.fila.length > 0);
  $("#fila-agora").classList.toggle("escondido", !tocando);
  if (tocando) $("#fila-agora").innerHTML = `<small>Cantando agora</small><br><b>${esc(st.agora.nome)}</b> — ${esc(st.agora.video.titulo)}`;
  $("#fila-lista").innerHTML = st.fila.map((x, i) => `<li data-uid="${esc(x.uid)}"><span class="pos">${i + 1}</span>
    <div class="info"><b>${esc(x.nome)}</b><small>${esc(x.video.titulo)} · ${mmss(x.video.dur)}</small></div>
    <button class="mini" data-f="comecar" title="Começar agora">▶</button>
    <button class="mini" data-f="subir" title="Subir">▲</button>
    <button class="mini" data-f="descer" title="Descer">▼</button>
    <button class="mini" data-f="remover" title="Tirar da fila">✕</button></li>`).join("");
  // ajustes
  $("#cfg-validade").textContent = new Date(st.exp).toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  desenharTom();
}

function desenharTom() {
  const v = tomAtual();
  $("#tom-valor").textContent = v > 0 ? `+${v}` : String(v);
  $("#vol-valor").textContent = st.volume;
  const e = $("#ext");
  e.className = extensao.ok ? "ext-ok" : "ext-falta";
  e.title = extensao.ok ? `Extensão de tom ativa ${extensao.versao}` : "Extensão de tom não encontrada";
  $("#cfg-ext").innerHTML = extensao.ok
    ? `<span class="ext-ok">● Ativa</span> ${esc(extensao.versao)}${extensao.erro ? ` — ${esc(extensao.erro)}` : ""}`
    : `<span class="ext-falta">● Não encontrada</span> (ela responde quando um vídeo está tocando)`;
}

let faixaTimer;
function mostrarFaixa(txt) {
  $("#faixa").textContent = txt;
  $("#faixa").classList.remove("escondido");
  clearTimeout(faixaTimer);
  faixaTimer = setTimeout(() => $("#faixa").classList.add("escondido"), 6000);
}

// ---------------------------------------------------------------- controles
function playPause() {
  if (!player || !st.agora) return;
  if (player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo(); else player.playVideo();
}
function proximo() {
  if (chamando) comecar(chamando);
  else if (st.agora) terminar();
  else verificarFila();
}
function volume(d) {
  st.volume = Math.max(0, Math.min(100, st.volume + d));
  player?.setVolume?.(st.volume);
  guardar();
  desenharTom();
}
function telaCheia() {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
}
function abrirPainel(id) {
  const p = $(id), abrir = !p.classList.contains("aberta");
  $$(".lateral").forEach((x) => x.classList.remove("aberta"));
  p.classList.toggle("aberta", abrir);
}
function cicloQR() {
  const ordem = ["nenhum", "inf-dir", "inf-esq", "sup-dir", "sup-esq"];
  st.qr = ordem[(ordem.indexOf(st.qr) + 1) % ordem.length];
  $("#qr-canto").innerHTML = "";
  guardar();
  desenhar();
  toast(st.qr === "nenhum" ? "QR code escondido durante a música" : "QR code no canto durante a música", 1800);
}

$("#btn-ligar").addEventListener("click", () => {
  ligado = true;
  $("#ligar").classList.add("escondido");
  document.documentElement.requestFullscreen?.().catch(() => {});
  carregarApiYT();
  if (st.agora) tocarVideo(st.agora.video.id); // voltou no meio de uma música
  else verificarFila();
});
$("#ch-comecar").addEventListener("click", () => chamando && comecar(chamando));
$("#ch-pular").addEventListener("click", pular);
$("#b-play").addEventListener("click", playPause);
$("#b-prox").addEventListener("click", proximo);
$("#b-tom-menos").addEventListener("click", () => mudarTom(-1));
$("#b-tom-mais").addEventListener("click", () => mudarTom(1));
$("#b-vol-menos").addEventListener("click", () => volume(-10));
$("#b-vol-mais").addEventListener("click", () => volume(10));
$("#b-fila").addEventListener("click", () => abrirPainel("#painel-fila"));
$("#b-config").addEventListener("click", () => abrirPainel("#painel-config"));
$("#b-tela").addEventListener("click", telaCheia);
$("#b-ajuda").addEventListener("click", () => $("#ajuda").classList.toggle("escondido"));
$("#ajuda").addEventListener("click", () => $("#ajuda").classList.add("escondido"));
$$("[data-fechar]").forEach((b) => b.addEventListener("click", () => b.closest(".lateral").classList.remove("aberta")));
$("#cfg-qr").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-qr]");
  if (!b) return;
  st.qr = b.dataset.qr;
  $("#qr-canto").innerHTML = "";
  guardar();
  desenhar();
});
$("#cfg-copiar").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(linkConvite()); toast("Link copiado"); } catch { prompt("Link da sala:", linkConvite()); }
});
$("#cfg-nova").addEventListener("click", async () => {
  if (!confirm("Criar uma sala nova? O QR code muda, os links antigos param de funcionar e a fila atual é apagada.")) return;
  try { await garantirSala(true); cancelarChamada(); terminar(); conectar(); $("#qr-canto").innerHTML = ""; desenhar(); publicarEstado(true); toast("Sala nova criada"); }
  catch (e) { toast(e.message); }
});
$("#cfg-sair").addEventListener("click", async () => {
  await api("/api/sair", { corpo: {} }).catch(() => {});
  location.replace("/login?volta=/palco");
});
$("#fila-lista").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-f]"), li = ev.target.closest("[data-uid]");
  if (!b || !li) return;
  const i = st.fila.findIndex((x) => x.uid === li.dataset.uid);
  if (i < 0) return;
  const f = b.dataset.f;
  if (f === "comecar") { const it = st.fila[i]; if (st.agora) st.agora = null; comecar(it); return; }
  if (f === "remover") st.fila.splice(i, 1);
  if (f === "subir" && i > 0) [st.fila[i - 1], st.fila[i]] = [st.fila[i], st.fila[i - 1]];
  if (f === "descer" && i < st.fila.length - 1) [st.fila[i + 1], st.fila[i]] = [st.fila[i], st.fila[i + 1]];
  if (chamando && !st.fila.includes(chamando)) cancelarChamada();
  guardar();
  desenhar();
  publicarEstado();
});

// pedir pela TV (o admin busca e põe na fila com um nome)
let tvRes = [];
$("#tv-busca").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const q = $("#tv-q").value.trim();
  if (q.length < 2) return;
  $("#tv-res").innerHTML = `<li class="apagado">Procurando…</li>`;
  try {
    tvRes = (await api(`/api/busca?q=${encodeURIComponent(q)}&k=${$("#tv-karaoke").checked ? 1 : 0}`)).itens;
    $("#tv-res").innerHTML = tvRes.map((v, i) => `<li data-i="${i}"><div class="info"><b>${esc(v.titulo)}</b><small>${esc(v.canal)} · ${mmss(v.dur)}</small></div>
      <button class="mini" title="Pôr na fila">➕</button></li>`).join("") || `<li class="apagado">Nada encontrado.</li>`;
  } catch (e) { $("#tv-res").innerHTML = `<li class="erro">${esc(e.message)}</li>`; }
});
$("#tv-res").addEventListener("click", (ev) => {
  const li = ev.target.closest("[data-i]");
  if (!li) return;
  const v = tvRes[Number(li.dataset.i)];
  const nome = prompt("Quem vai cantar?", localStorage.getItem("nomeTV") || "");
  if (!nome) return;
  localStorage.setItem("nomeTV", nome);
  st.fila.push({ uid: aleatorio(12), dono: "tv-" + aleatorio(20), nome: nome.slice(0, 40), pedido: Date.now(),
    video: { id: v.id, titulo: v.titulo.slice(0, 150), canal: v.canal.slice(0, 80), dur: v.dur }, tom: null });
  guardar();
  desenhar();
  publicarEstado();
  verificarFila();
  toast(`"${v.titulo}" entrou na fila`);
});

// teclado
document.addEventListener("keydown", (ev) => {
  if (/INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
  if (ev.key === "Escape") { $("#ajuda").classList.add("escondido"); $$(".lateral").forEach((x) => x.classList.remove("aberta")); return; }
  const acoes = { " ": playPause, n: proximo, N: proximo, "-": () => mudarTom(-1), "+": () => mudarTom(1), "=": () => mudarTom(1),
    ArrowUp: () => volume(10), ArrowDown: () => volume(-10), f: telaCheia, F: telaCheia, c: () => abrirPainel("#painel-fila"),
    C: () => abrirPainel("#painel-fila"), q: cicloQR, Q: cicloQR, "?": () => $("#ajuda").classList.toggle("escondido") };
  const fn = acoes[ev.key];
  if (fn && !(ev.key === " " && ev.target.tagName === "BUTTON")) { ev.preventDefault(); fn(); }
});

// a barra aparece quando o mouse mexe (fora do vídeo ou na borda de cima) e com a música pausada
let barraTimer;
function mostrarBarra() {
  $("#barra").classList.remove("sumida");
  clearTimeout(barraTimer);
  barraTimer = setTimeout(function esconder() {
    const pausado = st.agora && player?.getPlayerState?.() === 2;
    if ($("#barra").matches(":hover") || pausado) barraTimer = setTimeout(esconder, 1500);
    else $("#barra").classList.add("sumida");
  }, 3000);
}
document.addEventListener("mousemove", mostrarBarra);
$("#borda-barra").addEventListener("mouseenter", mostrarBarra);
// um clique no vídeo leva o foco para dentro do player e os atalhos param: devolve o foco à página
window.addEventListener("blur", () => setTimeout(() => {
  if (document.activeElement?.tagName === "IFRAME") { document.activeElement.blur(); window.focus(); }
}, 0));

window.__palco = { st, receberPedido, publicarEstado, extensao: () => extensao }; // para testes
iniciar().catch((e) => { $("#ligar-erro").textContent = e.message; });
