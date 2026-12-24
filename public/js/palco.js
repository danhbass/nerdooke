// Palco (TV). Guarda a fila no próprio navegador, recebe os pedidos dos celulares pelo ntfy e publica o estado.
// O vídeo toca no player oficial do YouTube: direto no palco (tom original) ou na "janela do som", que o palco
// captura para mudar o tom sem instalar nada (veja tom.js).
import { $, $$, api, aleatorio, aplicarTema, desenharQR, esc, gravarJSON, lerJSON, logoVivo, mmss, ouvir, publicar, toast, topicoEstado, topicoPedidos, ultima } from "/js/comum.js";
import { abrirJanela, temSuporte, usarCaptura } from "/js/tom.js";

const MAX_FILA = 100, MAX_POR_PESSOA = 3, SEGUNDOS_CHAMADA = 8;

// Palco emprestado: o admin criou o link /palco#p=<token> para outra pessoa. Ela abre sem login, só esta sala.
const TOKEN = new URLSearchParams(location.hash.slice(1)).get("p") || "";
const EMPRESTADO = /^[A-Za-z0-9_-]{20}\.\d+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+$/.test(TOKEN);
const P = EMPRESTADO ? TOKEN : undefined; // vai no cabeçalho X-Palco
const CHAVE = EMPRESTADO ? `palco_${TOKEN.split(".")[0]}` : "palco";
window.__palcoId = aleatorio(10); // a janelinha do som usa para notar que o palco foi recarregado
const dataLonga = (ms) => new Date(ms).toLocaleString("pt-BR", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- estado guardado no navegador da TV
const salvo = lerJSON(CHAVE, {});
const st = {
  sala: salvo.sala || null, convite: salvo.convite || null, exp: salvo.exp || 0,
  fila: Array.isArray(salvo.fila) ? salvo.fila : [],
  agora: salvo.agora || null,
  vistos: Array.isArray(salvo.vistos) ? salvo.vistos : [],
  recusados: [],
  ultimoPedido: salvo.ultimoPedido || null,
  tons: salvo.tons || {},
  qr: salvo.qr || "nenhum",
  tema: salvo.tema || "noite",
  volume: salvo.volume ?? 100,
};
function guardar() {
  gravarJSON(CHAVE, { sala: st.sala, convite: st.convite, exp: st.exp, fila: st.fila, agora: st.agora,
    vistos: st.vistos.slice(-300), ultimoPedido: st.ultimoPedido, tons: st.tons, qr: st.qr, tema: st.tema, volume: st.volume });
}

let ligado = false, player = null, playerPronto = null, chamando = null, contagemTimer = null;
let tomCap = null, janela = null; // captura da janela do som (quando a mudança de tom está ligada)
let pararDeOuvir = null;

// ---------------------------------------------------------------- admin e sala
async function iniciar() {
  let eu;
  try { eu = await api("/api/eu", { palco: P }); } catch { eu = { admin: false }; }
  if (EMPRESTADO) {
    document.body.classList.add("emprestado");
    if (!eu.palco) { mostrarVencido(); return; }
    $("#boas-titulo").textContent = `🎤 ${eu.palco.nome}`;
    $("#boas-validade").textContent = `Palco emprestado · vale até ${dataLonga(eu.palco.exp)}`;
    $("#boas-validade").classList.remove("escondido");
    $("#cfg-emprestado").classList.remove("escondido");
    $("#cfg-emp-nome").textContent = eu.palco.nome;
    $("#cfg-emp-validade").textContent = dataLonga(eu.palco.exp);
  } else {
    if (!eu.admin) { location.replace("/login?volta=/palco"); return; }
    if (!eu.youtube) toast("Sem chave do YouTube (YOUTUBE_API_KEY): usando só a busca gratuita.", 6000);
    desenharEmprestados();
  }
  await garantirSala();
  desenhar(); // ouvir os pedidos e publicar a fila só depois do Começar (ligarPalco): abrir o link não rouba o palco
  // palco aberto por dias: renova o convite antes de vencer (a sala e a fila continuam; só o QR muda)
  setInterval(async () => {
    const antes = st.convite;
    try { await garantirSala(); } catch { return; }
    if (st.convite !== antes) { $("#qr-canto").innerHTML = ""; desenhar(); }
  }, 6 * 3600e3);
  // guarda onde a música está: se o palco for recarregado, ela continua dali
  setInterval(() => {
    if (st.agora && yt.estado() === 1) { st.agora.pos = Math.floor(yt.tempo()); guardar(); }
  }, 5000);
}

async function garantirSala(nova = false) {
  const vence = st.exp - Date.now();
  if (!nova && st.sala && vence > 2 * 864e5) return;
  const d = await api("/api/sala", { corpo: nova || !st.sala || EMPRESTADO ? {} : { sala: st.sala }, palco: P });
  if (d.sala !== st.sala) { st.fila = []; st.agora = null; st.vistos = []; st.ultimoPedido = null; }
  Object.assign(st, { sala: d.sala, convite: d.convite, exp: d.exp });
  guardar();
}
const linkConvite = () => `${location.origin}/c#${st.convite}`;

// ---------------------------------------------------------------- um palco por vez
// O mesmo link (ou o login do admin) aberto em outro computador: o último que começou fica com o palco e o
// outro para. Cada palco avisa no tópico de estado, com mensagem assinada, que começou; a hora que vale é a da
// assinatura (do servidor), não a do relógio de cada computador.
let dono = true, minhaPosse = 0, outraPosse = 0, pararDeVigiar = null;
function reivindicar() {
  minhaPosse = 0;
  publicar("e", { posse: window.__palcoId }, { sala: st.sala, palco: P }).catch(() => {});
}
function vigiarPosse() {
  pararDeVigiar?.();
  pararDeVigiar = ouvir(topicoEstado(st.sala), (m, _id, { t }) => {
    if (!m?.posse) return;
    if (m.posse === window.__palcoId) { minhaPosse = t; if (outraPosse > minhaPosse) perdeuPalco(); return; }
    outraPosse = Math.max(outraPosse, t);
    if (minhaPosse && t > minhaPosse) perdeuPalco();
  }, { desde: "2m" });
}
function perdeuPalco() {
  if (!dono) return;
  dono = false;
  pararDeOuvir?.(); // os pedidos passam a ir só para o outro
  cancelarChamada();
  try { yt.pausar(); } catch { /* sem player */ }
  $("#outro-palco").classList.remove("escondido");
  document.exitFullscreen?.().catch(() => {});
}
$("#btn-usar-aqui").addEventListener("click", () => {
  dono = true;
  outraPosse = 0;
  $("#outro-palco").classList.add("escondido");
  conectar();
  reivindicar();
  publicarEstado(true);
  if (st.agora) yt.tocar();
  verificarFila();
});

// Computador novo (trocou de TV): a fila vem do último estado que o outro palco publicou, e os pedidos são
// lidos só a partir dali (senão as músicas já cantadas voltariam para a fila).
let desdePedidos = null;
async function herdarFila() {
  if (st.ultimoPedido || st.fila.length || st.agora) return; // este navegador já conhece a sala
  try {
    const u = await ultima(topicoEstado(st.sala), "12h", (d) => d?.v === 1 && Number.isFinite(d.ts) && Array.isArray(d.fila));
    if (!u) return;
    desdePedidos = String(Math.floor(u.dados.ts / 1000));
    st.fila = (u.dados.fila || []).filter((x) => /^[A-Za-z0-9_-]{11}$/.test(x.i || "") && ehUid(x.u)).map((x) => ({
      uid: x.u, dono: ehDono(x.o) ? x.o : "", nome: texto(x.n, 40) || "Sem nome", pedido: Date.now(),
      video: { id: x.i, titulo: texto(x.t, 150), canal: "", dur: Number(x.d) || 0 },
      tom: Number.isInteger(x.k) ? x.k : null }));
    st.vistos = [...st.fila.map((x) => x.uid), ...(u.dados.agora?.u ? [u.dados.agora.u] : [])];
    guardar();
    desenhar();
    if (st.fila.length) toast(`Fila trazida do outro computador: ${st.fila.length} música(s).`, 5000);
  } catch { /* sem estado anterior: começa do zero */ }
}

function conectar() {
  pararDeOuvir?.();
  pararDeOuvir = ouvir(topicoPedidos(st.sala), receberPedido, {
    desde: st.ultimoPedido || desdePedidos || "all",
    aoMudarConexao: (ok) => { if (!ok) toast("Sem conexão com a sala (tentando de novo)…", 3000); },
  });
}

// ---------------------------------------------------------------- pedidos dos celulares
// Só chegam aqui mensagens com a assinatura de /api/publicar (veja abrir() em comum.js). O "dono" é a versão
// embaralhada que a função põe no lugar do código secreto do celular.
const ehUid = (x) => typeof x === "string" && /^[a-z0-9]{8,24}$/.test(x);
const ehDono = (x) => typeof x === "string" && /^[A-Za-z0-9_-]{22}$/.test(x);
const assinaturasVistas = new Set(); // a mesma mensagem reenviada ao ntfy não vale duas vezes
const texto = (x, n) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "");

