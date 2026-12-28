// Controle pelo celular: escolher música, entrar na fila e comandar a TV.
import { WEB, cabecalhos, tocarTrecho } from "./web.js";
import { comTodas, procurador, montarLista, ordemDe, guardarOrdem } from "./sugestoes.js";
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const mmss = (s) => (!isFinite(s) || s < 0 ? "0:00" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`);
// código secreto deste celular: só ele controla a música quando chega a vez de quem ele pôs na fila
let dono = localStorage.getItem("dono");
if (!dono || !/^[A-Za-z0-9_-]{16,64}$/.test(dono)) {
  const b = new Uint8Array(18); crypto.getRandomValues(b);
  dono = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  localStorage.setItem("dono", dono);
}
// com tempo limite: no Wi-Fi trocando de antena, um pedido preso parava tudo por minutos
const api = async (url, corpo, ms = 10000) => {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, corpo !== undefined
      ? { method: "POST", headers: { "Content-Type": "application/json", "X-Dono": dono, ...cabecalhos() }, body: JSON.stringify(corpo), signal: ctl.signal }
      : { headers: { "X-Dono": dono, ...cabecalhos() }, signal: ctl.signal });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.erro || `erro ${r.status}`);
    return d;
  } catch (e) {
    throw e.name === "AbortError" ? new Error("A TV demorou a responder. Tente de novo.") : e;
  } finally { clearTimeout(t); }
};
const SEM_TRECHO = WEB ? "Vídeo de karaokê do YouTube: toca direto na TV, no tom do vídeo."
  : "Sem o download do YouTube ligado no computador, não dá para ouvir um trecho nem mudar o tom.";
let toastTimer;
function toast(msg, ms = 3000) {
  $("#toast").textContent = msg;
  $("#toast").classList.add("visivel");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("visivel"), ms);
}

// ---------------------------------------------------------------- nome
const meus = new Set((() => { try { const v = JSON.parse(localStorage.getItem("meus")); return Array.isArray(v) ? v : []; } catch { return []; } })()); // itens da fila que eu pus
const meuNome = () => localStorage.getItem("nome") || "";

// ---------------------------------------------------------------- busca
let catalogo = [], resultadosYT = [], podeBaixar = false;
let timer = null, seq = 0, catalogoEm = 0; // a busca do YouTube traz a gravação original (a voz sai no Demucs)

const soLetras = (s) => s.replace(/[^\p{L}\p{N} ]/gu, "");
async function carregarCatalogo() {
  catalogoEm = Date.now();
  const novo = await api("/api/catalogo", undefined, 30000).catch(() => null);
  if (novo) {
    // normaliza uma vez só: refazer isso na letra de 1.500 músicas a cada tecla travava celular simples
    for (const m of novo) { m._alvo = norm(`${m.titulo} ${m.artista}`); m._letra = soLetras(norm(m.trecho)); delete m.trecho; }
    catalogo = novo;
  }
  if (sug) renderSug();
}

function filtrar(q) {
  q = norm(q).trim();
  const termos = q.split(/\s+/), trecho = soLetras(q);
  return catalogo.filter((m) => termos.every((t) => m._alvo.includes(t))
    || (termos.length >= 2 && m._letra.includes(trecho))).slice(0, 30);
}

// uma lista só: o que já está baixado e o YouTube, sem diferença para quem escolhe
function linha(tipo, id, capa, titulo, sub, dur, karaoke) {
  return `<li class="item" data-tipo="${tipo}" data-id="${esc(id)}">${capa}
    <div class="info"><div class="t">${esc(titulo)}</div><div class="a">${karaoke === "letra" ? `<span class="selo k">letra bate ✓</span> ` : karaoke === true ? `<span class="selo k">karaokê</span> ` : ""}${esc(sub || "")}${dur ? " • " + mmss(dur) : ""}</div></div>
    <button class="btn btn-primario">Escolher</button></li>`;
}
function renderResultados() {
  const q = $("#busca").value.trim();
  const locais = q ? filtrar(q) : [];
  const vistos = new Set(locais.map((m) => m.id));
  const html = locais.map((m) => linha("m", m.id, "", m.titulo, m.artista, m.duracao, m.instrumental && !m.instr_separado));
  for (const v of resultadosYT) {
    const m = v.no_catalogo && catalogo.find((x) => x.id === v.no_catalogo);
    const capa = `<img src="${esc(v.miniatura)}" alt="" loading="lazy">`;
    if (m) { if (!vistos.has(m.id)) { vistos.add(m.id); html.push(linha("m", m.id, capa, m.titulo, m.artista, m.duracao, v.letra_bate ? "letra" : m.instrumental && !m.instr_separado)); } continue; }
    html.push(linha("y", v.id, capa, v.titulo, v.canal, v.duracao, v.letra_bate ? "letra" : false));
  }
  $("#lista-res").innerHTML = html.join("");
  $("#btn-buscar-yt").classList.toggle("escondido", !q || ytBuscado === q);
}

// O YouTube só é procurado sozinho quando nada do catálogo aparece; senão, pelo botão "Buscar no YouTube"
let ytBuscado = "";
function agendarBuscaYT() {
  clearTimeout(timer);
  const q = $("#busca").value.trim();
  if (q.length < 3 || filtrar(q).length) {
    resultadosYT = []; ytBuscado = ""; ++seq;
    $("#yt-aviso").classList.add("escondido");
    renderResultados();
    return;
  }
  timer = setTimeout(buscarYT, 700);
}
$("#btn-buscar-yt").addEventListener("click", () => buscarYT());

async function buscarYT() {
  const termo = $("#busca").value.trim();
  if (!termo) { resultadosYT = []; renderResultados(); return; }
  const minha = ++seq;
  ytBuscado = termo;
  $("#btn-buscar-yt").classList.add("escondido");
  $("#yt-aviso").textContent = "Procurando no YouTube…";
  $("#yt-aviso").classList.remove("escondido");
  try {
    const res = await api(`/api/youtube/busca?q=${encodeURIComponent(termo)}&original=1`);
    if (minha !== seq) return;
    resultadosYT = res;
    $("#yt-aviso").classList.toggle("escondido", res.length > 0);
    $("#yt-aviso").textContent = "Nada encontrado no YouTube.";
    renderResultados();
  } catch (e) {
    if (minha !== seq) return;
    ytBuscado = "";
    renderResultados();
    $("#yt-aviso").textContent = e.message;
  }
}

// ---------------------------------------------------------------- vistas: escolher música / ver a fila
let vista = "escolher";
function mostrarVista(v) {
  vista = v;
  document.querySelectorAll("#vistas button").forEach((b) => b.classList.toggle("ativo", b.dataset.vista === v));
  const q = $("#busca").value.trim();
  $("#sec-fila").classList.toggle("escondido", v !== "fila");
  $("#resultados").classList.toggle("escondido", v !== "escolher" || !q);
  $("#sugestoes").classList.toggle("escondido", v !== "escolher" || !!q);
}
$("#vistas").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-vista]");
  if (!b) return;
  if (b.dataset.vista === "escolher") limparBusca(); // tocar em "Escolher música" de novo começa do zero
  mostrarVista(b.dataset.vista);
  window.scrollTo({ top: 0, behavior: "smooth" });
});
// Busca limpa: ao voltar para "Escolher música", depois de entrar na fila e ao tocar numa tag de sugestões
function limparBusca() {
  $("#busca").value = "";
  resultadosYT = []; ytBuscado = ""; ++seq;
  atualizarLimpar();
  mostrarVista(vista);
}

$("#busca").addEventListener("input", () => {
  if (vista !== "escolher") mostrarVista("escolher");
  const q = $("#busca").value.trim();
  $("#resultados").classList.toggle("escondido", !q);
  $("#sugestoes").classList.toggle("escondido", !!q);
  renderResultados();
  agendarBuscaYT();
});
$("#busca").addEventListener("focus", () => { if (Date.now() - catalogoEm > 30000) carregarCatalogo(); });
// botão ✕ para limpar a busca e voltar às sugestões
function atualizarLimpar() { $("#limpar-busca").classList.toggle("escondido", !$("#busca").value); }
$("#busca").addEventListener("input", atualizarLimpar);
$("#limpar-busca").addEventListener("click", () => {
  limparBusca();
  mostrarVista("escolher");
  $("#busca").focus();
});
// Enter no teclado do celular fecha o teclado para ver os resultados
$("#busca").addEventListener("keydown", (ev) => { if (ev.key === "Enter") $("#busca").blur(); });

async function porNaFila(corpo) {
  const nome = meuNome().trim();
  if (!nome) {
    toast("Escreva seu nome primeiro");
    if ($("#previa").open) $("#pv-nome").focus();
    return false;
  }
  try {
    const r = await api("/api/fila/adicionar", { nome, ...corpo });
    meus.add(r.item.uid);
    localStorage.setItem("meus", JSON.stringify([...meus].slice(-50)));
    toast(`Você é o número ${r.posicao} da fila${r.item.estado === "baixando" ? " (baixando a música)" : ""}`);
    limparBusca();
    mostrarVista("fila");
    atualizar();
    return true;
  } catch (e) { toast(e.message, 5000); return false; }
}
$("#lista-res").addEventListener("click", (ev) => {
  const li = ev.target.closest(".item");
  if (!li) return;
  if (li.dataset.tipo === "m") { const m = catalogo.find((x) => x.id === li.dataset.id); if (m) abrirPrevia({ musica: m }); }
  else { const v = resultadosYT.find((x) => x.id === li.dataset.id); if (v) abrirPrevia({ yt: v }); }
});

// ---------------------------------------------------------------- prévia: letra, trecho e tom
let pv = null, seqTrecho = 0;
async function abrirPrevia(alvo) {
  pararTrecho();
  const meu = pv = { ...alvo, dados: null, tom: alvo.musica ? alvo.musica.tom || 0 : 0, parte: null };
  let semTrecho = !!(alvo.yt && !podeBaixar);
  $("#pv-titulo").textContent = alvo.musica ? alvo.musica.titulo : alvo.yt.titulo;
  $("#pv-artista").textContent = alvo.musica ? alvo.musica.artista : alvo.yt.canal;
  $("#pv-outras").classList.toggle("escondido", !alvo.musica);
  $("#pv-letra").innerHTML = `<p class="vazio">Procurando a letra…</p>`;
  $("#pv-bloco-tom").classList.toggle("escondido", semTrecho);
  $("#pv-ouvir-inicio").disabled = $("#pv-ouvir-refrao").disabled = true;
  $("#pv-ouvir-refrao").classList.remove("escondido");
  $("#pv-aviso").textContent = semTrecho ? SEM_TRECHO : "";
  mostrarTom();
  $("#pv-nome").value = meuNome();
  $("#previa").showModal();
  try {
    const d = await api(alvo.musica ? `/api/previa/${alvo.musica.id}`
      : `/api/previa-yt?id=${alvo.yt.id}&titulo=${encodeURIComponent(alvo.yt.titulo)}&canal=${encodeURIComponent(alvo.yt.canal || "")}&duracao=${alvo.yt.duracao || 0}`);
    if (pv !== meu) return;
    pv.dados = d;
    if (alvo.musica && !pv.tomMexido) pv.tom = d.tom || 0; // não desfaz o tom escolhido enquanto carregava
    if (alvo.yt && d.trecho_possivel != null && semTrecho === d.trecho_possivel) { // o computador mudou o download
      semTrecho = !d.trecho_possivel;
      $("#pv-bloco-tom").classList.toggle("escondido", semTrecho);
      $("#pv-aviso").textContent = semTrecho ? SEM_TRECHO : "";
    }
    mostrarTom();
  } catch (e) { if (pv === meu) $("#pv-letra").innerHTML = `<p class="vazio">${esc(e.message)}</p>`; return; }
  const d = pv.dados;
  if (d.linhas.length) {
    let html = d.aproximada ? `<p class="vazio">Letra achada pelo título do vídeo: pode ser de outra versão.</p>` : "";
    d.linhas.forEach((l, i) => {
      if (i > 0 && l.t - d.linhas[i - 1].t > 7.5) html += "<p>&nbsp;</p>";
      const refs = d.refroes || (d.refrao_idx == null ? [] : [[d.refrao_idx, d.refrao_n ?? 4]]);
      if (refs.some(([r]) => r === i)) html += `<span class="rotulo-refrao">Refrão</span>`;
      const ref = refs.some(([r, n]) => i >= r && i < r + n);
      html += `<p data-i="${i}" class="${ref ? "refrao" : ""}">${esc(l.texto)}</p>`;
    });
    $("#pv-letra").innerHTML = html;
  } else $("#pv-letra").innerHTML = d.simples ? esc(d.simples) : `<p class="vazio">Não achei a letra desta música.</p>`;
  mostrarTom();
  if (!semTrecho) {
    $("#pv-ouvir-inicio").disabled = false;
    $("#pv-ouvir-inicio").textContent = d.inicio != null ? "▶ Início da letra" : "▶ Começo";
    const temRefrao = d.refrao != null && (d.refrao_manual || d.refrao - (d.inicio ?? 0) >= 3);
    $("#pv-ouvir-refrao").disabled = !temRefrao;
    $("#pv-ouvir-refrao").classList.toggle("escondido", !temRefrao);
    if (alvo.yt) $("#pv-aviso").textContent = "O trecho vem do YouTube e leva uns 10 segundos para chegar.";
  }
}

// ---- nome do tom: "Sol maior (G)"; com o tom mudado, o tom novo e quantos meios-tons
const NOTAS = ["Dó", "Dó♯", "Ré", "Mi♭", "Mi", "Fá", "Fá♯", "Sol", "Lá♭", "Lá", "Si♭", "Si"];
const CIFRAS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function nomeTom(ton, desloc = 0) {
  if (!ton) return null;
  const k = (((ton.tonica + desloc) % 12) + 12) % 12;
  return { nome: `${NOTAS[k]} ${ton.modo}`, cifra: CIFRAS[k] + (ton.modo === "menor" ? "m" : "") };
}
function textoMeiosTons(n) {
  if (!n) return "tom original";
  const a = Math.abs(n);
  return `${n > 0 ? "+" : "−"}${a} ${a === 1 ? "meio-tom" : "meios-tons"} (${n > 0 ? "mais agudo" : "mais grave"})`;
}
// preenche o bloco do tom da prévia (mesmo desenho na TV e no celular)
function desenharTom(pv) {
  const n = pv ? pv.tom : 0;
  const ton = pv?.dados?.tonalidade;
  const agora = nomeTom(ton, n), orig = nomeTom(ton, 0);
  // TOM: D  − +   (a cifra; sem tom detectado, os meios-tons: "0", "+2", "−1")
  document.getElementById("pv-tom-cifra").textContent = agora ? agora.cifra : (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
  document.getElementById("pv-tom").textContent = agora ? `${agora.nome} ·` : "";
  document.getElementById("pv-tom-sub").textContent = agora
    ? (n ? `${textoMeiosTons(n)} · original: ${orig.nome} (${orig.cifra})` : "tom original da música")
    : textoMeiosTons(n);
  document.getElementById("pv-tom-original").classList.toggle("escondido", !n);
}
function mostrarTom() { desenharTom(pv); }
function pararTrecho() {
  $("#pv-audio").pause();
  if (pv) pv.parte = null;
  document.querySelectorAll(".pv-ouvir .btn").forEach((b) => b.classList.remove("tocando"));
  document.querySelectorAll("#pv-letra .tocando-agora").forEach((x) => x.classList.remove("tocando-agora"));
}
// refrão escolhido no Admin: até o fim da última linha (de 5 a 30 s); achado sozinho: 20 s
function duracaoRefrao(ini) {
  const { refrao_manual, refrao_idx: idx, refrao_n: n, linhas: L } = pv.dados;
  if (!refrao_manual) return 20;
  const fim = Math.min(L[idx + n]?.t ?? Infinity, L[idx + n - 1].t + 8) + 1;
  return Math.max(5, Math.min(30, Math.round((fim - ini) * 10) / 10));
}
async function ouvirTrecho(parte) {
  if (!pv?.dados) return;
  if (pv.parte === parte) return pararTrecho();
  pararTrecho();
  const d = pv.dados, a = $("#pv-audio");
  const t = parte === "refrao" ? d.refrao : d.inicio ?? 0;
  const ini = Math.max(0, Math.round((t - 1.2) * 10) / 10), dur = parte === "refrao" ? duracaoRefrao(ini) : 15;
  pv.parte = parte;
  pv.ini = ini;
  const vez = ++seqTrecho;
  $(parte === "refrao" ? "#pv-ouvir-refrao" : "#pv-ouvir-inicio").classList.add("tocando");
  const base = pv.yt ? "O trecho vem do YouTube e leva uns 10 segundos para chegar." : "";
  $("#pv-aviso").textContent = pv.yt ? "Buscando o trecho no YouTube…" : "Carregando…";
  if (!WEB) a.src = pv.musica ? `/api/trecho/${pv.musica.id}?ini=${ini}&dur=${dur}&tom=${pv.tom}`
    : `/api/trecho-yt?id=${pv.yt.id}&ini=${ini}&dur=${dur}&tom=${pv.tom}`;
  try {
    if (WEB) await tocarTrecho(a, pv.musica.id, parte, pv.tom, () => vez === seqTrecho && !!pv?.parte);
    else await a.play();
    if (vez === seqTrecho) $("#pv-aviso").textContent = base;
  } catch (e) {
    if (vez === seqTrecho && e.name !== "AbortError") { $("#pv-aviso").textContent = "Não consegui tocar o trecho."; pararTrecho(); }
  }
}
$("#pv-audio").addEventListener("ended", pararTrecho);
$("#pv-audio").addEventListener("error", () => { if (pv?.parte) { $("#pv-aviso").textContent = "Não consegui buscar o trecho."; pararTrecho(); } });
$("#pv-audio").addEventListener("timeupdate", () => {
  if (!pv?.dados?.linhas.length || pv.parte == null) return;
  const pos = pv.ini + $("#pv-audio").currentTime;
  let k = -1;
  pv.dados.linhas.forEach((l, i) => { if (l.t <= pos) k = i; });
  document.querySelectorAll("#pv-letra p[data-i]").forEach((p) => {
    const on = Number(p.dataset.i) === k;
    if (on && !p.classList.contains("tocando-agora")) p.scrollIntoView({ block: "center", behavior: "smooth" });
    p.classList.toggle("tocando-agora", on);
  });
});
$("#pv-ouvir-inicio").addEventListener("click", () => ouvirTrecho("inicio"));
$("#pv-ouvir-refrao").addEventListener("click", () => ouvirTrecho("refrao"));
function mudarTom(dt) {
  if (!pv) return;
  pv.tomMexido = true;
  pv.tom = Math.max(-12, Math.min(12, pv.tom + dt));
  mostrarTom();
  if (pv.parte) { const p = pv.parte; pv.parte = null; ouvirTrecho(p); }
}
$("#pv-tom-menos").addEventListener("click", () => mudarTom(-1));
$("#pv-tom-mais").addEventListener("click", () => mudarTom(1));
$("#pv-tom-original").addEventListener("click", () => pv && mudarTom(-pv.tom));
// música do catálogo: procurar outras gravações dela no YouTube (fecha a prévia e mostra os resultados)
$("#pv-outras").addEventListener("click", () => {
  if (!pv?.musica) return;
  const m = pv.musica;
  $("#previa").close();
  $("#busca").value = `${m.titulo} ${(m.artista || "").replace(/\s*&\s*/g, " ")}`.trim();
  mostrarVista("escolher");
  atualizarLimpar();
  $("#resultados").classList.remove("escondido");
  $("#sugestoes").classList.add("escondido");
  renderResultados();
  buscarYT();
  window.scrollTo({ top: 0, behavior: "smooth" });
});
$("#pv-fechar").addEventListener("click", () => $("#previa").close());
$("#previa").addEventListener("close", pararTrecho);
$("#pv-nome").addEventListener("input", () => localStorage.setItem("nome", $("#pv-nome").value.trim()));
$("#pv-fila").addEventListener("click", async (ev) => {
  if (!pv || ev.currentTarget.disabled) return;
  if (!$("#pv-nome").value.trim()) { toast("Escreva seu nome"); return $("#pv-nome").focus(); }
  const { musica, yt, tom } = pv;
  const corpo = musica ? { musica: musica.id, tom } : { youtube: { id: yt.id, titulo: yt.titulo, canal: yt.canal }, ...(podeBaixar ? { tom } : {}) };
  const b = ev.currentTarget;
  b.disabled = true; // dois toques rápidos não põem a pessoa duas vezes na fila
  try { if (await porNaFila(corpo)) $("#previa").close(); } finally { b.disabled = false; }
});

// ---------------------------------------------------------------- fila e tocando agora
let atualizando = false, filaHtml = "";
let conviteVencido = 0;
async function atualizar() {
  if (atualizando || document.hidden || Date.now() < conviteVencido) return;
  atualizando = true;
  let r;
  try { r = await api("/api/fila"); } catch (e) {
    if (WEB && /QR code/.test(e.message)) { toast(e.message, 6000); conviteVencido = Date.now() + 60000; } // só avisa de novo daqui a 1 minuto
    return;
  } finally { atualizando = false; }
  podeBaixar = r.pode_baixar;
  temaCelular(r.tema);
  const a = r.agora || {};
  const temAlgo = a.tela === "palco" || a.tela === "youtube";
  $("#agora").classList.toggle("escondido", !temAlgo);
  if (temAlgo) {
    $("#agora-titulo").textContent = a.titulo || "";
    $("#agora-sub").textContent = [a.cantor ? "🎤 " + a.cantor : "", a.artista, a.tela === "palco" ? `${mmss(a.tempo)} / ${mmss(a.duracao)}` : "no YouTube",
      a.nota != null ? `nota ${a.nota}` : ""].filter(Boolean).join(" • ");
    $("#agora-barra").style.width = a.duracao ? `${Math.min(100, (a.tempo / a.duracao) * 100)}%` : "0";
  }
  mostrarMinhaVez(r.minha_vez, a);
  $("#cont-fila").textContent = r.fila.length ? `(${r.fila.length})` : "";
  $("#vista-fila-cont").textContent = r.fila.length;
  $("#vista-fila-cont").classList.toggle("escondido", !r.fila.length);
  $("#fila-vazia").classList.toggle("escondido", r.fila.length > 0);
  // cada um só tira o que pôs (o servidor confere); mudar a ordem é no computador
  avisarProximo(r.fila, r.minha_vez, a);
  let espera = a.tela === "palco" && a.duracao ? Math.max(0, a.duracao - (a.tempo || 0)) : 0;
  const html = r.fila.map((it, i) => {
    const quando = i === 0 && !espera ? "" : ` • em ~${Math.max(1, Math.round(espera / 60))} min`;
    espera += (catalogo.find((m) => m.id === it.musica)?.duracao || 240) + 20;
    return `
    <li class="item ${meus.has(it.uid) ? "meu" : ""}"><span class="pos">${i + 1}</span>
      <div class="info"><div class="t">${esc(it.nome)}</div><div class="a">${esc(it.titulo)}${it.artista ? " — " + esc(it.artista) : ""}${esc(quando)}</div>
      ${it.estado === "erro" && it.erro ? `<div class="a erro">${esc(it.erro)}</div>` : ""}</div>
      ${it.estado === "baixando" ? `<span class="selo">baixando</span>` : it.estado === "erro" ? `<span class="selo">falhou</span>` : ""}
      ${meus.has(it.uid) ? `<button class="btn" data-tirar="${esc(it.uid)}" title="Tirar da fila" aria-label="Tirar da fila">✕</button>` : ""}</li>`;
  }).join("");
  if (html !== filaHtml) $("#fila").innerHTML = filaHtml = html; // não redesenha à toa (o dedo pode estar num botão)
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) atualizar(); });
$("#fila").addEventListener("click", async (ev) => {
  const t = ev.target.closest("[data-tirar]");
  if (!t) return;
  try { await api("/api/fila/remover", { uid: t.dataset.tirar }); } catch (e) { toast(e.message); }
  atualizar();
});
// ---------------------------------------------------------------- "você é o próximo"
let avisadoProximo = null;
function avisarProximo(lista, minhaVez, a) {
  const prox = lista.find((x) => x.estado === "pronta");
  const meu = !minhaVez && prox && meus.has(prox.uid) && (a.tela === "palco" || a.tela === "youtube") ? prox : null;
  $("#proximo").classList.toggle("escondido", !meu);
  if (!meu) return;
  const falta = a.tela === "palco" && a.duracao ? Math.max(0, a.duracao - (a.tempo || 0)) : 0;
  $("#proximo-musica").textContent = `${meu.titulo}${falta ? ` • daqui a ~${Math.max(1, Math.round(falta / 60))} min` : ""}`;
  if (avisadoProximo !== meu.uid) { // vibra uma vez só
    avisadoProximo = meu.uid;
    navigator.vibrate?.(150);
  }
}

// ---------------------------------------------------------------- é a sua vez: o celular vira controle remoto
let eraMinhaVez = false, arrastandoGuia = false, guiaMexida = 0;
// barra da voz-guia: o número muda enquanto arrasta; o palco recebe quando o cantor solta
$("#vez-guia-barra").addEventListener("input", (ev) => {
  arrastandoGuia = true;
  $("#vez-guia-vol").textContent = `${ev.target.value}%`;
});
$("#vez-guia-barra").addEventListener("change", async (ev) => {
  arrastandoGuia = false;
  guiaMexida = Date.now();
  try { await api("/api/vez/comando", { acao: "guia-vol", valor: Number(ev.target.value) }); } catch (e) { toast(e.message); }
});
let ultimoAgora = {};
function mostrarMinhaVez(minha, a) {
  ultimoAgora = a;
  $("#minha-vez").classList.toggle("escondido", !minha);
  $("#agora").classList.toggle("escondido", !!minha || !(a.tela === "palco" || a.tela === "youtube"));
  if (minha && !eraMinhaVez) {
    navigator.vibrate?.([200, 100, 200]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  eraMinhaVez = !!minha;
  if (!minha) return;
  $("#vez-nome").textContent = a.cantor ? `, ${a.cantor}` : "";
  $("#vez-musica").textContent = [a.titulo, a.artista].filter(Boolean).join(" — ");
  // "E (+2)" como na prévia; sem tom detectado, só os meios-tons
  const n = a.tom ?? 0, meios = n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
  const daVez = catalogo.find((x) => x.id === a.musica);
  if (a.musica && !daVez && Date.now() - catalogoEm > 10000) carregarCatalogo(); // música nova: busca a tonalidade
  const cifra = nomeTom(daVez?.tonalidade, n)?.cifra;
  $("#vez-tom").textContent = cifra ? `${cifra} (${n ? meios : "original"})` : meios;
  $("#vez-letra").textContent = `${a.tamanho_letra ?? 100}%`;
  $("#vez-guia-linha").classList.toggle("escondido", !a.guia_ok);
  $("#vez-guia").textContent = a.guia ? "Ligada" : "Desligada";
  $("#vez-guia").classList.toggle("ligado", !!a.guia);
  $("#vez-niveis").classList.toggle("escondido", !a.guia);
  if (!arrastandoGuia && Date.now() - guiaMexida > 3000) { // não briga com o dedo do cantor
    $("#vez-guia-barra").value = a.guia_vol ?? 35;
    $("#vez-guia-vol").textContent = `${a.guia_vol ?? 35}%`;
  }
}
$("#minha-vez").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-v]");
  if (!b) return;
  const corpo = { acao: b.dataset.v };
  if (corpo.acao === "terminar" && !confirm("Terminar a sua vez agora?")) return;
  try {
    await api("/api/vez/comando", corpo);
    // mostra a mudança na hora (a TV confirma logo depois): sem isso o cantor tocava de novo achando que não foi
    const a = { ...ultimoAgora }, mudar = { "tom+": () => (a.tom = (a.tom ?? 0) + 1), "tom-": () => (a.tom = (a.tom ?? 0) - 1),
      "letra+": () => (a.tamanho_letra = Math.min(200, (a.tamanho_letra ?? 100) + 10)),
      "letra-": () => (a.tamanho_letra = Math.max(60, (a.tamanho_letra ?? 100) - 10)), guia: () => (a.guia = !a.guia) };
    if (mudar[corpo.acao]) { mudar[corpo.acao](); mostrarMinhaVez(true, a); }
    setTimeout(atualizar, 900);
  } catch (e) { toast(e.message); }
});

// ---------------------------------------------------------------- sugestões
let sug = null, sugCat = 0, sugVista = []; // sugVista: as músicas da tag, na ordem da tela

function renderSug() {
  if (!sug) return;
  sug = comTodas(sug, catalogo);
  if (!sug.categorias[sugCat]) sugCat = 0; // a tag deixou de existir
  $("#sug-cat").innerHTML = sug.categorias.map((c, i) => `<button data-i="${i}" class="${i === sugCat ? "ativo" : ""}">${esc(c.nome)}</button>`).join("");
  const cat = sug.categorias[sugCat], ordem = ordemDe(cat);
  const { baixadas, novas } = montarLista(sug.categorias, cat, catalogo, sug.vezes, ordem);
  sugVista = [...baixadas, ...novas];
  const elevador = !!cat.todas && ordem === "az" && sugVista.length > 0;
  $("#sug-az").classList.toggle("escondido", !elevador); // fica dentro das sugestões: some junto com elas
  $("#sugestoes").classList.toggle("com-az", elevador);
  document.querySelectorAll("#sug-ordem button").forEach((b) => {
    b.classList.toggle("ativo", b.dataset.ordem === ordem);
    b.setAttribute("aria-pressed", b.dataset.ordem === ordem);
  });
  if (!sugVista.length) {
    const aviso = cat.historico ? "Ainda ninguém cantou aqui. As 50 músicas mais cantadas pelos cantores aparecem nesta lista." : "O catálogo ainda está vazio.";
    $("#sug-lista").innerHTML = `<li class="item"><div class="info"><div class="a">${aviso}</div></div></li>`;
    return;
  }
  let antes = "";
  $("#sug-lista").innerHTML = sugVista.map((x, i) => {
    let cab = "";
    if (elevador && x.inicial !== antes) cab = `<li class="sug-letra" id="sug-letra-${x.inicial}">${(antes = x.inicial)}</li>`;
    if (!cat.todas && catalogo.length) {
      if (i === 0 && baixadas.length) cab = `<li class="sug-grupo">✅ Já baixadas <span>${baixadas.length}</span></li>`;
      else if (i === baixadas.length) cab = `<li class="sug-grupo">🔎 Para buscar no YouTube <span>${novas.length}</span></li>`;
    }
    return `${cab}<li class="item" data-i="${i}"><div class="info"><div class="t">${esc(x.titulo)}</div><div class="a">${esc(x.artista)}</div></div>
    <span class="selo">${i < baixadas.length ? "ver" : "procurar"}</span></li>`;
  }).join("");
  if (elevador) {
    const tem = new Set(sugVista.map((x) => x.inicial));
    $("#sug-az").innerHTML = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) =>
      `<button data-letra="${l}" ${tem.has(l) ? "" : "disabled"}>${l}</button>`).join("");
  }
}
// a barra A–Z gruda logo abaixo do cabeçalho fixo; o pulo desconta os dois
function alturaTopo() { return document.querySelector("header")?.getBoundingClientRect().height || 0; }
function ajustarTopo() { document.documentElement.style.setProperty("--topo", `${alturaTopo()}px`); }
addEventListener("resize", ajustarTopo);
ajustarTopo();
// "elevador" A–Z: tocar ou arrastar o dedo pela coluna pula para a letra
function pularParaLetra(l, suave) {
  const alvo = document.getElementById(`sug-letra-${l}`);
  if (!alvo) return false;
  const y = alvo.getBoundingClientRect().top + scrollY - alturaTopo() - 6;
  window.scrollTo({ top: y, behavior: suave ? "smooth" : "auto" });
  document.querySelectorAll("#sug-az button").forEach((b) => b.classList.toggle("ativo", b.dataset.letra === l));
  return true;
}
let azBolha = null;
function letraNoPonto(x, y) {
  const el = document.elementFromPoint(x, y);
  const b = el && el.closest("#sug-az button[data-letra]");
  return b && !b.disabled ? b.dataset.letra : null;
}
function arrastoAZ(ev) {
  const l = letraNoPonto(ev.clientX, ev.clientY);
  if (!l) return;
  if (pularParaLetra(l, false) && azBolha) azBolha.textContent = l;
}
const fimAZ = () => { azBolha?.remove(); azBolha = null; };
$("#sug-az").addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  fimAZ();
  $("#sug-az").setPointerCapture(ev.pointerId);
  azBolha = document.createElement("div");
  azBolha.className = "az-bolha";
  document.body.appendChild(azBolha);
  arrastoAZ(ev);
});
$("#sug-az").addEventListener("pointermove", (ev) => { if (azBolha) arrastoAZ(ev); });
$("#sug-az").addEventListener("pointerup", fimAZ);
$("#sug-az").addEventListener("pointercancel", fimAZ);
$("#sug-cat").addEventListener("click", (ev) => { const b = ev.target.closest("[data-i]"); if (b) { sugCat = Number(b.dataset.i); limparBusca(); renderSug(); } });
// sugestão que já está no catálogo: pelo id (Todas, Mais cantadas) ou pelo título + artista (listas de estilos)
const sugNoCatalogo = (x) => procurador(catalogo)(x);
$("#sug-ordem").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-ordem]");
  if (!b || !sug) return;
  guardarOrdem(sug.categorias[sugCat], b.dataset.ordem);
  renderSug();
});
$("#sug-lista").addEventListener("click", async (ev) => {
  const li = ev.target.closest("[data-i]");
  if (!li) return;
  const x = sugVista[Number(li.dataset.i)];
  if (!catalogo.length) await carregarCatalogo();
  const m = sugNoCatalogo(x);
  if (m) return abrirPrevia({ musica: m }); // já está no catálogo: direto para a prévia
  $("#busca").value = `${x.titulo} ${x.artista.replace(/\s*&\s*/g, " ")}`;
  $("#busca").dispatchEvent(new Event("input"));
  window.scrollTo({ top: 0, behavior: "smooth" });
});
const carregarSug = () => api("/api/sugestoes").then((d) => { sug = d; renderSug(); }).catch(() => {});
carregarSug();
setInterval(() => { if (!document.hidden) carregarSug(); }, 5 * 60 * 1000); // "🔥 Mais cantadas" muda durante a festa

carregarCatalogo();
atualizar();
setInterval(atualizar, WEB ? 4000 : 2000);


// tema de cores escolhido no Admin (muda junto, sem recarregar)
function temaCelular(tema) {
  if (!["noite", "tropical", "ambar"].includes(tema)) return;
  const raiz = document.documentElement;
  if (raiz.dataset.tema === tema) return;
  if (raiz.dataset.tema) { raiz.classList.add("trocando-tema"); setTimeout(() => raiz.classList.remove("trocando-tema"), 900); }
  raiz.dataset.tema = tema;
  try { localStorage.setItem("tema", tema); } catch { /* sem localStorage */ }
  const cor = { noite: "#0e0f1a", tropical: "#071816", ambar: "#000000" }[tema];
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", cor);
}