let ultimoOi = 0;
function receberPedido(m, id, { t = 0, a = "" } = {}) {
  st.ultimoPedido = id;
  if (!m || typeof m !== "object" || assinaturasVistas.has(a)) return guardar();
  assinaturasVistas.add(a);
  if (assinaturasVistas.size > 500) assinaturasVistas.delete(assinaturasVistas.values().next().value);
  // tirar da fila e controlar a vez só valem na hora (10 min de folga para o relógio da TV)
  if ((m.tipo === "remover" || m.tipo === "ctl") && Math.abs(Date.now() - t) > 600e3) return guardar();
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
        video: { id: v.id, titulo: texto(v.t, 150) || "Vídeo do YouTube", canal: texto(v.c, 80), dur: Math.max(0, Math.min(7200, Math.round(Number(v.d) || 0))) },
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
  if (!dono) return; // outro computador ficou com o palco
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
      // i/o/k (vídeo, dono embaralhado, tom): para outro computador herdar a fila se trocar de TV
      fila: st.fila.map((x) => ({ u: x.uid, n: x.nome, t: x.video.titulo.slice(0, 70), d: x.video.dur, i: x.video.id, o: x.dono, k: x.tom })),
      total: st.fila.length, recusados: st.recusados, tema: st.tema };
    // o ntfy aceita até 4 KB, e a assinatura e as aspas escapadas ocupam uma parte
    while (JSON.stringify(est).length > 3000 && est.fila.length) est.fila.pop();
    try { await publicar("e", est, { sala: st.sala, palco: P }); }
    catch (e) { toast("Não deu para avisar os celulares: " + e.message, 4000); pubPendente = true; setTimeout(() => publicarEstado(), 8000); }
  }, ja ? 0 : 700);
}

// ---------------------------------------------------------------- fila e chamada
function verificarFila() {
  if (!ligado || !dono || st.agora || chamando || !st.fila.length) return;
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

// histórico (Upstash): o palco avisa que está ligado e cada música que começa. Falhar aqui não atrapalha o palco.
const registro = (acao, extra = {}) => api("/api/registro", { corpo: { acao, sala: st.sala, ...extra }, palco: P }).catch(() => {});
let vivoTimer = null;
function avisarVivo() {
  clearInterval(vivoTimer);
  const vai = () => { if (ligado && dono && st.sala) registro("vivo"); };
  vai();
  vivoTimer = setInterval(vai, 60e3);
}

function comecar(item) {
  cancelarChamada();
  registro("tocou", { id: item.video.id, titulo: item.video.titulo });
  st.fila = st.fila.filter((x) => x.uid !== item.uid);
  st.agora = { ...item, inicio: Date.now() };
  if (item.tom === null || item.tom === undefined) st.agora.tom = st.tons[item.video.id] ?? 0;
  guardar();
  tocarVideo(item.video.id);
  aplicarTom();
  desenhar();
  publicarEstado();
  mostrarFaixa(`🎤 ${item.nome} — ${item.video.titulo}`);
}

function terminar() {
  st.agora = null;
  yt.parar();
  aplicarTom();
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

// ---------------------------------------------------------------- player: direto no palco, ou na janela do som
const usaJanela = () => Boolean(tomCap?.ativo && janela && !janela.closed);
function nerd() { try { return janela && !janela.closed ? janela.nerd : null; } catch { return null; } }
async function nerdPronto() {
  for (let i = 0; i < 60; i++) { const n = nerd(); if (n) return n; await new Promise((r) => setTimeout(r, 250)); }
  throw new Error("A janela do som não respondeu.");
}

function aoEstadoYT(s) {
  document.body.classList.toggle("cantando", s === 1); // o mascote canta só com a música tocando
  if (s === 2) mostrarBarra();
  if (s === 0) terminar();
}
function aoErroYT(code) {
  toast(code === 101 || code === 150 ? "Este vídeo não pode tocar fora do YouTube. Pulando…" : "O vídeo não abriu. Pulando…", 5000);
  terminar();
}
window.__palcoYT = (tipo, valor) => { // avisos que a janela do som manda
  if (!usaJanela()) return;
  if (tipo === "estado") aoEstadoYT(valor);
  else if (tipo === "erro") aoErroYT(valor);
};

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

function trocarTela() {
  const j = usaJanela();
  $("#tela").classList.toggle("escondido", !j);
  player?.getIframe?.()?.classList.toggle("escondido", j);
}

async function tocarVideo(id, inicio = 0) {
  $("#video").classList.remove("escondido");
  trocarTela();
  if (usaJanela()) {
    try { player?.stopVideo(); } catch { /* sem player direto */ }
    try { await (await nerdPronto()).carregar(id, inicio); return; }
    catch (e) { toast(e.message, 5000); tomCap?.desligar(); return; } // tomCaiu() toca direto no palco
  }
  await carregarApiYT();
  if (player) { player.loadVideoById({ videoId: id, startSeconds: inicio }); return; }
  await new Promise((ok) => {
    player = new YT.Player("video-alvo", {
      videoId: id,
      playerVars: { autoplay: 1, rel: 0, playsinline: 1, iv_load_policy: 3, enablejsapi: 1, origin: location.origin, start: Math.floor(inicio) },
      events: {
        onReady: () => { player.setVolume(st.volume); ok(); },
        onStateChange: (e) => { if (!usaJanela()) aoEstadoYT(e.data); },
        onError: (e) => { if (!usaJanela()) aoErroYT(e.data); },
      },
    });
  });
}

const yt = {
  estado: () => (usaJanela() ? nerd()?.estado?.() ?? -1 : player?.getPlayerState?.() ?? -1),
  tempo: () => { try { return usaJanela() ? nerd()?.tempo?.() ?? 0 : player?.getCurrentTime?.() ?? 0; } catch { return 0; } },
  tocar: () => (usaJanela() ? nerd()?.tocar() : player?.playVideo()),
  pausar: () => (usaJanela() ? nerd()?.pausar() : player?.pauseVideo()),
  parar() { try { nerd()?.parar(); } catch { /* janela fechada */ } try { player?.stopVideo(); } catch { /* sem player */ } },
  volume(v) { tomCap?.setVolume(v); player?.setVolume?.(v); },
};

// ---------------------------------------------------------------- tom (captura da janela do som)
const tomAtual = () => (st.agora ? st.agora.tom ?? 0 : 0);
const aplicarTom = () => tomCap?.setTom(tomAtual());

function mudarTom(d) {
  if (!st.agora) return toast("O tom muda durante a música.");
  const v = Math.max(-12, Math.min(12, tomAtual() + d));
  st.agora.tom = v;
  st.tons[st.agora.video.id] = v;
  guardar();
  aplicarTom();
  desenharTom();
  publicarEstado();
  if (!tomCap?.ativo) toast("O tom só muda com o palco ligado em “Ligar com mudança de tom” (⚙ → Tom).", 5000);
  else toast(`Tom: ${v > 0 ? "+" : ""}${v}`, 1500);
}

// A janela do som entrega a captura dela mesma. Se já estava tocando direto no palco, continua de onde parou.
window.__palcoCaptura = async (stream, quem) => {
  if (tomCap?.ativo || ligandoTom) return; // já tem (a captura é da janelinha: não para aqui)
  ligandoTom = true;
  try { await ligarCaptura(stream, quem); } finally { ligandoTom = false; }
};
let ligandoTom = false;
async function ligarCaptura(stream, quem) {
  if (quem) janela = quem; // depois de recarregar o palco, a janelinha que já estava aberta se apresenta
  const tempo = yt.tempo();
  try { tomCap = await usarCaptura({ stream, video: $("#tela"), volume: st.volume, aoCair: tomCaiu }); }
  catch (e) { stream.getTracks().forEach((t) => t.stop()); toast(e.message, 6000); $("#ligar-erro").textContent = e.message; return; }
  aplicarTom();
  desenharTom();
  if (!ligado) {
    if (!$("#passo2").classList.contains("escondido")) { ligarPalco(); toast("✓ Som ligado! Tudo pronto: é só pôr músicas na fila.", 5000); }
    else $("#passo1-sub").innerHTML = "✓ O som com mudança de tom <b>já está ligado</b>. Clique em <b>Começar</b> para continuar de onde parou.";
    return;
  }
  toast("Mudança de tom ligada");
  if (st.agora) tocarVideo(st.agora.video.id, Math.max(0, Math.floor(tempo) - 1));
}

function tomCaiu() { // o compartilhamento parou (janela fechada ou "Parar de compartilhar")
  let tempo = 0;
  try { tempo = nerd()?.tempo?.() ?? 0; nerd()?.parar(); } catch { /* janela fechada */ }
  tomCap = null;
  trocarTela();
  desenharTom();
  if (!ligado) return;
  toast("A mudança de tom desligou. A música segue no palco, no tom original (⚙ → Tom para religar).", 7000);
  if (st.agora) tocarVideo(st.agora.video.id, Math.max(0, Math.floor(tempo) - 1));
}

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
  const m = $("#mascote-canto");
  m.className = `mascote-canto ${st.qr}`;
  m.classList.toggle("escondido", !tocando || st.qr === "nenhum");
  if (!tocando) document.body.classList.remove("cantando");
  $$("#cfg-temas [data-tema]").forEach((b) => { const a = b.dataset.tema === st.tema; b.classList.toggle("ativo", a); b.setAttribute("aria-checked", a); });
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
  $("#cfg-validade").textContent = dataLonga(st.exp);
  desenharTom();
}

function desenharTom() {
  const v = tomAtual();
  $("#tom-valor").textContent = v > 0 ? `+${v}` : String(v);
  $("#vol-valor").textContent = st.volume;
  const ok = Boolean(tomCap?.ativo), e = $("#ext");
  e.className = ok ? "ext-ok" : "ext-falta";
  e.title = ok ? "Mudança de tom ligada" : "Mudança de tom desligada (⚙ → Tom)";
  $("#cfg-ext").innerHTML = ok ? `<span class="ext-ok">● Ligada</span>`
    : temSuporte() ? `<span class="ext-falta">● Desligada</span>` : `<span class="ext-falta">● Este navegador não consegue mudar o tom</span> (use o Chrome ou o Edge do computador)`;
  $("#cfg-tom").classList.toggle("escondido", ok || !temSuporte());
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
  if (!st.agora) return;
  if (yt.estado() === 1) yt.pausar(); else yt.tocar();
}
function proximo() {
  if (chamando) comecar(chamando);
  else if (st.agora) terminar();
  else verificarFila();
}
function volume(d) {
  st.volume = Math.max(0, Math.min(100, st.volume + d));
  yt.volume(st.volume);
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

async function ligarPalco() {
  if (ligado) return;
  ligado = true;
  vigiarJanela(false);
  tomCap?.retomar();
  $("#ligar").classList.add("escondido");
  document.documentElement.requestFullscreen?.().catch(() => {}); // só funciona se veio de um clique aqui
  setTimeout(dicaTelaCheia, 600);
  vigiarPosse();
  reivindicar(); // se este link estiver aberto em outro computador, aquele para
  await herdarFila();
  conectar();
  publicarEstado(true);
  avisarVivo();
  if (!usaJanela()) carregarApiYT();
  if (st.agora) tocarVideo(st.agora.video.id, Math.max(0, (st.agora.pos || 0) - 2)); // voltou no meio de uma música
  else verificarFila();
}
// ---------------------------------------------------------------- passo a passo da entrada
function passo(n) {
  $("#passo1").classList.toggle("escondido", n !== 1);
  $("#passo2").classList.toggle("escondido", n !== 2);
  $$(".trilha li").forEach((li) => {
    const k = Number(li.dataset.trilha);
    li.classList.toggle("feito", k < n);
    li.classList.toggle("atual", k === n);
  });
  $("#ligar-erro").textContent = "";
  vigiarJanela(n === 2);
}
function mostrarVencido() {
  $("#passo1").classList.add("escondido");
  $("#passo2").classList.add("escondido");
  $(".trilha").classList.add("escondido");
  $("#passo-vencido").classList.remove("escondido");
}
// enquanto espera o clique na janelinha, diz o que está acontecendo
let vigia = null;
function vigiarJanela(ligar) {
  clearInterval(vigia);
  if (!ligar) return;
  const inicio = Date.now();
  $("#passo2-status").textContent = "Esperando você clicar na janelinha…";
  vigia = setInterval(() => {
    if (!janela || janela.closed) $("#passo2-status").textContent = "A janelinha foi fechada. Clique em “🔎 Mostrar a janelinha” para abrir de novo.";
    else if (Date.now() - inicio > 25000) $("#passo2-status").textContent = "Não achou a janelinha? Clique em “🔎 Mostrar a janelinha”: ela vem para a frente.";
  }, 1000);
}
const ERRO_POPUP = "O Chrome bloqueou a janelinha do som. Clique no ícone de janela bloqueada no fim da barra de endereço, escolha “Sempre permitir” e clique em Começar de novo.";
$("#btn-ligar").addEventListener("click", ligarPalco);
$("#btn-sem-tom").addEventListener("click", ligarPalco);
$("#btn-tom").addEventListener("click", () => {
  if (tomCap?.ativo) { ligarPalco(); return; } // o som já voltou sozinho (palco recarregado)
  if (!temSuporte()) { ligarPalco(); return; }
  janela = abrirJanela();
  if (!janela) { $("#ligar-erro").textContent = ERRO_POPUP; return; }
  passo(2);
});
$("#btn-escolher").addEventListener("click", () => {
  if (!janela || janela.closed) janela = abrirJanela();
  if (!janela) { passo(1); $("#ligar-erro").textContent = ERRO_POPUP; return; }
  janela.focus();
});
// tela cheia: o navegador só deixa depois de um clique nesta tela
function dicaTelaCheia() { $("#espera-tela-cheia").classList.toggle("escondido", !ligado || Boolean(document.fullscreenElement)); }
document.addEventListener("fullscreenchange", dicaTelaCheia);
document.addEventListener("click", (ev) => {
  tomCap?.retomar();
  if (!ligado || document.fullscreenElement || ev.target.closest("button, a, input, label, .lateral, .barra, .chamada")) return;
  document.documentElement.requestFullscreen().catch(() => {});
});
if (matchMedia("(pointer: coarse)").matches && innerWidth < 900) {
  $("#aviso-navegador").innerHTML = "📱 Este link é para o <b>computador ligado na TV</b>. No celular, leia o QR code que aparece na TV.";
  $("#aviso-navegador").classList.remove("escondido");
} else if (!temSuporte()) {
  $("#aviso-navegador").innerHTML = "Este navegador (Firefox, Safari…) não compartilha o som da aba, então <b>não muda o tom</b>. Dá para começar assim mesmo, no tom original, ou abrir este link no <b>Chrome</b> ou no <b>Edge</b> do computador.";
  $("#aviso-navegador").classList.remove("escondido");
}
passo(1);
$("#cfg-tom").addEventListener("click", () => {
  if (!janela || janela.closed) janela = abrirJanela();
  if (!janela) { toast("O Chrome bloqueou a janelinha: permita pop-ups deste site.", 6000); return; }
  janela.focus();
  toast("Na janelinha do som, clique em “🎚 Ligar o som do palco” e depois em Compartilhar.", 7000);
});
if (!temSuporte()) { $("#btn-ligar").classList.add("escondido"); $("#passo1-sub").classList.add("escondido"); }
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
aplicarTema(st.tema);
logoVivo();
$("#cfg-temas").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-tema]");
  if (!b) return;
  st.tema = aplicarTema(b.dataset.tema, true);
  guardar();
  desenhar();
  publicarEstado(); // os celulares da sala trocam junto
});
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
  try { await garantirSala(true); cancelarChamada(); terminar(); conectar(); vigiarPosse(); reivindicar(); $("#qr-canto").innerHTML = ""; desenhar(); publicarEstado(true); toast("Sala nova criada"); }
  catch (e) { toast(e.message); }
});
// ---------------------------------------------------------------- palco para outra pessoa (só admin)
let empDias = 1;
const linkDoPalco = (token) => `${location.origin}/palco#p=${token}`;
const emprestados = () => lerJSON("emprestados", []).filter((x) => x.exp > Date.now());
function mostrarLinkCriado(p) {
  const link = linkDoPalco(p.token);
  $("#emp-link").value = link;
  $("#emp-whats").href = "https://wa.me/?text=" + encodeURIComponent(`🎤 Seu palco do nerdookê "${p.nome}" está pronto! Vale até ${dataLonga(p.exp)}.\n\n`
    + `Abra este link no Chrome do computador ligado na TV e siga os passos da tela:\n${link}`);
  $("#emp-res").classList.remove("escondido");
}
function desenharEmprestados() {
  $("#emp-lista").innerHTML = emprestados().map((x, i) => `<li data-e="${i}"><div class="info"><b>${esc(x.nome)}</b>
    <small>até ${esc(dataLonga(x.exp))}</small></div><button class="mini" title="Ver o link">🔗</button></li>`).join("")
    || `<li class="apagado">Nenhum ainda.</li>`;
}
$("#emp-dias").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-dias]");
  if (!b) return;
  empDias = Number(b.dataset.dias);
  $$("#emp-dias [data-dias]").forEach((x) => x.classList.toggle("btn-primario", x === b));
});
$("#emp-criar").addEventListener("click", async () => {
  const nome = $("#emp-nome").value.trim();
  if (!nome) { $("#emp-nome").focus(); toast("Dê um nome ao palco (ex.: Aniversário da Ana)"); return; }
  $("#emp-criar").disabled = true;
  try {
    const p = await api("/api/palco", { corpo: { nome, dias: empDias } });
    gravarJSON("emprestados", [{ nome: p.nome, exp: p.exp, token: p.token }, ...emprestados()].slice(0, 20));
    mostrarLinkCriado(p);
    desenharEmprestados();
    $("#emp-nome").value = "";
  } catch (e) { toast(e.message, 5000); }
  finally { $("#emp-criar").disabled = false; }
});
$("#emp-copiar").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#emp-link").value); toast("Link do palco copiado"); } catch { $("#emp-link").select(); }
});
$("#emp-lista").addEventListener("click", (ev) => {
  const li = ev.target.closest("[data-e]");
  if (li) mostrarLinkCriado(emprestados()[Number(li.dataset.e)]);
});

// ---------------------------------------------------------------- histórico e estatísticas (só admin)
const quando = (ms) => ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
function situacaoPalco(p) {
  if (p.aoVivo) return `<span class="est-selo vivo">🟢 ligado agora</span>`;
  if (p.vencido) return `<span class="est-selo">vencido</span>`;
  if (!p.aberto) return `<span class="est-selo">ainda não aberto</span>`;
  return `<span class="est-selo">parado · visto ${esc(quando(p.visto))}</span>`;
}
async function abrirEstatisticas() {
  $("#estat").classList.remove("escondido");
  const c = $("#est-corpo");
  c.innerHTML = `<p class="apagado">Carregando…</p>`;
  let d;
  try { d = await api("/api/estatisticas"); } catch (e) { c.innerHTML = `<p>${esc(e.message)}</p>`; return; }
  if (!d.ativo) {
    c.innerHTML = `<p>O histórico ainda não está ligado. Falta conectar o <b>Upstash Redis</b> (grátis) ao projeto na Vercel:
      <b>Storage → Create Database → Upstash for Redis</b>, ligue ao projeto <b>nerdooke</b> e faça um novo deploy.
      Veja o passo a passo no LEIAME.</p>`;
    return;
  }
  const vivos = d.palcos.filter((p) => p.aoVivo).length;
  const tocadas = d.palcos.reduce((s, p) => s + p.musicas, 0);
  c.innerHTML = `<div class="est-numeros"><div><b>${d.palcos.length}</b><small>palcos</small></div>
      <div><b>${vivos}</b><small>ligados agora</small></div><div><b>${tocadas}</b><small>músicas tocadas</small></div>
      <div><b>${d.diferentes}</b><small>músicas diferentes</small></div></div>
    <h3>Palcos</h3>
    <ul class="est-palcos">${d.palcos.map((p) => `<li><details data-sala="${esc(p.sala)}"><summary>
        <b>${esc(p.nome || "(sem nome)")}</b> <small class="apagado">${p.tipo === "admin" ? "seu palco" : "emprestado"} · criado ${esc(quando(p.criado))}${p.exp ? ` · vale até ${esc(quando(p.exp))}` : ""}</small>
        ${situacaoPalco(p)} <span class="est-selo">${p.musicas} música${p.musicas === 1 ? "" : "s"}</span></summary>
        ${p.top.length ? `<p class="apagado" style="margin:6px 0">Mais tocadas: ${p.top.map((m) => `${esc(m.t)} (${m.n})`).join(" · ")}</p>` : ""}
        <ol class="est-tocadas"><li class="apagado">Carregando…</li></ol></details></li>`).join("") || `<li class="apagado">Nenhum palco ainda.</li>`}</ul>
    <h3>Mais tocadas em todos os palcos</h3>
    <ol class="est-top">${d.top.map((m) => `<li>${esc(m.t)} <small class="apagado">${m.n}×</small></li>`).join("") || `<li class="apagado">Nenhuma ainda.</li>`}</ol>`;
}
$("#est-abrir").addEventListener("click", abrirEstatisticas);
$("#est-atualizar").addEventListener("click", abrirEstatisticas);
$("#est-fechar").addEventListener("click", () => $("#estat").classList.add("escondido"));
$("#est-corpo").addEventListener("toggle", async (ev) => { // abriu um palco: carrega as músicas que ele tocou
  const det = ev.target;
  if (!det.open || det.dataset.carregado) return;
  det.dataset.carregado = "1";
  const ol = det.querySelector(".est-tocadas");
  try {
    const { tocadas } = await api(`/api/estatisticas?sala=${encodeURIComponent(det.dataset.sala)}`);
    ol.innerHTML = tocadas.map((x) => `<li>${esc(x.t)} <small class="apagado">${esc(quando(x.q))}</small></li>`).join("")
      || `<li class="apagado">Nenhuma música tocada ainda.</li>`;
  } catch (e) { ol.innerHTML = `<li>${esc(e.message)}</li>`; }
}, true);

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
    tvRes = (await api(`/api/busca?q=${encodeURIComponent(q)}&k=${$("#tv-karaoke").checked ? 1 : 0}`, { palco: P })).itens;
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
  $("#tv-q").value = ""; // pedido feito: a busca volta limpa para o próximo
  $("#tv-res").innerHTML = "";
  tvRes = [];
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
    const pausado = st.agora && yt.estado() === 2;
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

window.__palco = { st, receberPedido, publicarEstado, tom: () => Boolean(tomCap?.ativo), yt }; // para testes
iniciar().catch((e) => { $("#ligar-erro").textContent = e.message; });
