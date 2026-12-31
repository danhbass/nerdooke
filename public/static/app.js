import { PitchShifter } from "/static/vendor/soundtouch.js";
import qrcode from "/static/vendor/qrcode.mjs";
import { carregarSons, formarNota, fraseDa } from "./nota-final.js";
import { VISUAIS, desenharMascote, usarApelidos, visualDo } from "./mascote.js";
import { PALCO, WEB, cabecalhos, guardarSala, minhaSala, baixarMusica, misturar, tocarTrecho } from "./web.js";
import { PALCO_ID, ligarTomDoVideo, podeMudarTom } from "./tom-video.js";
import { ESCALAS, desafinacao, detectarAltura } from "./afinacao.js";
import { ouvirVideo } from "./nota-video.js";
import { comTodas, procurador, montarLista, ordemDe, guardarOrdem } from "./sugestoes.js";

// ================================================================ utilidades
const $ = (s) => document.querySelector(s);
const api = async (url, opts = {}) => {
  const signal = opts.ms ? AbortSignal.timeout(opts.ms) : undefined; // o que se repete não pode ficar preso num pedido sem resposta
  const r = await fetch(url, opts.corpo !== undefined
    ? { signal, method: "POST", headers: { "Content-Type": "application/json", ...cabecalhos() }, body: JSON.stringify(opts.corpo) }
    : { signal, headers: cabecalhos() });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(dados.erro || `erro ${r.status}`), { status: r.status });
  return dados;
};
const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const mmss = (s) => {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Duas janelas: a principal (controle) e a do palco (?palco=1), que toca e mostra a letra.
// Elas conversam pelo BroadcastChannel "videoke".
const MODO_PALCO = new URLSearchParams(location.search).has("palco");
if (MODO_PALCO) { // para achar esta guia ao mudar o tom de um vídeo (tom-video.js)
  document.title = "nerdookê: palco";
  try { navigator.mediaDevices?.setCaptureHandleConfig?.({ handle: PALCO_ID, permittedOrigins: [location.origin] }); } catch { /* navegador antigo */ }
}
document.body.classList.add(MODO_PALCO ? "modo-palco" : "modo-controle");
// lê um valor guardado no navegador sem travar a página se ele estiver estragado
function lerJSON(chave, padrao) {
  try {
    const v = JSON.parse(localStorage.getItem(chave));
    return v == null || typeof v !== typeof padrao && padrao !== null ? padrao : v;
  } catch { return padrao; }
}
const canal = "BroadcastChannel" in window ? new BroadcastChannel("videoke" + PALCO.slice(0, 20)) : null;
// troca o conteúdo de uma lista só se mudou: redesenhar à toa a cada segundo engolia cliques e o foco do teclado
// repete fn a cada ms, sem nunca rodar duas ao mesmo tempo (servidor lento não faz o mesmo comando valer duas vezes);
// fn pode devolver outro intervalo para a próxima vez
function repetir(fn, ms) {
  const volta = async () => {
    let outro;
    try { outro = await fn(); } catch {}
    setTimeout(volta, typeof outro === "number" ? outro : ms);
  };
  setTimeout(volta, ms);
}
function porHtml(el, html) {
  if (el.dataset.h === html) return;
  el.innerHTML = html;
  el.dataset.h = html;
}
let estadoPalco = null, ultimoEstado = 0, pendentes = [], palcoJanela = null, telasExtras = null, pedirCheia = false;

let toastTimer;
function toast(msg, ms = 3500) {
  if (MODO_PALCO) { canal?.postMessage({ tipo: "toast", msg, ms }); return; } // o palco não mostra avisos
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("visivel");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("visivel"), ms);
}
// telas: tela-buscar, tela-palco (controle + fila), tela-admin (com o menu) e palco / palco-yt (tela cheia)
let abaAtual = MODO_PALCO ? "palco-espera" : "tela-buscar";
function mostrarTela(id) {
  document.querySelectorAll(".tela").forEach((t) => t.classList.toggle("ativa", t.id === id));
  if (MODO_PALCO) { if (id === "palco-espera") renderEspera(); return; }
  if (id.startsWith("tela-")) abaAtual = id;
  document.querySelectorAll("#abas button[data-aba]").forEach((b) => b.classList.toggle("ativo", b.dataset.aba === id));
  atualizarMini();
  if (id === "tela-admin") { carregarAdmin().catch((e) => toast(e.message)); renderAdmin(); if (WEB && $("#adm-salas").classList.contains("ativa")) carregarSalas(); }
  if (id === "tela-buscar") {
    renderResultados();
    if (matchMedia("(pointer: fine)").matches) setTimeout(() => $("#campo-busca").focus(), 50); // tablet: sem teclado pulando
  }
}
const telaLivre = () => !$("#palco").classList.contains("ativa") && !$("#palco-yt").classList.contains("ativa");
function atualizarMini() {
  if (MODO_PALCO) return;
  const e = palcoVivo() ? estadoPalco : null;
  const mostrar = !!(e && e.tela !== "espera") && abaAtual !== "tela-palco";
  $("#mini-player").classList.toggle("escondido", !mostrar);
  if (mostrar) $("#mini-titulo").textContent = `${e.titulo}${e.cantor ? " — 🎤 " + e.cantor : ""}`;
}

// ================================================================ estado
let catalogo = [];
let status = {};
// No palco: letra e voz-guia que o cantor da vez mudou pelo celular (doCantor) valem só nesta música. doAdmin guarda os valores
// da aba Palco, que são os que ficam salvos, os que o painel mostra e os que voltam para o próximo cantor.
let doCantor = null, doAdmin = null;
const AJUSTES = ["tamanho_letra", "voz_guia", "volume_guia"];
const ajustesDe = (x) => ({ tamanho_letra: x.tamanho_letra || 100, voz_guia: !!x.voz_guia, volume_guia: x.volume_guia ?? 35 });
function ajusteDoCantor(muda) {
  doAdmin ??= ajustesDe(status);
  doCantor = { ...doCantor, ...muda };
  Object.assign(status, muda);
}
function ajusteDoAdmin(muda) { // mudou na aba Palco no meio da vez: vale já, e é para onde volta depois
  Object.assign(status, muda);
  if (!doAdmin) return;
  Object.assign(doAdmin, muda);
  for (const k of AJUSTES) if (k in muda) delete doCantor[k];
}
function voltarAoAdmin() {
  if (!doAdmin) return;
  Object.assign(status, doAdmin);
  doCantor = doAdmin = null;
  aplicarTamanhoLetra(status.tamanho_letra);
  mostrarGuia();
}
let tarefas = {};
let tagsAdmin = []; // Admin → Tags: [{nome, musicas, sugestoes}]

async function carregarTudo() {
  [catalogo, status] = await Promise.all([api("/api/catalogo"), api("/api/status")]);
  if (doCantor) { doAdmin = ajustesDe(status); Object.assign(status, doCantor); } // releu no meio da vez: o ajuste do cantor continua
  renderStatus();
  aplicarTamanhoLetra(status.tamanho_letra);
  aplicarTema(status.tema);
  mostrarAtraso(status.atraso_som || 0);
  mostrarGuia();
  aplicarQRPalco();
  renderLista();
  renderSugestoes();
  if (!WEB) carregarGravacoes();
}

// ================================================================ sugestões (as mais cantadas em karaokê)
let sugestoes = null, sugCategoria = 0, sugVista = []; // sugVista: as músicas da tag, na ordem da tela
async function carregarSugestoes() {
  try { sugestoes = await api("/api/sugestoes"); } catch { return; }
  usarApelidos(sugestoes.apelidos);
  renderSugestoes();
  estimarImport();
}

function renderSugestoes() {
  if (!sugestoes) return;
  sugestoes = comTodas(sugestoes, catalogo);
  if (!sugestoes.categorias[sugCategoria]) sugCategoria = 0; // a tag deixou de existir
  $("#sug-categorias").innerHTML = sugestoes.categorias.map((c, i) =>
    `<button data-i="${i}" class="${i === sugCategoria ? "ativo" : ""}">${esc(c.nome)}</button>`).join("");
  const cat = sugestoes.categorias[sugCategoria], ordem = ordemDe(cat);
  const { baixadas, novas } = montarLista(sugestoes.categorias, cat, catalogo, sugestoes.vezes, ordem);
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
    $("#sug-lista").innerHTML = `<li class="vazio">${aviso}</li>`;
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
    return `${cab}<li tabindex="0" role="button" data-i="${i}" title="${i < baixadas.length ? "Ver a prévia" : "Procurar esta música"}">
      <span class="t">${esc(x.titulo)}</span><span class="a">${esc(x.artista)}</span></li>`;
  }).join("");
  if (elevador) {
    const tem = new Set(sugVista.map((x) => x.inicial));
    $("#sug-az").innerHTML = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) =>
      `<button data-letra="${l}" ${tem.has(l) ? "" : "disabled"}>${l}</button>`).join("");
  }
}
// "elevador" A–Z: tocar ou arrastar o dedo pela coluna pula para a letra
function pularParaLetra(l, suave) {
  const alvo = document.getElementById(`sug-letra-${l}`);
  if (!alvo) return false;
  const y = alvo.getBoundingClientRect().top + scrollY - (document.querySelector("nav")?.getBoundingClientRect().height || 60) - 6;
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
$("#sug-az").addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  $("#sug-az").setPointerCapture(ev.pointerId);
  azBolha = document.createElement("div");
  azBolha.className = "az-bolha";
  document.body.appendChild(azBolha);
  arrastoAZ(ev);
});
$("#sug-az").addEventListener("pointermove", (ev) => { if (azBolha) arrastoAZ(ev); });
const fimAZ = () => { azBolha?.remove(); azBolha = null; };
$("#sug-az").addEventListener("pointerup", fimAZ);
$("#sug-az").addEventListener("pointercancel", fimAZ);
// sugestão que já está no catálogo: pelo id (Todas, Mais cantadas) ou pelo título + artista (listas de estilos)
const sugNoCatalogo = (x) => procurador(catalogo)(x);
function escolherSugestao(i) {
  const x = sugVista[i];
  const m = sugNoCatalogo(x);
  if (m) return abrirPrevia({ musica: m }); // já está no catálogo: direto para a prévia
  $("#campo-busca").value = `${x.titulo} ${x.artista.replace(/\s*&\s*/g, " ")}`;
  renderLista();
  if (!filtrarBusca().length) buscarYouTube(); else agendarBuscaYT();
  $("#campo-busca").focus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
$("#sug-categorias").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-i]");
  if (!b) return;
  sugCategoria = Number(b.dataset.i);
  limparBusca();
  renderSugestoes();
});
$("#sug-ordem").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-ordem]");
  if (!b || !sugestoes) return;
  guardarOrdem(sugestoes.categorias[sugCategoria], b.dataset.ordem);
  renderSugestoes();
});
$("#sug-lista").addEventListener("click", (ev) => { const li = ev.target.closest("li[data-i]"); if (li) escolherSugestao(Number(li.dataset.i)); });
$("#sug-lista").addEventListener("keydown", (ev) => { const li = ev.target.closest("li[data-i]"); if (li && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); escolherSugestao(Number(li.dataset.i)); } });

function renderStatus() {
  const partes = [`${catalogo.length} música(s) no catálogo`];
  partes.push(status.demucs ? "remoção de voz: pronta" : "remoção de voz: Demucs não instalado");
  partes.push(status.youtube_api_key ? "busca YouTube: chave ok"
    : status.ytdlp ? "busca YouTube: via yt-dlp" : "busca YouTube: só por link");
  if (status.ytdlp) partes.push(status.permitir_download_youtube ? "download do YouTube: ligado" : "download do YouTube: desligado (⚙)");
  partes.push(status.fundos ? `${status.fundos} imagem(ns) de fundo` : "fundos: imagens da internet");
  $("#status").textContent = partes.join("  •  ");
}

// ================================================================ lista local
const ehKaraoke = (m) => m.instrumental && !m.instr_separado; // versão karaokê (já veio sem voz)
// filtros do Admin → Catálogo (ficam salvos)
const FILTROS = ["estilo", "voz", "nota", "final"];
const filtro = lerJSON("filtrosCatalogo", {});
filtro.nota = filtro.nota || localStorage.getItem("filtroNota") || "todas";
delete filtro.letra; delete filtro.ordem; // caixas que saíram da tela
const tipoVoz = (m) => (ehKaraoke(m) ? "karaoke" : m.instr_separado ? "pronta" : "esperando");
function filtradosAdmin() {
  const f = filtro;
  const lista = filtrarBusca($("#admin-filtro").value).filter((m) =>
    (!f.estilo || (f.estilo === "-" ? !m.tags.length : m.tags.includes(f.estilo)))
    && (!f.voz || tipoVoz(m) === f.voz)
    && (!f.final || (f.final === "suspeito" ? m.final && m.corte == null : m.corte != null))
    && (f.nota === "todas" || (f.nota === "com" ? m.melodia : !m.melodia)));
  const porTexto = (a, b) => (a || "").localeCompare(b || "", "pt-BR", { sensitivity: "base" });
  return [...lista].sort((a, b) => porTexto(a.titulo, b.titulo));
}
function mostrarFiltros() {
  const estilos = [...new Set(catalogo.flatMap((m) => m.tags))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const sel = $("#filtro-estilo");
  const html = `<option value="">Todas as tags</option>${estilos.map((e) => `<option value="${esc(e)}">${esc(e)}</option>`).join("")}`
    + (catalogo.some((m) => !m.tags.length) ? `<option value="-">Sem tag</option>` : "");
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  for (const k of FILTROS) {
    const el = $(`#filtro-${k}`);
    el.value = filtro[k] ?? "";
    if (catalogo.length && el.value !== (filtro[k] ?? "")) filtro[k] = el.value; // estilo que sumiu do catálogo
    el.classList.toggle("usado", !!el.value && el.value !== "todas");
  }
  const algum = !!($("#admin-filtro").value || filtro.estilo || filtro.voz || filtro.final || filtro.nota !== "todas");
  $("#filtro-limpar").classList.toggle("escondido", !algum);
}
function filtrarBusca(texto = $("#campo-busca").value) {
  const q = norm(texto).trim();
  if (!q) return catalogo;
  const termos = q.split(/\s+/);
  return catalogo.filter((m) => {
    const alvo = norm(`${m.titulo} ${m.artista} ${m.arquivo}`);
    if (termos.every((t) => alvo.includes(t))) return true;
    return termos.length >= 2 && norm(m.trecho).replace(/[^\p{L}\p{N} ]/gu, "").includes(q.replace(/[^\p{L}\p{N} ]/gu, ""));
  });
}

// o andamento de cada parte da música no Catálogo: letra, voz e nota
const selo = (texto, classe = "", dica = "") => `<span class="selo ${classe}"${dica ? ` title="${esc(dica)}"` : ""}>${texto}</span>`;
const ativa = (t) => !!t && (t.estado === "rodando" || t.estado === "fila");
function seloLetra(m) {
  const t = tarefas[m.id];
  if (ativa(tarefas["letra-" + m.id]) || (ativa(t) && (t.etapa === "letra" || t.etapa === "letra-voz")))
    return selo("Letra sincronizando…", "meh andando", "Comparando a letra com a voz do cantor");
  if (m.letra === "sinc" && m.letra_motivo) return selo("Letra não sincronizada", "meh", `A letra foi corrigida, mas os tempos ficaram como estavam: ${m.letra_motivo}`);
  if (m.letra === "sinc") return selo("Letra sincronizada", "bom", m.alinhada ? "Os tempos da letra foram ajustados a esta versão de karaokê"
    : m.letra_fonte === "voz" ? "Não havia letra sincronizada pronta: os tempos foram marcados ouvindo a voz" : "");
  if (m.letra === "simples") return selo("Letra sem tempo", "meh", m.instr_separado ? "" : "Depois de extrair a voz, a letra é sincronizada ouvindo o cantor");
  if (m.letra === "nao") return selo("Sem letra");
  return selo("Buscando letra…");
}
function seloVoz(m) {
  const t = tarefas[m.id];
  if (m.instr_separado || (ativa(t) && t.cantavel)) return selo("Voz extraída", "bom", "Dá para cantar com ou sem a voz do cantor");
  if (m.instrumental) return selo("Karaokê", "bom", "Versão de karaokê: já vem sem voz");
  if (ativa(t)) return t.estado === "fila" ? selo("Voz na fila", "meh") : selo(`Extraindo voz ${t.progresso || 0}%`, "meh andando");
  return selo("Voz não extraída");
}
function processandoNota(m) {
  const t = tarefas[m.id];
  return ativa(t) && t.tipo === "demucs";
}
function seloNota(m) {
  const t = tarefas[m.id];
  if (m.melodia) return selo("Nota OK", "bom", "Nota preparada: dá para pontuar a afinação");
  if (processandoNota(m)) return t.estado === "rodando" && (t.etapa === "melodia" || !t.etapa || m.instrumental)
    ? selo("Criando nota…", "meh andando") : selo("Nota na fila", "meh");
  return podePreparar(m) ? `<button class="btn btn-fila" data-acao="nota" title="Separar a voz original para dar nota (alguns minutos)">Preparar nota</button>` : selo("Sem nota");
}
// versões karaokê também: o servidor procura a gravação original para tirar a melodia
const podePreparar = (m) => status.demucs && !m.melodia && !processandoNota(m);

// redesenha só a tela que está à vista: a lista escondida redesenhada a cada 1,5 s engolia cliques
function renderLista() {
  if (MODO_PALCO) return;
  if (abaAtual === "tela-admin") renderAdmin();
  if (abaAtual === "tela-buscar") renderResultados();
}
function renderAdmin() {
  if (WEB) return; // o Catálogo é só no computador
  // ---- Admin: manutenção
  mostrarFiltros();
  const adm = filtradosAdmin();
  $("#cont-admin").textContent = !catalogo.length ? "Nenhuma música no catálogo."
    : adm.length === catalogo.length ? `${catalogo.length} música(s) no catálogo.`
    : `${adm.length} de ${catalogo.length} música(s) neste filtro.`;
  const linha = (m) => `
    <li class="item item-letra" data-id="${esc(m.id)}" tabindex="0" title="Editar">
      <div class="info"><div class="titulo">${esc(m.titulo)}</div><div class="artista">${esc(m.artista || "—")}</div></div>
      <span class="col-tags">${m.tags.map((t) => `<span class="selo estilo" title="${esc(t)}">${esc(t)}</span>`).join(" ")}</span>
      <span>${seloLetra(m)}</span><span>${seloVoz(m)}</span><span>${seloNota(m)}</span>
      <span class="dur">${mmss(m.duracao)}</span>
      <span class="acoes-item">
        <button class="btn btn-apagar" data-acao="apagar" title="Apagar do catálogo" aria-label="Apagar do catálogo">🗑</button>
      </span>
    </li>`;
  const modo = $("#filtro-grupo").value;
  $("#grupos-abrir").classList.toggle("escondido", !modo);
  $("#grupos-fechar").classList.toggle("escondido", !modo);
  if (!modo) return porHtml($("#lista-admin"), adm.map(linha).join(""));
  const letra = (m) => { const c = norm(m.titulo).replace(/^[^a-z0-9]+/, "")[0] || "#"; return /[a-z]/.test(c) ? c.toUpperCase() : "#"; };
  // grupos que abrem e fecham; buscando por texto, todos vêm abertos
  const grupos = new Map();
  for (const m of adm) {
    // com mais de uma tag, a música aparece no grupo de cada uma
    for (const g of modo === "alfabeto" ? [letra(m)] : modo === "estilo" ? (m.tags.length ? m.tags : ["Sem tag"]) : [m.artista || "—"]) {
      if (!grupos.has(g)) grupos.set(g, []);
      grupos.get(g).push(m);
    }
  }
  const buscando = !!$("#admin-filtro").value.trim();
  const chave = (g) => norm(g).replace(/^[^a-z0-9]+/, "");
  const nomes = [...grupos.keys()].sort((a, b) => chave(a).localeCompare(chave(b)));
  porHtml($("#lista-admin"), nomes.map((g) => `<li class="grupo-cat"><details data-grupo="${esc(g)}" ${buscando || gruposAbertos.has(g) ? "open" : ""}>
    <summary><b>${esc(g)}</b> <span class="contador">${grupos.get(g).length}</span></summary>
    <ul class="lista">${grupos.get(g).map(linha).join("")}</ul></details></li>`).join(""));
}
const gruposAbertos = new Set();
$("#lista-admin").addEventListener("toggle", (ev) => {
  const g = ev.target.dataset?.grupo;
  if (g === undefined || $("#admin-filtro").value.trim()) return;
  if (ev.target.open) gruposAbertos.add(g); else gruposAbertos.delete(g);
}, true);
$("#filtro-grupo").value = localStorage.getItem("grupoCatalogo") || "alfabeto";
if (!$("#filtro-grupo").value) $("#filtro-grupo").value = "alfabeto";
$("#filtro-grupo").addEventListener("change", (ev) => { localStorage.setItem("grupoCatalogo", ev.target.value); gruposAbertos.clear(); renderLista(); });
$("#grupos-abrir").addEventListener("click", () => {
  document.querySelectorAll("#lista-admin details[data-grupo]").forEach((d) => { d.open = true; gruposAbertos.add(d.dataset.grupo); });
});
$("#grupos-fechar").addEventListener("click", () => {
  document.querySelectorAll("#lista-admin details[data-grupo]").forEach((d) => { d.open = false; });
  gruposAbertos.clear();
});

// ---- Buscar: uma lista só (o que já está baixado e o YouTube, sem diferença para quem escolhe)
function linhaRes(tipo, id, capa, titulo, sub, dur, karaoke, extra = "") {
  return `<li class="item" tabindex="0" role="button" data-tipo="${tipo}" data-id="${esc(id)}" title="Ver a letra, ouvir um trecho e escolher o tom">
    ${capa}<div class="info"><div class="titulo">${esc(titulo)}</div>
    <div class="artista">${karaoke === "letra" ? `<span class="selo bom" title="Tem letra sincronizada feita para esta gravação (mesma duração)">letra bate ✓</span> ` : karaoke ? `<span class="selo bom">karaokê</span> ` : ""}${esc(sub || "")}${dur ? " • " + mmss(dur) : ""}</div></div>
    ${extra}<button class="btn btn-primario" tabindex="-1">Escolher</button></li>`;
}
function renderResultados() {
  const texto = $("#campo-busca").value.trim();
  $("#sugestoes").classList.toggle("escondido", !!texto);
  $("#bloco-resultados").classList.toggle("escondido", !texto);
  if (!texto) return;
  const locais = soKaraoke ? [] : filtrarBusca();
  const vistos = new Set(locais.map((m) => m.id));
  const html = locais.map((m) => linhaRes("m", m.id, `<div class="capa-musica">🎵</div>`, m.titulo, m.artista, m.duracao, ehKaraoke(m)));
  for (const v of resultadosYT) {
    const m = v.no_catalogo && catalogo.find((x) => x.id === v.no_catalogo);
    if (m) {
      if (vistos.has(m.id)) continue;
      vistos.add(m.id);
      html.push(linhaRes("m", m.id, `<img src="${esc(v.miniatura)}" alt="" loading="lazy">`, m.titulo, m.artista, m.duracao, v.letra_bate ? "letra" : v.karaoke));
      continue;
    }
    const t = tarefas["yt-" + v.id];
    const extra = t?.estado === "rodando" ? `<span class="selo meh">baixando ${t.progresso || 0}%</span>` : "";
    html.push(linhaRes("y", v.id, `<img src="${esc(v.miniatura)}" alt="" loading="lazy">`, v.titulo, v.canal, v.duracao, v.letra_bate ? "letra" : v.karaoke, extra));
  }
  porHtml($("#lista-res"), html.join(""));
  mostrarBotaoYT();
}
function alvoDaLinha(li) {
  if (li.dataset.tipo === "m") { const m = catalogo.find((x) => x.id === li.dataset.id); return m && { musica: m }; }
  const v = resultadosYT.find((x) => x.id === li.dataset.id);
  return v && { yt: v };
}
$("#lista-res").addEventListener("click", (ev) => {
  const li = ev.target.closest(".item");
  const alvo = li && alvoDaLinha(li);
  if (alvo) abrirPrevia(alvo);
});
$("#lista-res").addEventListener("keydown", (ev) => {
  const li = ev.target.closest(".item");
  if (li && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); const alvo = alvoDaLinha(li); if (alvo) abrirPrevia(alvo); }
});
$("#lista-admin").addEventListener("click", (ev) => {
  const li = ev.target.closest(".item");
  const acao = ev.target.closest("button[data-acao]")?.dataset.acao;
  if (!li) return;
  const m = catalogo.find((x) => x.id === li.dataset.id);
  if (!m) return;
  if (!acao) { if (!ev.target.closest("button, a, input, select")) abrirPrevia({ musica: m }, true); return; }
  if (acao === "nota") return prepararNota(m);
  if (acao === "apagar") return apagarMusica(m);
});
$("#lista-admin").addEventListener("keydown", (ev) => {
  const li = ev.target.closest(".item");
  if (!li || ev.target !== li || (ev.key !== "Enter" && ev.key !== " ")) return;
  ev.preventDefault();
  const m = catalogo.find((x) => x.id === li.dataset.id);
  if (m) abrirPrevia({ musica: m }, true);
});
let filtroTimer = null; // espera parar de digitar: redesenhar 1.500 músicas a cada tecla pesava
$("#admin-filtro").addEventListener("input", () => { clearTimeout(filtroTimer); filtroTimer = setTimeout(renderLista, 200); });
for (const k of FILTROS) {
  $(`#filtro-${k}`).addEventListener("change", (ev) => {
    filtro[k] = ev.target.value;
    localStorage.setItem("filtrosCatalogo", JSON.stringify(filtro));
    renderLista();
  });
}
$("#filtro-limpar").addEventListener("click", () => {
  Object.assign(filtro, { estilo: "", voz: "", final: "", nota: "todas" });
  $("#admin-filtro").value = "";
  localStorage.setItem("filtrosCatalogo", JSON.stringify(filtro));
  renderLista();
});
async function prepararNota(m) {
  try {
    await api(`/api/nota/${m.id}`, { corpo: {} });
    tarefas[m.id] = { tipo: "demucs", estado: "fila", progresso: 0, titulo: m.titulo, artista: m.artista };
    renderLista();
    if (tocando?.id === m.id) { atualizarBotaoNota(); atualizarFaixaInstr(); }
    toast(`"${m.titulo}": preparando a nota em segundo plano (alguns minutos).`, 4000);
    vigiarTarefas();
  } catch (e) { toast(e.message, 6000); }
}
async function apagarMusica(m) {
  tarefas = await api("/api/tarefas").catch(() => tarefas);
  const extra = processandoNota(m) ? "\nA preparação da nota desta música será cancelada." : "";
  if (!confirm(`Apagar "${m.titulo}"${m.artista ? " — " + m.artista : ""} do catálogo?\n\n`
    + `O arquivo e os dados dela (letra, instrumental, nota) vão para a Lixeira do sistema, de onde dá para recuperar. `
    + `Durante 1 minuto, dá também para desfazer aqui mesmo.${extra}`)) return;
  try {
    const r = await api("/api/musica/apagar", { corpo: { id: m.id } });
    await carregarTudo();
    avisoDesfazer(m, r.desfazer || 60);
  } catch (e) { toast(e.message, 6000); }
}
// "Desfazer" por um minuto depois de apagar (depois disso, só pela Lixeira do sistema)
let desfazerTimer = null, desfazerMusica = null;
function avisoDesfazer(m, segundos) {
  desfazerMusica = m;
  const fim = Date.now() + segundos * 1000;
  clearInterval(desfazerTimer);
  const passo = () => {
    const falta = Math.ceil((fim - Date.now()) / 1000);
    if (falta <= 0) { fecharDesfazer(); return; }
    $("#desfazer-texto").textContent = `"${m.titulo}" foi apagada (${falta}s)`;
  };
  passo();
  $("#desfazer").classList.remove("escondido");
  desfazerTimer = setInterval(passo, 1000);
}
function fecharDesfazer() {
  clearInterval(desfazerTimer);
  desfazerMusica = null;
  $("#desfazer").classList.add("escondido");
}
$("#desfazer-btn").addEventListener("click", async () => {
  const m = desfazerMusica;
  if (!m) return;
  fecharDesfazer();
  try {
    await api("/api/musica/desfazer", { corpo: { id: m.id } });
    await carregarTudo();
    toast(`"${m.titulo}" voltou para o catálogo`);
  } catch (e) { toast(e.message, 6000); }
});
$("#campo-busca").addEventListener("input", () => { soKaraoke = false; renderResultados(); agendarBuscaYT(); });
$("#campo-busca").addEventListener("keydown", (ev) => { if (ev.key === "Enter") cantarPrimeiro(); });
$("#btn-varrer").addEventListener("click", async () => {
  toast("Lendo a pasta de músicas…");
  try {
    const r = await api("/api/varrer", { corpo: {} });
    await carregarTudo();
    toast(`${r.total} música(s) no catálogo. Buscando letras em segundo plano…`);
    setTimeout(carregarTudo, 6000);
  } catch (e) { toast(e.message); }
});

// ================================================================ YouTube
function idDoYouTube(texto) {
  texto = (texto || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(texto)) return texto;
  const m = texto.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

const podeBaixar = () => status.permitir_download_youtube && status.ytdlp;
let resultadosYT = []; // a busca do YouTube traz só karaokês, que tocam em vídeo no palco, sem baixar
let soKaraoke = false; // veio de "Versões em karaokê no YouTube": a lista mostra só elas
let seqBusca = 0, buscaTimer = null, ultimaBusca = "";

// Busca limpa: ao voltar para Buscar, depois de escolher a música e ao tocar numa tag de sugestões
function limparBusca() {
  clearTimeout(buscaTimer); ++seqBusca;
  $("#campo-busca").value = "";
  soKaraoke = false;
  resultadosYT = []; ultimaBusca = "";
  $("#aviso-yt").classList.add("escondido");
  renderLista();
}

// O YouTube só é procurado sozinho quando nada do catálogo aparece; senão, pelo botão "Buscar no YouTube"
function agendarBuscaYT() {
  clearTimeout(buscaTimer);
  const termo = $("#campo-busca").value.trim();
  if (termo.length < 3 || filtrarBusca().length) {
    resultadosYT = []; ultimaBusca = ""; ++seqBusca;
    $("#aviso-yt").classList.add("escondido");
    renderResultados();
    return;
  }
  buscaTimer = setTimeout(() => buscarYouTube(), 700);
}
function mostrarBotaoYT() {
  const termo = $("#campo-busca").value.trim();
  const jaBuscou = ultimaBusca === termo;
  $("#btn-buscar-yt").classList.toggle("escondido", !termo || jaBuscou);
}
$("#btn-buscar-yt").addEventListener("click", () => buscarYouTube(true));

async function buscarYouTube(forcar = false) {
  clearTimeout(buscaTimer);
  const termo = $("#campo-busca").value.trim();
  const aviso = $("#aviso-yt");
  if (!termo) { $("#campo-busca").focus(); return []; }
  const q = termo;
  if (q === ultimaBusca && !forcar) return resultadosYT;
  ultimaBusca = q;
  const minha = ++seqBusca;
  aviso.textContent = "Procurando karaokês no YouTube…";
  aviso.classList.remove("escondido");
  mostrarBotaoYT();
  try {
    const res = await api(`/api/youtube/busca?q=${encodeURIComponent(q)}&karaoke=1`);
    if (minha !== seqBusca) return resultadosYT; // chegou uma busca mais nova
    aviso.classList.toggle("escondido", res.length > 0);
    aviso.textContent = "Nenhum karaokê desta música no YouTube.";
    resultadosYT = res;
    renderResultados();
    return res;
  } catch (e) {
    if (minha !== seqBusca) return [];
    ultimaBusca = "";
    mostrarBotaoYT();
    aviso.innerHTML = `${esc(e.message)}<br>Atalho: <a href="https://www.youtube.com/results?search_query=${encodeURIComponent(q)}"
      target="_blank" rel="noopener">abrir a busca no YouTube</a>, ${WEB ? "ou tentar de novo daqui a pouco" : "copiar o link do vídeo e colar em Admin → Catálogo"}.`;
    return [];
  }
}


// ================================================================ prévia: letra, trecho para ouvir e tom
let pv = null; // {musica | yt, dados, tom, parte, ini}
let seqTrecho = 0;
function nomesUsados() { const n = lerJSON("nomes", []); return Array.isArray(n) ? n : []; }
function lembrarNome(nome) {
  localStorage.setItem("nomes", JSON.stringify([nome, ...nomesUsados().filter((n) => n !== nome)].slice(0, 20)));
}
// editar (Admin → Catálogo): a mesma janela, só com a letra, o refrão, as tags e o corte. Nada vale até o Salvar.
async function abrirPrevia(alvo, editar = false) {
  if (alvo.yt?.no_catalogo) { const m = catalogo.find((x) => x.id === alvo.yt.no_catalogo); if (m) alvo = { musica: m }; }
  pararTrecho();
  const meu = pv = { ...alvo, dados: null, tom: alvo.musica && !editar ? alvo.musica.tom || 0 : 0, parte: null, editar, modo: null }; // modo: "letra" | "refrao", o que está aberto para mexer
  const semTrecho = !!alvo.yt; // vídeo: toca direto do YouTube
  $("#pv-titulo").textContent = alvo.musica ? alvo.musica.titulo : alvo.yt.titulo;
  $("#pv-artista").textContent = alvo.musica ? alvo.musica.artista : alvo.yt.canal;
  $("#pv-outras").classList.toggle("escondido", !alvo.musica || editar);
  for (const id of ["#pv-bloco-nome", "#pv-fila", "#pv-cantar"]) $(id).classList.toggle("escondido", editar);
  $("#pv-editar").classList.toggle("escondido", editar || !alvo.musica || !acesso.admin || WEB); // no site não se edita
  $("#pv-cancelar").classList.toggle("escondido", !editar);
  $("#pv-salvar").classList.toggle("escondido", !editar);
  mostrarPendente();
  $("#pv-letra").innerHTML = `<p class="pv-aviso">Procurando a letra…</p>`;
  $("#pv-bloco-tom").classList.toggle("escondido", semTrecho || editar);
  $("#pv-ouvir-inicio").disabled = $("#pv-ouvir-refrao").disabled = true;
  $("#pv-editar-refrao").classList.add("escondido");
  $("#pv-ref-editor").classList.add("escondido");
  mostrarCorte(true);
  $("#pv-tag-nova").value = "";
  mostrarTags();
  $("#pv-aviso-trecho").textContent = semTrecho
    ? "🎬 Karaokê do YouTube: o vídeo toca no palco, sem baixar. Para mudar o tom e ter uma nota aproximada, comece o vídeo, volte a esta janela (o palco abre em outra) e toque em 🎤 Ligar nota e tom." : "";
  $("#nomes-usados").innerHTML = nomesUsados().map((n) => `<option value="${esc(n)}">`).join("");
  $("#pv-nome").value = "";
  desenharTom(pv);
  $("#dlg-previa").showModal();
  if (editar) api("/api/tags").then((l) => { tagsAdmin = l; if (pv === meu) mostrarTags(); }).catch(() => {}); // inclui as que nenhuma música usa
  try {
    const url = alvo.musica ? `/api/previa/${alvo.musica.id}`
      : `/api/previa-yt?id=${alvo.yt.id}&titulo=${encodeURIComponent(alvo.yt.titulo)}&canal=${encodeURIComponent(alvo.yt.canal || "")}&duracao=${alvo.yt.duracao || 0}`;
    const d = await api(url);
    if (pv !== meu) return;
    pv.dados = d;
    if (alvo.musica && !pv.tomMexido && !editar) pv.tom = d.tom || 0; // não desfaz o tom escolhido enquanto carregava
  } catch (e) {
    if (pv === meu) $("#pv-letra").innerHTML = `<p class="pv-aviso">${esc(e.message)}</p>`;
    return;
  }
  renderPvLetra();
  desenharTom(pv);
  const d = pv.dados;
  if (!semTrecho) {
    $("#pv-ouvir-inicio").disabled = false;
    $("#pv-ouvir-inicio").textContent = d.inicio != null ? "▶ Início da letra" : "▶ Começo da música";
    mostrarBotoesRefrao();
  }
}
// o refrão à mostra: o que está sendo marcado na edição ou o da música
// a música pode ter mais de um refrão (letra diferente a cada vez); o primeiro é o que toca na prévia
const refroesDaTela = () => pv.edicao?.lista || (pv.refrao?.sem ? [] : null)
  || (pv.dados.refroes || (pv.dados.refrao_idx == null ? [] : [[pv.dados.refrao_idx, pv.dados.refrao_n ?? 4]])).map(([idx, n]) => ({ idx, n }));
const refraoDaTela = () => refroesDaTela()[pv.edicao?.k ?? 0] || { idx: null, n: 0 };
function renderPvLetra() {
  const d = pv.dados, caixa = $("#pv-letra");
  const marcando = pv.modo === "refrao";
  caixa.classList.toggle("editando", marcando);
  if (pv.modo === "letra") { // corrigindo a letra
    caixa.innerHTML = `<button type="button" class="pv-mais-linha" data-mais="-1">＋ linha no começo</button>`
      + pv.textos.map((l, i) => `<div class="pv-linha-ed"><button type="button" data-ouvir="${i}" title="Ouvir a partir daqui">▶ ${mmss(l.t)}</button>`
        + `<input data-l="${i}" value="${esc(l.texto)}" class="${linhaMudou(l) ? "mudou" : ""}" aria-label="Linha ${i + 1}" autocomplete="off" placeholder="${l.i == null ? "frase que faltava" : "linha retirada"}">`
        + `<button type="button" data-mais="${i}" title="Acrescentar uma linha depois desta" aria-label="Acrescentar uma linha depois desta">＋</button></div>`).join("");
    return;
  }
  if (d.linhas.length) {
    const refs = refroesDaTela();
    let html = "";
    d.linhas.forEach((l, i) => {
      if (i > 0 && l.t - d.linhas[i - 1].t > 7.5) html += `<p>&nbsp;</p>`;
      const qual = refs.findIndex((r) => r.idx === i);
      if (qual >= 0) html += `<span class="rotulo-refrao">Refrão${refs.length > 1 ? ` ${qual + 1}` : ""}</span>`;
      const noRefrao = refs.some((r) => i >= r.idx && i < r.idx + r.n);
      html += `<p data-i="${i}" ${marcando ? `tabindex="0" role="button" aria-pressed="${noRefrao}"` : ""} class="${noRefrao ? "refrao" : ""}">${esc(l.texto)}</p>`;
    });
    caixa.innerHTML = (d.aproximada ? `<p class="pv-aviso">Letra achada pelo título do vídeo: pode ser de outra versão.</p>` : "") + html;
  } else if (d.simples) caixa.innerHTML = `<p class="pv-aviso">Letra sem marcação de tempo.</p>` + esc(d.simples);
  else caixa.innerHTML = `<p class="pv-aviso">Não achei a letra desta música.</p>`;
}

// ---- edição: o que mudou e ainda não foi salvo
const tagsDaTela = () => pv.tags ?? pv.musica.tags;
const tagsMudaram = () => !!pv?.tags && JSON.stringify(pv.tags) !== JSON.stringify(pv.musica.tags);
const corteMudou = () => !!pv?.corte && (pv.corte.ok === true || (pv.corte.fim ?? null) !== (pv.musica.corte ?? null));
const linhasDoRefrao = (lista) => JSON.stringify(lista.map((r) => [r.idx, r.n]));
const refraoMudou = () => !!pv && (pv.refrao !== undefined || (!!pv.edicao && linhasDoRefrao(pv.edicao.lista) !== pv.edicao.antes));
const temMudanca = () => !!pv?.editar && (letraMudou() || refraoMudou() || tagsMudaram() || corteMudou() || !!$("#pv-tag-nova").value.trim());
function mostrarPendente() { $("#pv-pendente").classList.toggle("escondido", !temMudanca()); }
for (const tipo of ["click", "input", "change"]) $("#dlg-previa").addEventListener(tipo, () => { if (pv?.editar) mostrarPendente(); });

let salvando = false;
function sairDaEdicao() { // Cancelar, ✕ e Esc
  if (salvando) return toast("Espere terminar de salvar.");
  if (temMudanca() && !confirm("Há mudanças não salvas. Sair sem salvar?")) return;
  if (pv) pv.saindo = true;
  $("#dlg-previa").close();
}
$("#pv-cancelar").addEventListener("click", sairDaEdicao);
$("#dlg-previa").addEventListener("click", (ev) => { // o ✕, antes do fechar comum
  if (pv?.editar && ev.target.closest("[data-fechar]")) { ev.stopPropagation(); ev.preventDefault(); sairDaEdicao(); }
}, true);
$("#dlg-previa").addEventListener("keydown", (ev) => { if (ev.key === "Escape" && pv?.editar) { ev.preventDefault(); sairDaEdicao(); } });
$("#dlg-previa").addEventListener("cancel", (ev) => { if (pv?.editar) { ev.preventDefault(); sairDaEdicao(); } });
$("#dlg-previa").addEventListener("close", () => { // fechada por outro caminho (o voltar do celular): volta com tudo e pergunta
  if (pv?.editar && !pv.saindo && (salvando || temMudanca())) { $("#dlg-previa").showModal(); sairDaEdicao(); }
});
window.addEventListener("beforeunload", (ev) => { if ($("#dlg-previa").open && (salvando || temMudanca())) ev.preventDefault(); }); // recarregar ou fechar a aba
$("#pv-editar").addEventListener("click", () => {
  if (!pv?.musica) return;
  const { musica } = pv;
  $("#dlg-previa").close();
  abrirPrevia({ musica }, true);
});
$("#pv-salvar").addEventListener("click", async () => {
  if (!pv?.editar || salvando) return;
  juntarTagNova();
  if (!temMudanca()) { pv.saindo = true; return $("#dlg-previa").close(); }
  const meu = pv, m = pv.musica, avisos = [];
  salvando = true;
  inteira.pause();
  pararTrecho();
  $("#pv-salvar").disabled = $("#pv-cancelar").disabled = true;
  $("#dlg-previa .pv-corpo").inert = true; // nada muda enquanto grava
  toast(letraMudou() ? "Salvando e refazendo a sincronia…" : "Salvando…", 20000);
  try { // cada parte salva deixa de ser pendente: se uma falhar, o Salvar repete só o que faltou
    if (tagsMudaram()) { await salvarTags(meu.tags); meu.tags = null; }
    if (corteMudou()) { await salvarCorte(meu.corte); meu.corte = null; }
    if (refraoMudou()) { await salvarRefrao(); avisos.push("Refrão salvo."); }
    if (letraMudou()) avisos.push(await salvarLetraEditada());
    toast(avisos.join(" ") || "Mudanças salvas", 6000);
    meu.saindo = true;
    $("#dlg-previa").close();
  } catch (e) { toast("Não consegui salvar tudo: " + e.message, 8000); } finally {
    salvando = false;
    $("#pv-salvar").disabled = $("#pv-cancelar").disabled = false;
    $("#dlg-previa .pv-corpo").inert = false;
    if (pv === meu && !meu.saindo) { mostrarTags(); mostrarCorte(); if (meu.dados) redesenharRefrao(); mostrarPendente(); }
    canal?.postMessage({ tipo: "config" }); // o palco relê o catálogo
    renderLista();
  }
});

// ---- tags da música (Admin): valem na busca, nos filtros do catálogo e no visual do mascote
function mostrarTags() {
  const m = pv.musica, ver = !!(m && acesso.admin && pv.editar);
  $("#pv-bloco-tags").classList.toggle("escondido", !ver);
  if (!ver) return;
  const tags = tagsDaTela();
  $("#pv-tags").innerHTML = tags.map((t, i) => `<span class="pv-ref-ficha"><span>${esc(t)}</span>`
    + `<button type="button" data-tirar-tag="${i}" title="Tirar esta tag" aria-label="Tirar a tag ${esc(t)}">✕</button></span>`).join("")
    || `<small class="pv-aviso">Nenhuma tag.</small>`;
  const todas = new Set([...(sugestoes?.categorias || []).filter((c) => !c.todas && !c.historico).map((c) => c.nome), ...tagsAdmin.map((x) => x.nome), ...catalogo.flatMap((x) => x.tags)]);
  $("#pv-tag-lista").innerHTML = `<option value="">Escolher uma tag…</option>` + [...todas].filter((t) => !tags.includes(t))
    .sort((a, b) => norm(a).replace(/^[^a-z0-9]+/, "").localeCompare(norm(b).replace(/^[^a-z0-9]+/, "")))
    .map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
}
async function salvarTags(tags) {
  const m = pv.musica, r = await api(`/api/tags/${m.id}`, { corpo: { tags } });
  for (const x of new Set([m, catalogo.find((c) => c.id === m.id)])) if (x) Object.assign(x, { tags: r.tags, tag_fora: r.tag_fora });
  renderSugestoes();
}
function mudarTags(tags) { pv.tags = [...new Set(tags)]; mostrarTags(); mostrarPendente(); }
function juntarTagNova() {
  const novas = $("#pv-tag-nova").value.split(",").map((t) => t.trim()).filter(Boolean);
  $("#pv-tag-nova").value = "";
  if (novas.length) mudarTags([...tagsDaTela(), ...novas]);
}
$("#pv-tags").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-tirar-tag]");
  if (b) mudarTags(tagsDaTela().filter((_, i) => i !== Number(b.dataset.tirarTag)));
});
$("#pv-tag-lista").addEventListener("change", (ev) => { if (ev.target.value) mudarTags([...tagsDaTela(), ev.target.value]); });
$("#pv-tag-form").addEventListener("submit", (ev) => { ev.preventDefault(); juntarTagNova(); });

// ---- música inteira e corte do final (Admin): vídeos do YouTube podem terminar com propaganda ou outro conteúdo
const inteira = $("#pv-inteira");
const minSeg = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
function mostrarCorte(abrir = false) {
  const m = pv.musica, ver = !!(m && acesso.admin && pv.editar);
  $("#pv-bloco-corte").classList.toggle("escondido", !ver);
  if (abrir) { inteira.pause(); inteira.removeAttribute("src"); inteira.load(); }
  if (!ver) return;
  if (abrir) inteira.src = `/api/audio/${m.id}`;
  const fim = corteDaTela(), suspeito = fim == null && m.final && !pv.corte?.ok;
  $("#pv-suspeito").classList.toggle("escondido", !suspeito);
  if (suspeito) $("#pv-suspeito-texto").textContent = `⚠ Confira a partir de ${minSeg(m.final.em)}: ${m.final.motivo}. Pode ser propaganda ou outro conteúdo.`;
  $("#pv-corte-texto").textContent = fim != null ? `No palco, termina em ${minSeg(fim)} (o arquivo continua inteiro).`
    : "Pare onde a música acaba e toque em “Terminar aqui”. O arquivo não é alterado.";
  $("#pv-corte-tirar").classList.toggle("escondido", fim == null);
}
const corteDaTela = () => (pv.corte && "fim" in pv.corte ? pv.corte.fim : pv.musica.corte) ?? null;
function mudarCorte(corte) { pv.corte = corte; mostrarCorte(); mostrarPendente(); }
function ouvirInteira(t) { // sem esperar os dados do arquivo, o pulo se perderia
  pararTrecho();
  const ir = () => { inteira.currentTime = Math.max(0, t); inteira.play().catch(() => {}); };
  if (inteira.readyState >= 1) return ir();
  inteira.addEventListener("loadedmetadata", ir, { once: true });
  inteira.preload = "metadata";
  inteira.load();
}
async function salvarCorte(corpo) { // vale no palco a partir da próxima vez que a música abrir
  const m = pv.musica, r = await api(`/api/corte/${m.id}`, { corpo });
  for (const x of new Set([m, catalogo.find((c) => c.id === m.id)])) if (x) { x.corte = r.corte; if (corpo.ok) x.final = null; }
}
inteira.addEventListener("play", pararTrecho);
$("#pv-corte-final").addEventListener("click", () => ouvirInteira((corteDaTela() ?? pv.musica.duracao) - 15));
$("#pv-corte-aqui").addEventListener("click", () => {
  if (inteira.currentTime < 10) return toast("Toque a música e pare onde ela deve terminar.");
  inteira.pause();
  mudarCorte({ fim: inteira.currentTime });
});
$("#pv-corte-tirar").addEventListener("click", () => mudarCorte({ fim: null }));
$("#pv-suspeito-ouvir").addEventListener("click", () => ouvirInteira(pv.musica.final.em - 6));
$("#pv-suspeito-cortar").addEventListener("click", () => mudarCorte({ fim: pv.musica.final.em }));
$("#pv-suspeito-ok").addEventListener("click", () => mudarCorte({ ok: true }));

// ---- refrão: ouvir e, no Admin, escolher as linhas
function mostrarBotoesRefrao() {
  const d = pv.dados, ed = pv.edicao;
  // achado sozinho e colado no começo da letra, o botão seria igual ao do início
  const tem = !!ed || (d.refrao_idx != null && (d.refrao_manual || d.refrao - (d.inicio ?? 0) >= 3));
  const atual = refraoDaTela();
  $("#pv-ouvir-refrao").disabled = !tem || atual.idx == null;
  $("#pv-ouvir-refrao").classList.toggle("escondido", !tem);
  const semEditar = !pv.musica || !acesso.admin || !pv.editar || !d.linhas.length;
  $("#pv-editar-refrao").classList.toggle("escondido", semEditar || pv.modo === "refrao");
  $("#pv-editar-letra").classList.toggle("escondido", semEditar || pv.modo === "letra");
  $("#pv-letra-editor").classList.toggle("escondido", pv.modo !== "letra");
  $("#pv-ref-editor").classList.toggle("escondido", pv.modo !== "refrao");
  $("#pv-ref-auto").classList.toggle("escondido", !d.refrao_manual);
  const semRefrao = pv.refrao !== undefined ? !!pv.refrao?.sem : d.refrao_manual && d.refrao_idx == null;
  $("#pv-ref-sem").classList.toggle("escondido", semRefrao);
  $("#pv-editar-refrao").textContent = pv.refrao === null ? "✏ Refrão automático ao salvar (mudar)" : semRefrao ? "✏ Sem refrão (mudar)" : d.refrao_idx == null ? "✏ Marcar refrão" : "✏ Editar refrão";
  if (!ed) return;
  const nome = ed.lista.length > 1 || ed.k > 0 ? `refrão ${ed.k + 1}` : "refrão";
  $("#pv-ref-dica").textContent = atual.idx == null ? `Toque na primeira linha do ${nome}.`
    : ed.falta ? "Agora toque na última linha (ou deixe só esta)."
    : `${atual.n} linha${atual.n > 1 ? "s" : ""} no ${nome}. Para mudar, toque na nova primeira linha.`;
  $("#pv-ref-mais").disabled = ed.k >= ed.lista.length;
  $("#pv-ref-lista").innerHTML = ed.lista.length < 2 && ed.k < ed.lista.length ? "" : ed.lista.map((r, q) =>
    `<span class="pv-ref-ficha${q === ed.k ? " ativa" : ""}"><button type="button" data-ref="${q}" title="Mudar este refrão">${q + 1} · ${mmss(d.linhas[r.idx].t)}</button>`
    + `<button type="button" data-tirar="${q}" title="Tirar este refrão" aria-label="Tirar o refrão ${q + 1}">✕</button></span>`).join("");
}
// refrão escolhido ou em edição: até o fim da última linha (de 5 a 30 s); achado sozinho: 20 s
function duracaoRefrao(ini) {
  if (!pv.edicao && !pv.dados.refrao_manual) return 20;
  const { idx, n } = refraoDaTela(), L = pv.dados.linhas, ultima = L[idx + n - 1];
  const fim = Math.min(L[idx + n]?.t ?? Infinity, ultima.t + 8) + 1;
  return Math.max(5, Math.min(30, Math.round((fim - ini) * 10) / 10));
}
function redesenharRefrao() {
  const caixa = $("#pv-letra"), y = caixa.scrollTop;
  renderPvLetra();
  mostrarBotoesRefrao();
  caixa.scrollTop = y;
}
function marcarLinhaRefrao(i) {
  const ed = pv?.edicao;
  if (!ed || pv.modo !== "refrao") return;
  pararTrecho();
  const atual = ed.lista[ed.k];
  if (ed.falta && atual) { // segundo toque: a outra ponta (pode ser para cima ou para baixo)
    const de = Math.min(atual.idx, i), ate = Math.max(atual.idx, i);
    ed.lista[ed.k] = { idx: de, n: ate - de + 1 };
    ed.falta = false;
  } else {
    ed.lista[ed.k] = { idx: i, n: 1 };
    ed.falta = true;
  }
  redesenharRefrao();
  $(`#pv-letra p[data-i="${i}"]`)?.focus({ preventScroll: true });
}
$("#pv-letra").addEventListener("click", (ev) => { const p = ev.target.closest("p[data-i]"); if (p) marcarLinhaRefrao(Number(p.dataset.i)); });
$("#pv-letra").addEventListener("keydown", (ev) => {
  const p = ev.target.closest("p[data-i]");
  if (p && pv?.edicao && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); marcarLinhaRefrao(Number(p.dataset.i)); }
});
$("#pv-editar-refrao").addEventListener("click", () => {
  if (!pv?.dados) return;
  pararTrecho();
  inteira.pause();
  pv.modo = "refrao";
  if (!pv.edicao) {
    pv.refrao = undefined;
    pv.edicao = { lista: refroesDaTela(), k: 0, falta: false };
    pv.edicao.antes = linhasDoRefrao(pv.edicao.lista);
  }
  redesenharRefrao();
  $("#pv-letra .refrao")?.scrollIntoView({ block: "center", behavior: "smooth" });
});
$("#pv-ref-mais").addEventListener("click", () => {
  if (!pv?.edicao) return;
  pararTrecho();
  Object.assign(pv.edicao, { k: pv.edicao.lista.length, falta: false });
  redesenharRefrao();
});
$("#pv-ref-lista").addEventListener("click", (ev) => {
  const ed = pv?.edicao, tirar = ev.target.closest("[data-tirar]"), ver = ev.target.closest("[data-ref]");
  if (!ed || (!tirar && !ver)) return;
  pararTrecho();
  if (tirar) ed.lista.splice(Number(tirar.dataset.tirar), 1);
  Object.assign(ed, { k: ver ? Number(ver.dataset.ref) : Math.max(0, ed.lista.length - 1), falta: false });
  redesenharRefrao();
  if (ver) $(`#pv-letra p[data-i="${ed.lista[ed.k].idx}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
});
$("#pv-ref-cancelar").addEventListener("click", () => { if (!pv) return; pararTrecho(); pv.edicao = pv.modo = null; redesenharRefrao(); });
// ---- corrigir a letra (Admin): texto, linhas a mais ou a menos; ao salvar, o servidor refaz a sincronia com a voz
const linhaMudou = (l) => (l.i == null ? !!l.texto.trim() : l.texto.trim() !== pv.dados.linhas[l.i].texto);
$("#pv-editar-letra").addEventListener("click", () => {
  if (!pv?.dados) return;
  pararTrecho();
  pv.modo = "letra";
  pv.textos ||= pv.dados.linhas.map((l, i) => ({ i, t: l.t, texto: l.texto }));
  redesenharRefrao();
});
$("#pv-letra").addEventListener("input", (ev) => {
  const l = pv?.textos?.[ev.target.dataset.l];
  if (!l) return;
  l.texto = ev.target.value;
  ev.target.classList.toggle("mudou", linhaMudou(l));
});
$("#pv-letra").addEventListener("click", (ev) => {
  if (!pv?.textos || pv.modo !== "letra") return;
  const ouvir = ev.target.closest("[data-ouvir]"), mais = ev.target.closest("[data-mais]");
  if (ouvir) return ouvirInteira(pv.textos[ouvir.dataset.ouvir].t - 0.5);
  if (!mais) return;
  const k = Number(mais.dataset.mais), ant = pv.textos[k]?.t, prox = pv.textos[k + 1]?.t;
  // tempo de partida; ao salvar, a voz da música diz o certo
  const t = ant == null ? Math.max(0, prox - 3) : prox == null ? ant + 3 : Math.min(ant + 3, (ant + prox) / 2);
  pv.textos.splice(k + 1, 0, { i: null, t: Math.round(t * 100) / 100, texto: "" });
  redesenharRefrao();
  $(`#pv-letra input[data-l="${k + 1}"]`)?.focus();
});
$("#pv-letra").addEventListener("keydown", (ev) => { // Enter: linha seguinte
  if (ev.key === "Enter" && ev.target.dataset.l != null) $(`#pv-letra input[data-l="${Number(ev.target.dataset.l) + 1}"]`)?.focus();
});
const letraMudou = () => !!pv?.textos?.some(linhaMudou);
$("#pv-letra-cancelar").addEventListener("click", () => { if (!pv) return; inteira.pause(); pv.textos = pv.modo = null; redesenharRefrao(); });
async function salvarLetraEditada() {
  const r = await salvarNaLetra({ antes: pv.dados.linhas.map((l) => l.texto), linhas: pv.textos }), s = r.sincronia || {};
  if (s.rodando) { // o Catálogo mostra "Letra sincronizando…" até terminar
    tarefas["letra-" + pv.musica.id] = { tipo: "letra", estado: "rodando", titulo: pv.musica.titulo, musica: pv.musica.id };
    vigiarTarefas();
  } else await carregarTudo();
  return "Letra salva. " + (s.rodando ? "Sincronizando com a voz…"
    : s.motivo ? `Os tempos ficaram como estavam: ${s.motivo}.`
    : s.ajustadas ? `Sincronia refeita: ${s.ajustadas} de ${s.linhas} linhas mudaram de tempo.` : "A sincronia já estava certa.");
}
function salvarRefrao() {
  const lista = pv.edicao?.lista;
  if (!lista) return salvarNaLetra({ refrao: pv.refrao });
  if (!lista.length) return salvarNaLetra({ refrao: { sem: true } }); // tirou todos
  const [primeiro, ...outros] = lista.map((r) => ({ indice: r.idx, linhas: pv.dados.linhas.slice(r.idx, r.idx + r.n).map((l) => l.texto) }));
  return salvarNaLetra({ refrao: { ...primeiro, outros } });
}
async function salvarNaLetra(corpo) {
  const id = pv.musica.id, r = await api(`/api/letra/${id}`, { corpo });
  if ("refrao" in corpo) { pv.edicao = null; pv.refrao = undefined; } else pv.textos = null; // já está salvo
  pv.modo = null;
  pv.dados = await api(`/api/previa/${id}`);
  if (estadoPalco?.id === id && palcoVivo()) usarLetra(await api(`/api/letra/${id}`)); // tocando agora: a luz do refrão já muda
  return r;
}
const escolherRefrao = (refrao) => { if (!pv?.edicao) return; pararTrecho(); pv.edicao = pv.modo = null; pv.refrao = refrao; redesenharRefrao(); };
$("#pv-ref-sem").addEventListener("click", () => escolherRefrao({ sem: true }));
$("#pv-ref-auto").addEventListener("click", () => escolherRefrao(null));

// ---- nome do tom: "Sol maior (G)"; com o tom mudado, o tom novo e quantos meios-tons
const NOTAS = ["Dó", "Dó♯", "Ré", "Mi♭", "Mi", "Fá", "Fá♯", "Sol", "Lá♭", "Lá", "Si♭", "Si"];
const CIFRAS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function nomeTom(ton, desloc = 0) {
  if (!ton) return null;
  const k = (((ton.tonica + desloc) % 12) + 12) % 12;
  return { nome: `${NOTAS[k]} ${ton.modo}`, cifra: CIFRAS[k] + (ton.modo === "menor" ? "m" : "") };
}
const meiosTons = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
// o valor ao lado de "TOM:": a cifra (D, Eb…) ou, sem tom detectado, os meios-tons
const valorTom = (ton, n) => nomeTom(ton, n)?.cifra ?? meiosTons(n);
// "E (+2)", "D (original)"; sem tom detectado: "+2 meios-tons" / "original"
function tomCurto(ton, n) {
  const c = nomeTom(ton, n)?.cifra;
  if (c) return `${c} (${n ? meiosTons(n) : "original"})`;
  return n ? `${meiosTons(n)} ${Math.abs(n) === 1 ? "meio-tom" : "meios-tons"}` : "original";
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
  document.getElementById("pv-tom-cifra").textContent = valorTom(ton, n);
  document.getElementById("pv-tom").textContent = agora ? `${agora.nome} ·` : "";
  document.getElementById("pv-tom-sub").textContent = agora
    ? (n ? `${textoMeiosTons(n)} · original: ${orig.nome} (${orig.cifra})` : "tom original da música")
    : textoMeiosTons(n);
  document.getElementById("pv-tom-original").classList.toggle("escondido", !n);
}

function pararTrecho() {
  $("#pv-audio").pause();
  if (pv) pv.parte = null;
  $("#pv-ouvir-inicio").classList.remove("tocando");
  $("#pv-ouvir-refrao").classList.remove("tocando");
  document.querySelectorAll("#pv-letra .tocando-agora").forEach((x) => x.classList.remove("tocando-agora"));
}
async function ouvirTrecho(parte) {
  inteira.pause();
  const a = $("#pv-audio");
  if (!pv?.dados) return;
  if (pv.parte === parte) return pararTrecho();
  pararTrecho();
  const d = pv.dados;
  const t = parte === "refrao" ? d.linhas[refraoDaTela().idx].t : d.inicio ?? 0;
  const ini = Math.max(0, Math.round((t - 1.2) * 10) / 10), dur = parte === "refrao" ? duracaoRefrao(ini) : 15;
  pv.parte = parte;
  pv.ini = ini;
  const vez = ++seqTrecho;
  const botao = $(parte === "refrao" ? "#pv-ouvir-refrao" : "#pv-ouvir-inicio");
  botao.classList.add("tocando");
  const aviso = $("#pv-aviso-trecho");
  aviso.textContent = "Carregando…";
  if (!WEB) a.src = `/api/trecho/${pv.musica.id}?ini=${ini}&dur=${dur}&tom=${pv.tom}`;
  try {
    if (WEB) await tocarTrecho(a, pv.musica.id, parte, pv.tom, () => vez === seqTrecho && !!pv?.parte);
    else await a.play();
    if (vez === seqTrecho) aviso.textContent = "";
  } catch (e) {
    if (vez === seqTrecho && e.name !== "AbortError") { aviso.textContent = "Não consegui tocar o trecho."; pararTrecho(); }
  }
}
$("#pv-audio").addEventListener("ended", pararTrecho);
$("#pv-audio").addEventListener("error", () => {
  if (pv?.parte) { $("#pv-aviso-trecho").textContent = "Não consegui buscar o trecho."; pararTrecho(); }
});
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
function mudarPvTom(dt) {
  if (!pv) return;
  pv.tom = Math.max(-12, Math.min(12, pv.tom + dt));
  pv.tomMexido = true;
  desenharTom(pv);
  if (pv.parte) { const parte = pv.parte; pv.parte = null; ouvirTrecho(parte); } // toca de novo no tom novo
}
$("#pv-tom-menos").addEventListener("click", () => mudarPvTom(-1));
$("#pv-tom-mais").addEventListener("click", () => mudarPvTom(1));
$("#pv-tom-original").addEventListener("click", () => pv && mudarPvTom(-pv.tom));
// música do catálogo: procurar karaokês dela no YouTube (fecha a prévia e mostra os resultados)
$("#pv-outras").addEventListener("click", () => {
  if (!pv?.musica) return;
  const m = pv.musica;
  $("#dlg-previa").close();
  mostrarTela("tela-buscar");
  $("#campo-busca").value = `${m.titulo} ${(m.artista || "").replace(/\s*&\s*/g, " ")}`.trim();
  soKaraoke = true;
  renderLista();
  buscarYouTube(true);
  window.scrollTo({ top: 0, behavior: "smooth" });
});
$("#dlg-previa").addEventListener("close", () => { pararTrecho(); inteira.pause(); });
async function confirmarPrevia(acao) {
  if (!pv) return;
  const nome = $("#pv-nome").value.trim();
  if (acao === "fila" && !nome) { $("#pv-nome").focus(); return toast("Escreva quem vai cantar"); }
  if (nome) lembrarNome(nome);
  const { musica, yt, tom } = pv;
  if (acao === "cantar") {
    // abre a janela do palco ainda dentro do clique (senão o navegador bloqueia)
    $("#dlg-previa").close();
    if (musica) {
      musica.tom = tom;
      api(`/api/tom/${musica.id}`, { corpo: { tom } }).catch(() => {});
      abrirPalco(musica.id, { cantor: nome, tom });
    } else abrirYouTube(yt.id, yt.titulo, nome);
    limparBusca();
    return;
  }
  try {
    const alvo = musica ? { musica: musica.id } : { youtube: { id: yt.id, titulo: yt.titulo, canal: yt.canal } };
    const r = await api("/api/fila/adicionar", { corpo: { nome, ...alvo, ...(musica ? { tom } : {}) } });
    if (musica) musica.tom = tom;
    $("#dlg-previa").close();
    toast(`${nome} é o número ${r.posicao} da fila`);
    atualizarFila();
    limparBusca();
  } catch (e) { toast(e.message); }
}
$("#pv-cantar").addEventListener("click", () => confirmarPrevia("cantar"));
$("#pv-fila").addEventListener("click", () => confirmarPrevia("fila"));
$("#pv-nome").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); confirmarPrevia("fila"); } });

// Enter: catálogo primeiro; se não houver, primeiro resultado do YouTube
async function cantarPrimeiro() {
  let li = $("#lista-res .item");
  if (!li) { await buscarYouTube(); li = $("#lista-res .item"); }
  const alvo = li && alvoDaLinha(li);
  if (alvo) abrirPrevia(alvo);
}
// link do YouTube colado na busca de "Importar músicas": baixa aquele vídeo (ou abre no palco, sem download)
async function baixarLinkYouTube(id) {
  if (!podeBaixar()) return abrirYouTube(id, "Vídeo do YouTube");
  try {
    await api("/api/youtube/baixar", { corpo: { id, titulo: "", canal: "", instrumental: false } });
    tarefas["yt-" + id] = { tipo: "download", estado: "rodando", progresso: 0, titulo: "Vídeo do YouTube" };
    $("#imp-banda-nome").value = "";
    toast("Baixando para o catálogo…", 4000);
    vigiarTarefas();
  } catch (e) { toast(e.message); }
}

let ytAtual = null;
const YT = "https://www.youtube.com";
addEventListener("message", (ev) => {
  if (ev.origin !== YT || !ytAtual || ytAtual.acabou || ev.source !== $("#yt-player").contentWindow) return;
  let d;
  try { d = JSON.parse(ev.data); } catch { return; }
  const fim = (d.event === "onStateChange" ? d.info : d.info?.playerState) === 0, erro = d.event === "onError";
  if (!fim && !erro) return;
  const este = ytAtual;
  este.acabou = true;
  if (erro) toast("O dono deste vídeo não deixa tocar fora do YouTube.", 6000);
  if (fim) canal?.postMessage({ tipo: "yt-fim", id: este.id }); // a janela principal fecha a conta da nota, se estava ouvindo
  este.fechar = setTimeout(() => { if (ytAtual === este) fecharYouTube(); }, erro ? 6000 : 2500);
});
let tomDoCelular = () => {}; // a janela principal troca: o cantor mudou o tom do vídeo pelo celular
let pedirSomEAbrir = (id, abrir) => abrir(); // a janela principal troca: pede o som do palco antes de o vídeo começar
function abrirYouTube(id, titulo, cantor = "") {
  if (!MODO_PALCO) { mostrarTela("tela-palco"); pedirSomEAbrir(id, () => enviarPalco({ tipo: "youtube", id, titulo, cantor })); return; }
  ytAtual = { id, titulo, inicio: Date.now() };
  ytTom = null; // até a janela principal dizer
  cantorAtual = cantor;
  $("#yt-player").outerHTML = `<iframe id="yt-player" src="https://www.youtube.com/embed/${id}?autoplay=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(location.origin)}"
    allow="autoplay; fullscreen; encrypted-media" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  // pede ao player que avise quando o vídeo acabar (ou não puder tocar): aí a fila anda sozinha
  $("#yt-player").addEventListener("load", (e) => e.target.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: "yt-player", channel: "widget" }), YT));
  $("#yt-titulo").textContent = cantor ? `🎤 ${cantor} — ${titulo}` : titulo;
  mostrarTela("palco-yt");
}
// a nota chegou da janela principal (nota-video.js): aparece por cima do vídeo que acabou
function mostrarNotaVideo(d) {
  const este = ytAtual;
  if (!este?.acabou || este.id !== d.id) return;
  clearTimeout(este.fechar);
  garantirAudio();
  $("#palco-yt").append($("#resultado"));
  const dura = 12000 + desenharResultado(d.nota, d.partes, d.total, "recorde-video:" + d.id);
  $("#resultado-recorde").textContent += ` • nota aproximada${d.tom ? `, pelo tom ${d.tom}` : ""}`;
  este.fechar = setTimeout(() => { if (ytAtual === este) fecharYouTube(); }, dura);
}
function fecharYouTube() {
  if (!MODO_PALCO) { if (palcoVivo()) canal.postMessage({ tipo: "parar" }); return; }
  $("#resultado").classList.add("escondido");
  $("#palco").append($("#resultado"));
  $("#yt-player").outerHTML = `<div id="yt-player"></div>`;
  ytAtual = null;
  cantorAtual = "";
  mostrarTela(abaAtual);
  setTimeout(verificarFila, 300);
}
$("#yt-voltar").addEventListener("click", fecharYouTube);

// ================================================================ tarefas (Demucs / download)
let vigia = null;
let vigiaOcupada = false;
function vigiarTarefas() {
  if (!MODO_PALCO && canal) canal.postMessage({ tipo: "vigiar" }); // o palco também acompanha (nota pronta, voz tirada)
  if (vigia) return;
  vigia = setInterval(async () => {
    if (vigiaOcupada) return;
    vigiaOcupada = true;
    try { await passoVigia(); } finally { vigiaOcupada = false; }
  }, 1500);
}
async function passoVigia() {
  {
    const antes = tarefas;
    tarefas = await api("/api/tarefas").catch(() => tarefas);
    let mudouCatalogo = false;
    for (const [k, t] of Object.entries(tarefas)) {
      const velho = antes[k];
      if (t.estado !== velho?.estado && (t.estado === "ok" || t.estado === "erro")) {
        if (t.tipo === "letra") {
          toast(`"${t.titulo}": ` + (t.motivo ? `os tempos ficaram como estavam: ${t.motivo}.` : "letra sincronizada."), 6000);
          if (estadoPalco?.id === t.musica && palcoVivo()) api(`/api/letra/${t.musica}`).then(usarLetra).catch(() => {}); // tocando agora
        } else if (t.estado === "erro") { toast(`Falhou: ${t.mensagem}`, 6000); }
        else if (t.tipo === "download") {
          toast(`Pronto: "${t.titulo}" está no catálogo`, 5000);
        }
        mudouCatalogo = true;
        if (t.tipo === "demucs" && t.estado === "ok" && tocando && tocando.id === k) {
          if (!tocando.instr_separado) vozRemovida();
          carregarMelodia().then(() => { if (melodia && notaPermitida()) toast("Nota pronta! Ligue o 🎤 para pontuar.", 4000); });
        }
      }
    }
    if (mudouCatalogo) await carregarTudo();
    else renderLista();
    if (tocando) atualizarFaixaInstr();
    resultadosYT.forEach((v) => { const t = tarefas["yt-" + v.id]; if (t?.estado === "ok" && t.musica) v.no_catalogo = t.musica; });
    if (resultadosYT.length) renderResultados();
    if (fila.some((x) => x.estado === "baixando")) renderFila();
    if ($("#tela-admin").classList.contains("ativa")) {
      await lerEstadoFila();
      renderFilaNota();
    }
    if (!Object.values(tarefas).some((t) => t.estado === "rodando" || t.estado === "fila")) {
      clearInterval(vigia);
      vigia = null;
    }
  }
}

// ================================================================ letras
const VOZES = { "1": 1, v1: 1, m: 1, "2": 2, v2: 2, f: 2, d: 3, j: 3, juntos: 3, todos: 3 };
const PREFIXO_VOZ = /^\(?\s*(v1|v2|juntos|todos|[12mfdj])\s*[:)]\s+/i;
// ouvidas: "palavras_tempo" da letra (palavras_tempo.py) = [[hora da linha, texto, [[início, fim]… de cada palavra]]…]
function parseLRC(texto, duracao, ouvidas) {
  const naVoz = new Map((ouvidas || []).map(([t, x, ps]) => [`${t.toFixed(2)}|${x}`, ps]));
  let offsetTag = 0;
  const brutas = [];
  for (const linha of (texto || "").split(/\r?\n/)) {
    const off = linha.match(/^\[offset:\s*([+-]?\d+)\]/i);
    if (off) { offsetTag = Number(off[1]) / 1000; continue; }
    const tempos = [];
    let resto = linha;
    let m;
    while ((m = resto.match(/^\[(\d+):(\d+(?:[.:]\d+)?)\]/))) {
      tempos.push(Number(m[1]) * 60 + Number(m[2].replace(":", ".")));
      resto = resto.slice(m[0].length);
    }
    for (const t of tempos) brutas.push({ t: t - offsetTag, bruto: resto });
  }
  brutas.sort((a, b) => a.t - b.t);

  const linhas = [];
  let estrofe = 0, vazioAntes = false;
  brutas.forEach((b, i) => {
    let textoLimpo = b.bruto.replace(/<\d+:\d+(?:\.\d+)?>/g, "").replace(/\s+/g, " ").trim();
    if (!textoLimpo) { vazioAntes = true; return; } // linha vazia = pausa instrumental
    // dueto: "1:", "2:", "M:", "F:", "D:" ou "Juntos:" no começo da linha dizem quem canta
    let voz = 0;
    const pv = textoLimpo.match(PREFIXO_VOZ);
    if (pv) {
      voz = VOZES[pv[1].toLowerCase()];
      textoLimpo = textoLimpo.slice(pv[0].length);
      b = { ...b, bruto: b.bruto.replace(/^((?:<[^>]*>)?\s*)\(?\s*[^:)]+[:)]\s*/, "$1") };
    }
    const ant = linhas[linhas.length - 1];
    if (ant && (vazioAntes || b.t - ant.fim >= 2.5)) estrofe++;
    vazioAntes = false;
    const prox = brutas[i + 1]?.t ?? duracao ?? b.t + 6;
    const chars = textoLimpo.length;
    const estimado = Math.max(2.5, chars * 0.12);
    const fim = prox - b.t <= estimado + 2.5 ? prox : b.t + estimado;

    // palavras: usa tempos <mm:ss.xx> se houver, depois a hora em que cada uma foi ouvida na voz (se a linha não mudou),
    // senão divide pelo tamanho
    let palavras = [];
    if (/<\d+:\d+/.test(b.bruto)) {
      const partes = b.bruto.split(/<(\d+:\d+(?:\.\d+)?)>/);
      let tAtual = b.t;
      for (let k = 0; k < partes.length; k++) {
        if (k % 2 === 1) { const [mm, ss] = partes[k].split(":"); tAtual = Number(mm) * 60 + Number(ss) - offsetTag; continue; }
        for (const w of partes[k].split(/(?<=\s)/)) if (w.trim()) palavras.push({ texto: w, t: tAtual });
      }
      palavras.forEach((p, k) => { p.fim = palavras[k + 1]?.t ?? fim; });
    } else {
      const ws = textoLimpo.split(" "), horas = naVoz.get(`${b.t.toFixed(2)}|${textoLimpo}`);
      const total = ws.reduce((s, w) => s + w.length + 1, 0);
      let acum = 0;
      const dur = (fim - b.t) * 0.92;
      palavras = ws.map((w, k) => {
        const ini = b.t + (acum / total) * dur;
        acum += w.length + 1;
        const h = horas?.length === ws.length ? horas[k] : null;
        return { texto: w + (k < ws.length - 1 ? " " : ""), t: h ? b.t + h[0] : ini, fim: h ? b.t + h[1] : b.t + (acum / total) * dur };
      });
    }
    linhas.push({ inicio: b.t, fim, texto: textoLimpo, palavras, voz, estrofe });
  });
  return linhas;
}

// ================================================================ vídeo do karaokê
// O vídeo (sem som, com a letra na tela) segue o relógio do áudio; o áudio passa pelo SoundTouch e troca de tom.
let letraNerdoke = false, videoChecado = 0;
const video = $("#video-karaoke");
function abrirVideo(m) {
  letraNerdoke = false;
  const comVideo = !!m.video;
  $("#palco").classList.toggle("com-video", comVideo);
  $("#palco").classList.remove("letra-nerdoke");
  if (comVideo) {
    pararFundo();
    video.src = `/api/video/${m.id}`;
    video.load();
  } else {
    pararVideo();
    iniciarFundo();
  }
}
function pararVideo() {
  video.pause();
  video.removeAttribute("src");
  video.load();
  $("#palco").classList.remove("com-video", "letra-nerdoke");
}
function sincronizarVideo(t) {
  if (!video.getAttribute("src") || video.readyState < 1) return;
  if (rodando && video.paused) video.play().catch(() => {});
  if (!rodando && !video.paused) video.pause();
  const agora = performance.now();
  if (agora - videoChecado < 250) return;
  videoChecado = agora;
  const alvo = Math.min(t, (video.duration || t) - 0.05);
  const dif = video.currentTime - alvo;
  if (Math.abs(dif) > 0.25 || (!rodando && Math.abs(dif) > 0.05)) {
    video.playbackRate = 1;
    video.currentTime = alvo;
  } else if (rodando && Math.abs(dif) > 0.08) {
    // corrige devagar, sem pulo, e volta sozinho para a velocidade normal (mesmo com a janela escondida)
    video.playbackRate = dif > 0 ? 0.97 : 1.03;
    clearTimeout(videoTaxaTimer);
    videoTaxaTimer = setTimeout(() => { video.playbackRate = 1; }, Math.min(1500, Math.abs(dif) / 0.03 * 1000));
  }
}
let videoTaxaTimer = null;
// Com a janela do palco minimizada ou coberta, o navegador para de desenhar os quadros (requestAnimationFrame);
// o relógio abaixo continua corrigindo o vídeo pelo áudio.
setInterval(() => { if (tocando && video.getAttribute("src")) sincronizarVideo(tempoAtual()); }, 300);
function alternarLetraNerdoke() {
  if (!tocando?.video) return toast("Sem vídeo: a letra do nerdookê já está na tela", 2500);
  if (!linhas.length && !letraSimples) return toast("Esta música não tem letra para mostrar", 2500);
  letraNerdoke = !letraNerdoke;
  $("#palco").classList.toggle("letra-nerdoke", letraNerdoke);
  toast(letraNerdoke ? "Letra do nerdookê por cima do vídeo" : "Só a letra do vídeo", 1800);
}

// ================================================================ fundo (slideshow)
let fundoTimer = null, fundoLista = [], fundoIdx = 0, camadaAtiva = 0, seqFundo = 0;
async function iniciarFundo() {
  pararFundo();
  const vez = ++seqFundo;
  try { fundoLista = await api("/api/fundos"); } catch { fundoLista = []; }
  if (vez !== seqFundo || !tocando) return; // a música fechou (ou outra abriu) enquanto isso
  fundoLista.sort(() => Math.random() - 0.5);
  fundoIdx = 0;
  trocarFundo();
  fundoTimer = setInterval(trocarFundo, 10000);
}
function pararFundo() { clearInterval(fundoTimer); fundoTimer = null; seqFundo++; }
function trocarFundo() {
  const url = fundoLista.length
    ? fundoLista[fundoIdx++ % fundoLista.length]
    : `https://picsum.photos/seed/vk${Math.floor(Math.random() * 1e6)}/1920/1080`;
  const camadas = document.querySelectorAll("#fundo .camada");
  const img = new Image();
  img.onload = () => {
    camadaAtiva = 1 - camadaAtiva;
    const nova = camadas[camadaAtiva];
    nova.classList.remove("gradiente");
    nova.style.backgroundImage = `url("${url}")`;
    nova.classList.add("visivel");
    camadas[1 - camadaAtiva].classList.remove("visivel");
  };
  img.onerror = () => { // sem internet e sem fundos locais: gradiente animado
    camadas[0].style.backgroundImage = "";
    camadas[0].classList.add("gradiente", "visivel");
    camadas[1].classList.remove("visivel");
    pararFundo();
  };
  img.src = url;
}

// ================================================================ player
const BUFFER = 4096;
const LAG_SOUNDTOUCH = 21500; // amostras
let ctx = null, ganho = null, shifter = null, nivel = null;
let tocando = null;        // música atual (resumo do catálogo)
let linhas = [], letraSimples = "", sinc = 0;
let semitons = 0, versao = "instrumental", rodando = false;
let ancora = { pos: 0, quando: 0 };
let idxExibido = -2, raf = null, terminou = false, fimTimer = null;

// a música "toca" mas o navegador segurou o som (janela sem clique ainda)
const somPreso = () => !!(tocando && rodando && ctx && ctx.state !== "running");
function garantirAudio() {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" });
    ganho = ctx.createGain();
    ganho.gain.value = $("#volume").value / 100;
    ganho.connect(ctx.destination);
    // nível da música (medido no servidor) + limitador: as gravações antigas e baixas sobem sem estourar
    nivel = ctx.createGain();
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    nivel.connect(lim);
    lim.connect(ganho);
    if (MODO_PALCO) carregarSons(ctx).then((s) => { sonsNota = s; });
  }
  if (ctx.state === "suspended") ctx.resume();
}

// ---- voz-guia: a voz original (separada pelo Demucs) bem baixinha, misturada ao instrumental
let cacheAudio = { id: null, instr: null, voz: null };
const decodificar = async (url) => {
  if (WEB) return ctx.decodeAudioData(await baixarMusica(url));
  const r = await fetch(url);
  if (!r.ok) throw new Error("não achei o áudio");
  return ctx.decodeAudioData(await r.arrayBuffer());
};
const guiaPossivel = () => !!(tocando?.instr_separado && versao === "instrumental");
async function montarAudio() {
  const id = tocando.id; // fixa a música: o tocando pode trocar enquanto o áudio chega
  if (WEB && versao === "original" && tocando.instr_separado) { // no site não há o arquivo original: ele é refeito aqui
    const [i, v] = await Promise.all(["instrumental", "voz"].map((x) => decodificar(`/api/audio/${id}?versao=${x}`)));
    return misturar(ctx, i, v, 1);
  }
  if (!(status.voz_guia && guiaPossivel())) return decodificar(`/api/audio/${id}?versao=${versao}`);
  if (cacheAudio.id !== id) {
    const [instr, voz] = await Promise.all([decodificar(`/api/audio/${id}?versao=instrumental`),
      decodificar(`/api/audio/${id}?versao=voz`).catch(() => null)]);
    if (tocando?.id !== id) return instr; // trocou de música: quem pediu descarta
    cacheAudio = { id, instr, voz };
  }
  const { instr, voz } = cacheAudio;
  if (!voz) return instr;
  const g = (status.volume_guia ?? 35) / 100 * 0.6; // 100% = voz bem presente, mas ainda abaixo do original
  return misturar(ctx, instr, voz, g);
}
// troca o áudio no meio da música (guia, com/sem voz) e segue de onde estava. Se pedirem outra troca enquanto esta
// carrega, vale a última; se falhar, a música continua com o áudio de antes
let retomar = false;
async function trocarAudio() {
  retomar ||= rodando;
  const pos = tempoAtual(), meu = seqAudio + 1;
  let ok = true;
  try { if (!await carregarAudio(pos)) return true; } // outra troca (ou outra música) tomou o lugar
  catch (e) {
    if (meu !== seqAudio || !tocando) return true;
    toast("Não consegui trocar o áudio: " + e.message, 5000);
    ok = false;
  }
  if (retomar) { retomar = false; tocar(); }
  return ok;
}
let guiaTimer = null;
function aplicarGuia(on, vol, salvar = true) {
  ajusteDoAdmin({ voz_guia: !!on, ...(vol != null ? { volume_guia: vol } : {}) });
  if (salvar) { const a = doAdmin || status; api("/api/config", { corpo: { voz_guia: a.voz_guia, volume_guia: a.volume_guia ?? 35 } }).catch(() => {}); }
  mostrarGuia();
  remontarGuia();
}
function remontarGuia() {
  if (!MODO_PALCO || !tocando || !guiaPossivel() || !shifter) return;
  clearTimeout(guiaTimer); // espera parar de mexer no volume para remontar o áudio
  guiaTimer = setTimeout(() => { if (tocando && shifter) trocarAudio(); }, 250);
}
function alternarGuia(cantor = false) {
  if (tocando && !tocando.instr_separado) {
    return toast(tocando.instrumental ? "Esta versão já veio sem voz: não há voz original para a guia"
      : "A voz-guia fica disponível quando terminar de tirar a voz desta música", 3500);
  }
  if (cantor === true) { ajusteDoCantor({ voz_guia: !status.voz_guia }); remontarGuia(); } else aplicarGuia(!status.voz_guia);
  toast(status.voz_guia ? `Voz-guia ligada (${status.volume_guia ?? 35}%)` : "Voz-guia desligada", 1500);
}
function mostrarGuia() {
  const cx = document.getElementById("rc-guia"), r = document.getElementById("rc-guia-vol");
  if (!cx) return;
  cx.checked = !!status.voz_guia;
  if (r !== document.activeElement) r.value = status.volume_guia ?? 35;
  $("#rc-guia-valor").textContent = `${status.volume_guia ?? 35}%`;
  $("#rc-nota-ativa").checked = status.nota_ativa !== false;
}

// Muita gravação do YouTube termina com vários segundos mudos: a música acaba 1,5 s depois do último som.
// Nunca corta antes da última linha da letra (o instrumental pode calar enquanto o cantor termina sozinho).
let letraPedida = null; // a letra desta música chegando
const SOBRA_FINAL = 1.5;
function semSilencioFinal(buf) {
  const canais = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  // o que o PitchShifter usa de um AudioBuffer
  const ate = (n, dados) => ({ numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate, length: n,
    duration: n / buf.sampleRate, getChannelData: (c) => dados[c] });
  if (tocando.corte != null && tocando.corte < buf.duration) { // corte do Admin: vale exatamente, com o som sumindo no fim
    const n = Math.round(tocando.corte * buf.sampleRate), some = Math.min(n, buf.sampleRate);
    return ate(n, canais.map((x) => {
      const y = x.slice(0, n); // cópia: o áudio guardado fica inteiro
      for (let i = 0; i < some; i++) y[n - 1 - i] *= i / some;
      return y;
    }));
  }
  const bloco = Math.round(buf.sampleRate / 20);
  let pico = 0;
  for (const x of canais) for (let i = 0; i < x.length; i += 7) pico = Math.max(pico, Math.abs(x[i]));
  const limiar = pico * 0.004; // −48 dB do pico (conferido no catálogo inteiro: não corta nenhuma palavra cantada)
  let fim = buf.length;
  const mudo = (b) => canais.every((x) => { for (let i = Math.max(0, b - bloco); i < b; i++) if (Math.abs(x[i]) > limiar) return false; return true; });
  while (fim > 0 && mudo(fim)) fim -= bloco;
  if (fim <= 0) return buf; // áudio todo mudo: não mexe
  const ultima = linhas.findLast((l) => l.texto.trim() && l.inicio < fim / buf.sampleRate); // linha depois do último som não é cantada
  const n = Math.round(Math.max(fim / buf.sampleRate + SOBRA_FINAL, ultima ? ultima.inicio + 6 : 0) * buf.sampleRate);
  if (n >= buf.length - buf.sampleRate) return buf; // sobra menos de 1 s: deixa como está
  return ate(n, canais.map((x) => x.subarray(0, n)));
}

let seqAudio = 0; // só o último áudio pedido entra (o de uma música que já saiu é descartado)
async function carregarAudio(posicao = 0) {
  const meu = ++seqAudio, id = tocando.id;
  $("#carregando").classList.remove("escondido");
  pausar();
  try {
    const inteiro = await montarAudio();
    await letraPedida;
    if (meu !== seqAudio || tocando?.id !== id) return false;
    const buf = semSilencioFinal(inteiro);
    if (rodando) { retomar = true; pausar(); } // apertaram ▶ enquanto carregava
    if (shifter) { shifter.off(); try { shifter.disconnect(); } catch {} }
    terminou = false;
    shifter = new PitchShifter(ctx, buf, BUFFER, () => { terminou = true; });
    shifter.pitchSemitones = semitons;
    tocando.duracaoReal = buf.duration;
    $("#t-total").textContent = mmss(buf.duration);
    if (posicao > 0) buscar(posicao);
    ancora = { pos: posicao, quando: performance.now() };
    return true;
  } finally {
    if (meu === seqAudio) $("#carregando").classList.add("escondido");
  }
}

function tocar() {
  if (!shifter || rodando) return;
  garantirAudio();
  if (terminou) { buscar(0); terminou = false; }
  const g = tocando?.ganho || {};
  nivel.gain.value = Math.pow(10, (g[versao] ?? g.original ?? 0) / 20);
  shifter.connect(nivel);
  rodando = true;
  document.body.classList.add("cantando");
  if (gravacao?.rec.state === "paused") gravacao.rec.resume();
  ancora = { pos: shifter.timePlayed, quando: performance.now() };
  $("#btn-play").textContent = "❚❚";
}
function pausar() {
  if (shifter && rodando) { try { shifter.disconnect(); } catch {} }
  rodando = false;
  document.body.classList.remove("cantando");
  if (gravacao?.rec.state === "recording") gravacao.rec.pause();
  $("#btn-play").textContent = "▶";
}
function buscar(seg) {
  if (!shifter) return;
  const dur = tocando.duracaoReal || 1;
  seg = Math.min(Math.max(0, seg), dur - 0.05);
  shifter.percentagePlayed = seg / dur;
  ancora = { pos: seg, quando: performance.now() };
  idxExibido = -2;
}

// tempo que está saindo na caixa de som agora (com interpolação suave)
let ultimoPos = -1;
function tempoAtual() {
  if (!shifter) return 0;
  const agora = performance.now();
  if (shifter.timePlayed !== ultimoPos) {
    ultimoPos = shifter.timePlayed;
    ancora = { pos: ultimoPos, quando: agora };
  }
  let t = ancora.pos;
  if (rodando) t += Math.min((agora - ancora.quando) / 1000, BUFFER / ctx.sampleRate * 2);
  // o SoundTouch segura o som por ~21500 amostras (medido: o som sai ~0,45 s depois do que timePlayed diz),
  // mais a saída da placa e o atraso que o usuário ajusta (TV, mesa de som, Bluetooth)
  const latencia = rodando ? LAG_SOUNDTOUCH / ctx.sampleRate + (ctx.outputLatency || ctx.baseLatency || 0)
    + (status.atraso_som || 0) / 1000 : 0;
  return Math.max(0, t - latencia);
}

let seqAbrir = 0; // só a última música pedida abre (cliques rápidos, "pular" pelo celular)
let abrindo = 0; // abrindo uma música: o aviso "próximo cantor" não pisca no meio da troca
async function abrirPalco(id, opcoes = {}) {
  if (!MODO_PALCO) { enviarPalco({ tipo: "abrir", id, opcoes }); mostrarTela("tela-palco"); return; }
  abrindo++;
  try { await abrirPalcoJa(id, opcoes); } finally { abrindo--; }
}
async function abrirPalcoJa(id, opcoes) {
  const vez = ++seqAbrir;
  if (!catalogo.some((x) => x.id === id)) await carregarTudo();
  const m = catalogo.find((x) => x.id === id);
  if (!m || vez !== seqAbrir) return;
  // o tom salvo pode ter mudado depois que esta janela leu o catálogo (celular, prévia, outra música)
  if (opcoes.tom == null) {
    try { m.tom = (await api(`/api/tom/${id}`)).tom; } catch {}
    if (vez !== seqAbrir) return;
  }
  if (ytAtual) fecharYouTube();
  clearTimeout(fimTimer);
  $("#resultado").classList.add("escondido");
  esconderProximo();
  garantirAudio();
  if (gravacao) pararGravacao();
  tocando = { ...m };
  aplicarMascote();
  cantorAtual = opcoes.cantor || "";
  duetoMapa = {};
  semitons = Number(opcoes.tom ?? m.tom ?? 0) || 0;
  versao = "instrumental";
  linhas = []; letraSimples = ""; sinc = 0; idxExibido = -2;
  mostrarContagem("");
  melodia = null;
  zerarPlacar();
  carregarMelodia();
  notaLigada = notaEscolhida(); // o microfone que falhou na música anterior ganha outra chance
  $("#cartao-titulo").textContent = m.titulo;
  $("#cartao-artista").textContent = m.artista;
  $("#cartao-cantor").textContent = cantorAtual;
  $("#cartao").classList.remove("sumido");
  ["#l-anterior", "#l-atual", "#l-proxima"].forEach((s) => ($(s).innerHTML = ""));
  $("#l-voz").classList.add("escondido"); // rótulo do dueto da música anterior
  $("#letra-simples").classList.add("escondido");
  $("#aviso-palco").classList.add("escondido");
  $("#progresso").value = 0;
  $("#t-atual").textContent = "0:00";
  mostrarTela("palco");
  atualizarTom();
  if (semitons) avisoTom(); // tom salvo fora do original: o cantor vê logo de cara
  atualizarVersao();
  atualizarFaixaInstr();
  abrirVideo(m);
  const pLetra = letraPedida = carregarLetra();
  let ok;
  try {
    ok = await carregarAudio(0);
  } catch (e) {
    if (vez !== seqAbrir || !tocando) return;
    toast("Não consegui abrir o áudio: " + e.message, 6000);
    // sem voltar sozinho, a tela ficava parada nela e a fila não andava (o aviso espera a letra, que apagaria ele)
    pLetra.then(() => { if (vez === seqAbrir && tocando && !shifter) avisoPalco("Não consegui abrir esta música. Voltando…"); });
    setTimeout(() => { if (vez === seqAbrir && tocando && !shifter) fecharPalco(); }, 6000);
    return;
  }
  await pLetra;
  if (!ok || vez !== seqAbrir) return; // outra música foi pedida enquanto esta carregava
  retomar = false;
  tocar();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(quadro);
}

function fecharPalco() {
  if (!MODO_PALCO) { if (palcoVivo()) canal.postMessage({ tipo: "parar" }); return; }
  clearTimeout(fimTimer);
  $("#resultado").classList.add("escondido");
  if (gravacao) pararGravacao();
  esconderProximo();
  pausar();
  pararVideo();
  if (shifter) { shifter.off(); shifter = null; }
  retomar = false;
  cancelAnimationFrame(raf);
  pararFundo();
  cacheAudio = { id: null, instr: null, voz: null };
  tocando = null;
  cantorAtual = "";
  voltarAoAdmin();
  mostrarTela(abaAtual); // a janela do palco continua em tela cheia entre uma música e outra
  carregarTudo().catch(() => {});
  setTimeout(verificarFila, 300);
}

async function carregarLetra() {
  const id = tocando.id;
  avisoPalco("Procurando a letra…");
  for (let vez = 1; ; vez++) {
    try {
      const l = await api(`/api/letra/${id}`, WEB ? { ms: 15000 } : {});
      if (tocando?.id === id) aplicarLetra(l); // a letra de uma música que já saiu não entra na próxima
      return;
    } catch (e) {
      if (tocando?.id !== id) return;
      if (vez === 3) return avisoPalco("Não consegui buscar a letra: " + e.message);
      await new Promise((ok) => setTimeout(ok, 1000 * vez)); // uma falha rápida da rede não deixa a música inteira sem letra
    }
  }
}

function aplicarLetra(l) {
  dicaDueto();
  sinc = Number(l.offset || 0);
  duetoMapa = l.dueto || {};
  linhas = parseLRC(l.sincronizada, tocando.duracao, l.palavras_tempo);
  chavesRefrao = new Set((l.refroes_texto || [l.refrao_texto || ""]).map(chaveLinha).filter(Boolean));
  letraSimples = linhas.length ? "" : (l.simples || "");
  idxExibido = -2;
  $("#sinc-valor").textContent = `${sinc > 0 ? "+" : ""}${sinc.toFixed(2)}s`;
  $("#letra-simples").classList.toggle("escondido", !letraSimples);
  $("#letra-simples-texto").textContent = letraSimples;
  if (linhas.length) avisoPalco("");
  else if (letraSimples) avisoPalco("Letra sem marcação de tempo: rolando automaticamente." + (WEB ? "" : " Use “Trocar” para achar uma sincronizada."));
  else avisoPalco(l.erro ? `Letra: ${l.erro}` : "Letra não encontrada." + (WEB ? "" : " Use “Trocar” para buscar ou colar uma."));
}

function avisoPalco(txt) {
  $("#aviso-palco").textContent = txt;
  $("#aviso-palco").classList.toggle("escondido", !txt);
}

let contagemAtual = "";
function mostrarContagem(txt) {
  if (txt === contagemAtual) return;
  contagemAtual = txt;
  const el = $("#contagem");
  el.textContent = txt;
  el.classList.toggle("escondido", !txt);
  el.classList.toggle("texto", txt.length > 1);
  el.classList.remove("pulso");
  void el.offsetWidth; // reinicia a animação a cada número
  if (txt) el.classList.add("pulso");
}

function htmlLinha(linha) {
  return linha.palavras.map((p) => `<span class="palavra">${esc(p.texto)}</span>`).join("");
}

// linha mostrada em destaque no tempo tl da letra (a que está sendo cantada ou a próxima)
function linhaEmDestaque(tl) {
  let i = -1; // última linha que já começou
  for (let k = 0; k < linhas.length; k++) { if (linhas[k].inicio <= tl) i = k; else break; }
  const dentro = i >= 0 && tl < linhas[i].fim + 0.6;
  return { k: dentro ? i : i + 1, dentro };
}

// a boca do mascote abre e fecha enquanto há uma linha sendo cantada
let bocaAberta = false;
function mascoteCanta(sim) {
  if (sim !== bocaAberta) document.body.classList.toggle("voz", (bocaAberta = sim));
}

function quadro() {
  raf = requestAnimationFrame(quadro);
  if (!tocando || !shifter) return;
  const t = tempoAtual();
  const dur = tocando.duracaoReal || tocando.duracao || 1;
  if (!arrastando) $("#progresso").value = Math.round((t / dur) * 1000);
  $("#t-atual").textContent = mmss(t);
  if (terminou && rodando) {
    pausar();
    if (gravacao) pararGravacao();
    const comNota = mostrarResultado();
    if (!comNota) {
      const motivo = motivoSemNota();
      toast(motivo || "Fim!", 6000);
      avisoPalco(motivo); // o toast sai na janela de controle; quem cantou olha para o palco
    }
    if (MODO_PALCO) {
      clearTimeout(fimTimer);
      fimTimer = setTimeout(() => { if (tocando && terminou && !rodando && !proximoItem) fecharPalco(); }, comNota || 6000);
    }
    setTimeout(verificarFila, 1500);
  }
  atualizarNota(t);
  sincronizarVideo(t);

  const tl = t - sinc; // tempo da letra
  // cartão com título: some quando a letra vai começar
  const primeira = linhas[0]?.inicio ?? 8;
  $("#cartao").classList.toggle("sumido", tl > Math.max(0.5, Math.min(primeira - 5, 10)));

  if (letraSimples) {
    mascoteCanta(false);
    const caixa = $("#letra-simples");
    const texto = $("#letra-simples-texto");
    const curso = Math.max(0, texto.scrollHeight - caixa.clientHeight * 0.5);
    texto.style.transform = `translateY(${-(tl / dur) * curso}px)`;
    return;
  }
  if (!linhas.length) return mascoteCanta(false);

  const { k, dentro } = linhaEmDestaque(tl);
  mascoteCanta(dentro);

  if (k !== idxExibido) {
    const seguida = k === idxExibido + 1 && idxExibido >= 0;
    idxExibido = k;
    $("#l-atual").innerHTML = linhas[k] ? htmlLinha(linhas[k]) : "";
    $("#l-proxima").innerHTML = linhas[k + 1] ? esc(linhas[k + 1].texto) : "";
    $("#l-anterior").innerHTML = dentro && linhas[k - 1] ? esc(linhas[k - 1].texto) : "";
    if (seguida) rolarLetra();
    pintarDueto(k);
    refraoPiscou = false;
  }
  // a linha pode ter aparecido antes da hora (depois de uma pausa): a luz pisca quando ela começa a ser cantada
  if (dentro && !refraoPiscou) {
    refraoPiscou = true;
    if (rodando && tl - linhas[k].inicio < 1 && chavesRefrao.has(chaveLinha(linhas[k].texto))) pulsoRefrao();
  }
  // contagem regressiva grande: no começo e na volta da voz depois de trecho instrumental
  let contagem = "";
  if (!dentro && linhas[k]) {
    const falta = linhas[k].inicio - tl;
    const fimAnterior = linhas[k - 1]?.fim ?? -10;
    if (k === 0 || linhas[k].inicio - fimAnterior >= 5) {
      if (falta > 0 && falta <= 3) contagem = String(Math.ceil(falta));
      else if (falta > 3 && falta <= 5.5) contagem = "Prepare-se…";
    }
  }
  mostrarContagem(contagem);
  // preenchimento palavra a palavra
  const linha = linhas[k];
  if (linha) {
    const spans = $("#l-atual").children;
    linha.palavras.forEach((p, n) => {
      const prog = tl <= p.t ? 0 : tl >= p.fim ? 100 : ((tl - p.t) / (p.fim - p.t)) * 100;
      if (spans[n]) spans[n].style.setProperty("--p", prog.toFixed(1) + "%");
    });
  }
}

// ---------------------------------------------------------------- controles
const tonalidadeTocando = () => tocando?.tonalidade || catalogo.find((x) => x.id === tocando?.id)?.tonalidade;
function atualizarTom() {
  // TOM: D − +  (a cifra do tom tocando; sem tom detectado, os meios-tons)
  const ton = tonalidadeTocando();
  const agora = nomeTom(ton, semitons), orig = nomeTom(ton, 0);
  $("#tom-valor").textContent = valorTom(ton, semitons);
  $("#tom-valor").title = (agora ? `${agora.nome} · ` : "") + textoMeiosTons(semitons) + (orig && semitons ? ` · original: ${orig.nome} (${orig.cifra})` : "");
  if (shifter) shifter.pitchSemitones = semitons;
}
// aviso pequeno no alto do palco (que não mostra os outros avisos): "Tom: E (+2)"
function avisoTom() {
  const texto = `Tom: ${tomCurto(tonalidadeTocando(), semitons)}`;
  toast(texto, 1800);
  const av = $("#palco-tom");
  if (!av) return;
  av.textContent = texto;
  av.classList.add("visivel");
  clearTimeout(av._t);
  av._t = setTimeout(() => av.classList.remove("visivel"), 2500);
}
// guardar = false: pedido do celular do cantor. Vale só nesta vez; não vira o tom da música para quem cantar depois
function mudarTom(d, guardar = true) {
  semitons = Math.max(-12, Math.min(12, semitons + d));
  if (tocando && guardar) {
    tocando.tom = semitons;
    const m = catalogo.find((x) => x.id === tocando.id);
    if (m) m.tom = semitons;
    api(`/api/tom/${tocando.id}`, { corpo: { tom: semitons } }).catch(() => {});
  }
  atualizarTom();
  avisoTom();
}
function atualizarVersao() {
  const b = $("#btn-versao");
  if (!tocando) return;
  if (!tocando.instr_separado) {
    b.textContent = tocando.instrumental ? "Sem voz" : "Com voz";
    b.disabled = true;
    b.title = tocando.instrumental ? "Este arquivo já é instrumental" : "Remova a voz com o Demucs para ter as duas versões";
  } else {
    b.disabled = false;
    b.textContent = versao === "instrumental" ? "Sem voz" : "Com voz";
    b.title = "Alternar entre instrumental e música original (tecla V)";
  }
}
async function alternarVersao() {
  if (!tocando?.instr_separado) return;
  versao = versao === "instrumental" ? "original" : "instrumental";
  atualizarVersao();
  const id = tocando.id;
  if (!await trocarAudio() && tocando?.id === id) { versao = versao === "instrumental" ? "original" : "instrumental"; atualizarVersao(); }
}
function atualizarFaixaInstr() {
  const f = $("#faixa-instr");
  if (!tocando) return;
  const t = tarefas[tocando.id];
  const b = $("#btn-remover-voz");
  const processando = t && (t.estado === "rodando" || t.estado === "fila");
  if (tocando.instrumental && !processando) { f.classList.add("escondido"); atualizarBotaoNota(); return; }
  f.classList.remove("escondido");
  atualizarBotaoNota();
  if (processando) {
    $("#faixa-instr-texto").textContent = t.estado === "fila" ? "Na fila para processar…"
      : `${faseTarefa(t)}${t.etapa === "voz" ? " (pode continuar cantando)" : ""}`;
    b.classList.add("escondido");
  } else {
    $("#faixa-instr-texto").textContent = status.demucs
      ? "Esta música está com a voz original."
      : "Esta música está com a voz original." + (WEB ? "" : " Instale o Demucs para removê-la (veja o LEIAME).");
    b.classList.toggle("escondido", !status.demucs);
    b.disabled = false;
  }
}
async function vozRemovida() {
  toast("Voz removida! Trocando para o instrumental…");
  tocando.instrumental = true;
  tocando.instr_separado = true;
  versao = "instrumental";
  atualizarVersao();
  atualizarFaixaInstr();
  await trocarAudio();
}
async function mudarSinc(d, msg) {
  if (!tocando) return;
  sinc = Math.round((sinc + d) * 100) / 100;
  $("#sinc-valor").textContent = `${sinc > 0 ? "+" : ""}${sinc.toFixed(2)}s`;
  toast(msg || (d > 0 ? `Letra mais tarde (${sinc.toFixed(2)}s)` : `Letra mais cedo (${sinc.toFixed(2)}s)`), msg ? 3000 : 1500);
  idxExibido = -2;
  api(`/api/letra/${tocando.id}`, { corpo: { offset: sinc } }).catch(() => {});
}
// S: "a linha começa AGORA" — acerta a letra inteira de uma vez. Vale a linha em destaque ou a
// seguinte, a que estiver mais perto. Shift+S: "a PRIMEIRA linha começa agora" (introdução diferente).
function marcarLinha(primeira = false) {
  if (!tocando || !linhas.length) return toast("Esta música não tem letra sincronizada para marcar");
  const t = tempoAtual();
  let k = Math.min(linhaEmDestaque(t - sinc).k, linhas.length - 1);
  if (primeira) k = 0;
  else if (linhas[k + 1] && Math.abs(linhas[k + 1].inicio + sinc - t) < Math.abs(linhas[k].inicio + sinc - t)) k++;
  const novo = Math.round((t - 0.1 - linhas[k].inicio) * 100) / 100; // 0,1 s de reflexo
  mudarSinc(novo - sinc, `Letra acertada: ${novo > 0 ? "+" : ""}${novo.toFixed(2)}s (salvo para esta música)`);
}
let saiuDaTelaCheia = false; // saiu com F de propósito: um clique no palco não volta para a tela cheia
function telaCheia() {
  saiuDaTelaCheia = !!document.fullscreenElement;
  if (document.fullscreenElement) document.exitFullscreen();
  else (MODO_PALCO ? document.documentElement : $("#palco")).requestFullscreen().catch(() => {});
}

$("#btn-play").addEventListener("click", () => (rodando ? pausar() : tocar()));
$("#btn-parar").addEventListener("click", fecharPalco);
$("#mini-voltar").addEventListener("click", () => mostrarTela("tela-palco"));
$("#mini-parar").addEventListener("click", fecharPalco);
$("#abas").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-aba]");
  if (!b) return;
  if (b.dataset.aba === "tela-buscar") limparBusca(); // tocar em Buscar de novo começa do zero
  mostrarTela(b.dataset.aba);
});
if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && !WEB) $("#aba-admin").classList.add("escondido");
$("#tom-menos").addEventListener("click", () => mudarTom(-1));
$("#tom-mais").addEventListener("click", () => mudarTom(1));
$("#btn-versao").addEventListener("click", alternarVersao);
$("#sinc-menos").addEventListener("click", () => mudarSinc(-0.25));
$("#sinc-mais").addEventListener("click", () => mudarSinc(0.25));
$("#btn-marcar").addEventListener("click", (e) => marcarLinha(e.shiftKey));
$("#btn-dueto").addEventListener("click", alternarDueto);
$("#btn-gravar").addEventListener("click", alternarGravacao);
$("#btn-monitor").addEventListener("click", alternarMonitor);
$("#l-atual").addEventListener("click", trocarVozDaLinha);
$("#volume").addEventListener("input", (e) => { if (ganho) ganho.gain.value = e.target.value / 100; });
let arrastando = false;
$("#progresso").addEventListener("pointerdown", () => (arrastando = true));
for (const fim of ["pointerup", "pointercancel"]) $("#progresso").addEventListener(fim, () => setTimeout(() => (arrastando = false))); // sem mover, não há "change"
$("#progresso").addEventListener("change", (e) => {
  arrastando = false;
  buscar((e.target.value / 1000) * (tocando?.duracaoReal || 0));
});
$("#btn-remover-voz").addEventListener("click", async () => {
  try {
    await api(`/api/instrumental/${tocando.id}`, { corpo: {} });
    tarefas[tocando.id] = { tipo: "demucs", estado: "fila", progresso: 0 };
    atualizarFaixaInstr();
    toast("Removendo a voz em segundo plano. Leva alguns minutos.");
    vigiarTarefas();
  } catch (e) { toast(e.message, 6000); }
});

const TECLAS_PALCO = new Set([" ", "ArrowLeft", "ArrowRight", "-", "_", "+", "=", "[", "]", "v", "V", "n", "N",
  "s", "S", "d", "D", "g", "G", "m", "M", "h", "H", "l", "L", "?"]);
document.addEventListener("keydown", (ev) => {
  if (!MODO_PALCO) {
    // na tela Palco do controle, as teclas vão para a janela do palco
    if (abaAtual !== "tela-palco" || !$("#tela-palco").classList.contains("ativa") || !palcoVivo()) return;
    if (!teclaDoPalco(ev)) return;
    if (!TECLAS_PALCO.has(ev.key)) return;
    ev.preventDefault();
    canal.postMessage({ tipo: "tecla", key: ev.key, code: ev.code, shift: ev.shiftKey });
    return;
  }
  if ((ev.key === "f" || ev.key === "F") && !$("#palco").classList.contains("ativa")) return telaCheia();
  if (ev.key === "?" || (ev.key === "Escape" && !$("#ajuda-atalhos").classList.contains("escondido"))) {
    if (ev.key === "Escape") return alternarAjuda(false);
    if (teclaDoPalco(ev)) { ev.preventDefault(); alternarAjuda(); }
    return;
  }
  if (!$("#palco").classList.contains("ativa")) return;
  tratarTecla(ev);
});
// a tecla é um atalho do palco? (não quando se está digitando, mexendo numa barra ou apertando um botão)
function teclaDoPalco(ev) {
  if (document.querySelector("dialog[open]")) return false;
  const t = ev.target, tag = t.tagName;
  if (/TEXTAREA|SELECT/.test(tag) || (tag === "INPUT" && t.type !== "range")) return false;
  if (tag === "INPUT" && t.type === "range" && ev.key.startsWith("Arrow")) return false; // setas mexem na barra
  if ((ev.key === " " || ev.key === "Enter") && tag === "BUTTON") return false; // aperta o botão focado
  return true;
}
// "?" no palco: a lista de atalhos, montada a partir da grade da tela 🎬 Palco (uma fonte só)
function alternarAjuda(abrir) {
  const caixa = $("#ajuda-atalhos");
  const mostrar = typeof abrir === "boolean" ? abrir : caixa.classList.contains("escondido");
  if (mostrar && !$("#ajuda-lista").childElementCount) {
    $("#ajuda-lista").innerHTML = [...document.querySelectorAll(".atalhos-grade > div")].map((d) =>
      `<div class="ajuda-item"><span class="ajuda-teclas">${[...d.querySelectorAll("kbd")].map((k) => k.outerHTML).join("")}</span>
        <span><b>${esc(d.querySelector("span")?.textContent || "")}</b><small>${esc(d.title || "")}</small></span></div>`).join("");
  }
  caixa.classList.toggle("escondido", !mostrar);
}
$("#ajuda-atalhos").addEventListener("click", () => alternarAjuda(false));
function tratarTecla(ev) {
  if (ev.key === "Escape" && !$("#ajuda-atalhos").classList.contains("escondido")) { alternarAjuda(false); return; }
  if (!teclaDoPalco(ev)) return;
  const acoes = {
    "?": alternarAjuda,
    " ": () => (rodando ? pausar() : tocar()),
    ArrowLeft: () => buscar(tempoAtual() - 5),
    ArrowRight: () => buscar(tempoAtual() + 5),
    "-": () => mudarTom(-1), _: () => mudarTom(-1),
    "+": () => mudarTom(1), "=": () => mudarTom(1),
    "[": () => mudarSinc(-0.25), "]": () => mudarSinc(0.25),
    v: alternarVersao, V: alternarVersao,
    f: telaCheia, F: telaCheia,
    n: alternarNota, N: alternarNota,
    s: () => marcarLinha(false), S: () => marcarLinha(true),
    d: alternarDueto, D: alternarDueto,
    g: alternarGravacao, G: alternarGravacao,
    m: alternarMonitor, M: alternarMonitor,
    l: alternarLetraNerdoke, L: alternarLetraNerdoke,
    h: alternarGuia, H: alternarGuia,
  };
  const porCodigo = { Space: " ", Equal: "+", NumpadAdd: "+", Minus: "-", NumpadSubtract: "-",
    BracketLeft: "[", BracketRight: "]", KeyV: "v", KeyF: "f", KeyN: "n", KeyL: "l", KeyH: "h",
    KeyS: "s", KeyD: "d", KeyG: "g", KeyM: "m" };
  const fn = acoes[ev.key] || acoes[ev.shiftKey && ev.code === "KeyS" ? "S" : porCodigo[ev.code]];
  if (fn) { ev.preventDefault(); fn(); }
}

// ================================================================ nota (pontuação)
// Referência: melodia extraída da voz original (Demucs + melodia.py), uma nota a cada 20 ms.
// Ao vivo: detecta a nota cantada no microfone (YIN) e avalia a afinação dentro do tom da música
// (cada um canta do seu jeito; a melodia do original só diz onde a música tem canto).
let melodia = null;            // {passo, notas[]}
// ligada, a não ser que você desligue (🎤 ou tecla N)
const notaEscolhida = () => localStorage.getItem("nota") !== "0";
let notaLigada = notaEscolhida(), micFalhou = false;
let mic = null;                // {stream, fonte, analisador, buf}
let placar = { pontos: 0, total: 0 };
let rastro = [];               // [{t, midi}] últimos instantes cantados
let ultimaNota = 0;            // nota detectada agora (midi, 0 = silêncio)
let notaEm = -1;               // quando ouviu o microfone pela última vez
let ultimaVozT = -10;          // quando a voz foi detectada pela última vez

// as notas que cabem no tom da música (já com o tom trocado). Sem tom confiável, todas.
function notasDoTom() {
  const ton = tonalidadeTocando();
  if (!ton || ton.tonica == null) return null;
  const raiz = (((ton.tonica + semitons) % 12) + 12) % 12;
  return (ESCALAS[ton.modo] || ESCALAS.maior).map((g) => (raiz + g) % 12);
}
// a nota firme dos últimos instantes (mediana): o vibrato não conta como desafinar
function notaFirme(t) {
  const ult = rastro.filter((p) => p.t > t - 0.15).map((p) => p.midi).sort((a, b) => a - b);
  return ult.length ? ult[ult.length >> 1] : 0;
}

async function carregarMelodia() {
  melodia = null;
  if (!tocando) return;
  const id = tocando.id;
  try {
    const r = await fetch(`/api/melodia/${id}`, { headers: cabecalhos() });
    if (r.ok && tocando?.id === id) melodia = await r.json();
  } catch {}
  if (tocando?.id !== id) return;
  atualizarBotaoNota();
  if (!MODO_PALCO || !melodia || !notaPermitida()) return; // sem melodia não há nota: não pede o microfone
  if (!notaLigada) return toast("A nota está desligada. Tecle N para ligar.", 4000);
  micFalhou = !(await ligarMic());
  if (micFalhou && tocando?.id === id) { notaLigada = false; atualizarBotaoNota(); }
}

function zerarPlacar() {
  placar = { pontos: 0, total: 0, ouvidos: 0 };
  rastro = [];
  $("#resultado").classList.add("escondido");
}

// O microfone serve para três coisas: nota, voz na caixa de som (com eco) e gravação.
let monitorLigado = localStorage.getItem("monitor") === "1";
let volVoz = Number(localStorage.getItem("volVoz") ?? 80);
let ecoNivel = Number(localStorage.getItem("eco") ?? 30);

function respostaReverb(seg = 2.2) {
  const n = Math.floor(ctx.sampleRate * seg), ir = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  }
  return ir;
}

async function ligarMic() {
  if (mic) return true;
  try {
    // cancelamento de eco ajuda a nota, mas come a voz quando ela sai na caixa: só sem a voz na caixa
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: !monitorLigado, noiseSuppression: false, autoGainControl: false },
    });
    garantirAudio();
    const fonte = ctx.createMediaStreamSource(stream);
    const analisador = ctx.createAnalyser();
    analisador.fftSize = 2048;
    fonte.connect(analisador);
    const vozMix = ctx.createGain();
    fonte.connect(vozMix); // voz seca
    const reverb = ctx.createConvolver();
    reverb.buffer = respostaReverb();
    const molhado = ctx.createGain();
    fonte.connect(reverb).connect(molhado).connect(vozMix);
    const atraso = ctx.createDelay(1);
    atraso.delayTime.value = 0.23;
    const realim = ctx.createGain();
    realim.gain.value = 0.3;
    const ecoG = ctx.createGain();
    fonte.connect(atraso);
    atraso.connect(realim).connect(atraso);
    atraso.connect(ecoG).connect(vozMix);
    const monitor = ctx.createGain();
    vozMix.connect(monitor).connect(ctx.destination);
    mic = { stream, fonte, analisador, buf: new Float32Array(analisador.fftSize), vozMix, molhado, ecoG, monitor,
      comCancelamento: !monitorLigado };
    ajustarMic();
    if (gravacao) mic.vozMix.connect(gravacao.dest);
    return true;
  } catch (e) {
    toast("Não consegui usar o microfone: " + e.message, 6000);
    return false;
  }
}

function fecharMic() {
  if (!mic) return;
  mic.stream.getTracks().forEach((t) => t.stop());
  try { mic.fonte.disconnect(); mic.vozMix.disconnect(); mic.monitor.disconnect(); } catch {}
  mic = null;
}

function ajustarMic() {
  $("#btn-monitor").textContent = monitorLigado ? "🔊 Na caixa" : "🔇 Na caixa";
  $("#btn-monitor").classList.toggle("ligado", monitorLigado);
  $("#vol-voz").value = volVoz;
  $("#eco").value = ecoNivel;
  if (!mic) return;
  mic.molhado.gain.value = (ecoNivel / 100) * 0.9;
  mic.ecoG.gain.value = (ecoNivel / 100) * 0.4;
  mic.monitor.gain.value = monitorLigado ? (volVoz / 100) * 1.5 : 0;
}

async function alternarMonitor() {
  monitorLigado = !monitorLigado;
  localStorage.setItem("monitor", monitorLigado ? "1" : "0");
  if (mic && mic.comCancelamento === monitorLigado) fecharMic(); // reabre com o ajuste certo
  if (monitorLigado || notaLigada || gravacao) await ligarMic();
  ajustarMic();
  if (monitorLigado) toast("Voz na caixa ligada. Se apitar (microfonia), afaste o microfone das caixas ou baixe o volume da voz.", 5000);
  else toast("Voz na caixa desligada", 1500);
}
$("#vol-voz").addEventListener("input", (e) => { volVoz = Number(e.target.value); localStorage.setItem("volVoz", volVoz); ajustarMic(); });
$("#eco").addEventListener("input", (e) => { ecoNivel = Number(e.target.value); localStorage.setItem("eco", ecoNivel); ajustarMic(); });
ajustarMic();

const notaPermitida = () => status.nota_ativa !== false; // opção em ⚙ Configurações
async function alternarNota() {
  if (!notaPermitida()) return toast("A nota está desligada (ligue em 🎬 Palco → Ajustes)", 3000);
  if (!notaLigada && (micFalhou = !(await ligarMic()))) return;
  notaLigada = !notaLigada;
  localStorage.setItem("nota", notaLigada ? "1" : "0");
  if (!notaLigada && mic && !monitorLigado && !gravacao) fecharMic(); // ninguém mais usa o microfone
  atualizarBotaoNota();
  toast(notaLigada ? "Nota ligada: cante no microfone!" : "Nota desligada", 2000);
}

function atualizarBotaoNota() {
  const b = $("#btn-nota"), prep = $("#btn-preparar-nota");
  const t = tocando && tarefas[tocando.id];
  const processando = t && (t.estado === "rodando" || t.estado === "fila");
  if (!tocando) return;
  $("#grupo-nota").classList.toggle("escondido", !notaPermitida());
  if (melodia) {
    b.classList.remove("escondido");
    prep.classList.add("escondido");
    b.textContent = notaLigada ? "🎤 Ligada" : "🎤 Desligada";
    b.classList.toggle("ligado", notaLigada);
  } else {
    b.classList.add("escondido");
    prep.classList.toggle("escondido", !status.demucs || processando);
  }
}


const detectarNota = () => detectarAltura(mic.analisador, mic.buf);

function refEm(t) {
  if (!melodia) return 0;
  const i = Math.round(t / melodia.passo);
  const v = melodia.notas[i];
  return v > 0 ? v + semitons : 0;
}

function atualizarNota(t) {
  if (!melodia || !notaLigada || !mic || !rodando || !notaPermitida()) { ultimaNota = 0; return; }
  if (Math.abs(t - notaEm) < 0.05) return; // 20 vezes por segundo bastam: o som da música é gerado nesta mesma linha de execução
  notaEm = t;
  ultimaNota = detectarNota();
  if (ultimaNota > 0) { rastro.push({ t, midi: ultimaNota }); ultimaVozT = t; }
  while (rastro.length && (rastro[0].t < t - 0.5 || rastro[0].t > t)) rastro.shift();
  // cada um canta do seu jeito: vale cada momento cantado, pela afinação dentro do tom da música;
  // ficar calado (mais de 1 s) enquanto a música tem canto também conta, para não ganhar nota sem cantar
  const temCanto = refEm(t - 0.03) || refEm(t - 0.6) || refEm(t + 0.6);
  if (ultimaNota > 0) {
    const d = desafinacao(notaFirme(t) || ultimaNota, notasDoTom());
    placar.total++;
    placar.ouvidos = (placar.ouvidos || 0) + 1;
    if (d > 0.5) placar.errado = (placar.errado || 0) + 1;
    placar.pontos += d <= 0.3 ? 1 : d <= 0.5 ? 0.5 : 0;
  } else if (temCanto && t - ultimaVozT > 1) {
    placar.total++;
    placar.mudo = (placar.mudo || 0) + 1;
  }
}

function notaFinal() {
  if (placar.total < 20) return null; // cantou muito pouco
  return Math.round(100 * Math.sqrt(placar.pontos / placar.total));
}


// por que a música acabou sem nota (vazio: a nota está desligada nas configurações, não é surpresa)
function motivoSemNota() {
  if (!notaPermitida()) return "";
  if (!melodia) return "Sem nota: esta música ainda não tem a nota preparada" + (WEB ? "." : " (Admin → Catálogo → Preparar nota).");
  if (micFalhou) return "Sem nota: não consegui usar o microfone. Confira a permissão no navegador.";
  if (!notaLigada) return "Sem nota: ela estava desligada. Tecle N para ligar.";
  if (!placar.ouvidos) return "Sem nota: não ouvi sua voz. Confira se o microfone certo está escolhido e o volume dele.";
  return "Sem nota: você cantou muito pouco desta música.";
}
let sonsNota = {}; // arquivos de static/sons, lidos quando o palco abre
function mostrarResultado() {
  const n = notaFinal();
  if (!melodia || !notaLigada || !notaPermitida() || n == null || !placar.ouvidos) return false;
  const quase = Math.max(0, 2 * (placar.total - (placar.errado || 0) - (placar.mudo || 0) - placar.pontos)); // vale meio ponto
  const partes = [["afinado", placar.pontos - quase / 2], ["quase", quase], ["fora do tom", placar.errado || 0], ["calado", placar.mudo || 0]];
  return 20000 + desenharResultado(n, partes, placar.total, "recorde-afinacao:" + tocando.id); // tempo na tela; a conta mudou: os recordes antigos ("recorde:") não valem mais
}
function desenharResultado(n, partes, total, chave) {
  const recorde = Number(localStorage.getItem(chave) || 0);
  const novo = n > recorde;
  if (novo) localStorage.setItem(chave, n);
  $("#resultado-partes").innerHTML = partes.map(([nome, v]) => [nome, Math.round((100 * v) / total)]).filter(([, v]) => v > 0)
    .map(([nome, v]) => `<span><b>${v}%</b> ${nome}</span>`).join("");
  $("#resultado-frase").textContent = fraseDa(n);
  $("#resultado-recorde").textContent = novo ? (recorde ? `Novo recorde! (antes: ${recorde})` : "Primeiro recorde desta música!")
    : `Recorde desta música: ${recorde}`;
  $("#resultado").classList.remove("escondido");
  return formarNota($("#resultado"), n, { ctx, destino: ganho, sons: sonsNota, visual: visualAtual(), aoAparecer: verificarFila });
}

// ================================================================ dueto
let duetoLigado = localStorage.getItem("dueto") === "1";
let duetoMapa = {}; // linha -> 1, 2 ou 3 (juntos), escolhido à mão
const COR_VOZ = { 1: "#4fc3ff", 2: "#ff5fa2", 3: "#ffcf3f" };
function nomesDueto() {
  const p = (cantorAtual || "").split(/\s*(?:&|\+|,|\s+e\s+)\s*/i).filter(Boolean);
  return p.length >= 2 ? [p[0], p[1]] : ["Cantor 1", "Cantor 2"];
}
function vozDaLinha(k) {
  const l = linhas[k];
  if (!l) return 0;
  return duetoMapa[k] || l.voz || (l.estrofe % 2) + 1; // sem marcação: alterna a cada estrofe
}
function pintarDueto(k) {
  const atual = $("#l-atual"), prox = $("#l-proxima"), rot = $("#l-voz");
  if (!duetoLigado || !linhas[k]) {
    atual.style.removeProperty("--cor-voz");
    prox.style.textDecoration = "";
    rot.classList.add("escondido");
    return;
  }
  const v = vozDaLinha(k), nomes = nomesDueto();
  atual.style.setProperty("--cor-voz", COR_VOZ[v]);
  rot.textContent = "🎤 " + (v === 3 ? `${nomes[0]} e ${nomes[1]}` : nomes[v - 1]);
  rot.style.color = COR_VOZ[v];
  rot.classList.remove("escondido");
  // próxima linha: sublinhada na cor de quem vai cantar (texto branco, para não parecer já cantada)
  prox.style.textDecoration = linhas[k + 1] ? `underline 4px ${COR_VOZ[vozDaLinha(k + 1)]}` : "";
  prox.style.textUnderlineOffset = "10px";
}
function dicaDueto() {
  $("#l-atual").title = duetoLigado ? "No dueto: clique para trocar quem canta esta linha" : "";
}
function alternarDueto() {
  duetoLigado = !duetoLigado;
  dicaDueto();
  localStorage.setItem("dueto", duetoLigado ? "1" : "0");
  $("#btn-dueto").classList.toggle("ligado", duetoLigado);
  idxExibido = -2;
  const [a, b] = nomesDueto();
  toast(duetoLigado ? `Dueto: azul = ${a}, rosa = ${b}, amarelo = juntos. Clique numa linha para trocar quem canta.` : "Dueto desligado", 4500);
}
function trocarVozDaLinha() {
  if (!duetoLigado || !tocando) return;
  const k = linhaEmDestaque(tempoAtual() - sinc).k;
  if (!linhas[k]) return;
  duetoMapa[k] = (vozDaLinha(k) % 3) + 1;
  pintarDueto(k);
  api(`/api/letra/${tocando.id}`, { corpo: { dueto: duetoMapa } }).catch(() => {});
}
$("#btn-dueto").classList.toggle("ligado", duetoLigado);

// ================================================================ gravação
let gravacao = null; // {rec, dest, atraso}
async function alternarGravacao() { if (WEB) return toast("Gravar a música só funciona no computador do nerdookê"); if (gravacao) pararGravacao(); else iniciarGravacao(); }
async function iniciarGravacao() {
  if (!tocando || !shifter) return;
  if (typeof MediaRecorder === "undefined") return toast("Este navegador não grava áudio");
  if (!(await ligarMic())) return;
  const dest = ctx.createMediaStreamDestination();
  // a música vai para a gravação na hora em que é gerada, a voz chega depois de passar pela caixa e pelo
  // microfone: atrasa a música um pouco para as duas ficarem juntas
  const atraso = ctx.createDelay(1);
  atraso.delayTime.value = Math.min(0.5, (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + 0.03);
  ganho.connect(atraso);
  atraso.connect(dest);
  mic.vozMix.connect(dest);
  const tipo = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
  const rec = new MediaRecorder(dest.stream, tipo ? { mimeType: tipo, audioBitsPerSecond: 192000 } : {});
  const partes = [];
  const nome = [cantorAtual, tocando.artista, tocando.titulo].filter(Boolean).join(" - ");
  rec.ondataavailable = (e) => { if (e.data.size) partes.push(e.data); };
  rec.onstop = async () => {
    const blob = new Blob(partes, { type: tipo || "audio/webm" });
    if (blob.size < 4000) return;
    try {
      const r = await fetch(`/api/gravacoes?nome=${encodeURIComponent(nome)}`, { method: "POST", body: blob });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || r.status);
      toast("Gravação salva! Ouça em Admin → Gravações.", 5000);
      setTimeout(carregarGravacoes, 4000);
    } catch (e) { toast("Não consegui salvar a gravação: " + e.message, 6000); }
  };
  rec.start(1000);
  if (!rodando) rec.pause();
  gravacao = { rec, dest, atraso };
  atualizarGravacao();
  toast("Gravando a música com a sua voz. G de novo para parar.", 3000);
}
function pararGravacao() {
  if (!gravacao) return;
  const g = gravacao;
  gravacao = null;
  if (g.rec.state !== "inactive") g.rec.stop();
  try { ganho.disconnect(g.atraso); } catch {}
  try { mic?.vozMix.disconnect(g.dest); } catch {}
  atualizarGravacao();
}
function atualizarGravacao() {
  $("#gravando").classList.toggle("escondido", !gravacao);
  $("#btn-gravar").classList.toggle("ligado", !!gravacao);
  $("#btn-gravar").textContent = gravacao ? "⏹ Parar gravação" : "⏺ Gravar";
}

async function carregarGravacoes() {
  const g = await api("/api/gravacoes").catch(() => []);
  $("#cont-grav").textContent = g.length ? `(${g.length})` : "";
  $("#lista-grav").innerHTML = g.length ? g.map((x) => `
    <li><div class="info"><b>${esc(x.arquivo.replace(/\.[a-z0-9]+$/i, ""))}</b>
      <small>${(x.tamanho / 1e6).toFixed(1)} MB${/\.webm$/i.test(x.arquivo) ? " • convertendo para MP3…" : ""}</small></div>
      <audio controls preload="none" src="${x.url}"></audio>
      <a class="btn" href="${x.url}" download>Baixar</a>
      <button class="btn" data-apagar="${esc(x.arquivo)}">Apagar</button></li>`).join("")
    : `<li class="aviso-fino">Nenhuma gravação ainda. No palco, clique em ⏺ Gravar (tecla G).</li>`;
}
$("#lista-grav").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-apagar]");
  if (!b || !confirm(`Apagar a gravação "${b.dataset.apagar}"? Não dá para desfazer.`)) return;
  try { await api("/api/gravacoes/apagar", { corpo: { arquivo: b.dataset.apagar } }); carregarGravacoes(); }
  catch (e) { toast(e.message); }
});

// ================================================================ fila de cantores e controle pelo celular
let fila = [], cantorAtual = "", enderecoCel = null, salaPedida = false;
let proximoItem = null, proximoTimer = null;
const filaDispensada = new Set();

function desenharQR(alvo, url) {
  if (!url) { alvo.innerHTML = MODO_PALCO ? "" : "<small>Abra o palco para gerar o QR code</small>"; return; }
  const q = qrcode(0, "M");
  q.addData(url);
  q.make();
  alvo.innerHTML = q.createSvgTag(4, 0);
}

// no site, cada vez que o admin abre o palco nasce um link novo, de 24 horas (recarregar a janela mantém o mesmo)
let abrindoSala = null, filaAntes = "", filaMexeu = Date.now();
async function abrirSala() {
  try { guardarSala((await api("/api/palcos/abrir", { corpo: {} })).sala); $(".palco-vencido")?.remove(); } finally { abrindoSala = null; }
}
function conferirSala(sala) {
  if (!MODO_PALCO || !WEB || PALCO) return;
  guardarSala(sala); // o palco desta janela foi finalizado, mas há outro mais novo: passa para ele
  if (sala) $(".palco-vencido")?.remove();
  else if (!tocando && !ytAtual && !$(".palco-vencido")) {
    document.body.insertAdjacentHTML("beforeend", `<main class="palco-vencido"><img src="/static/marca/logo-sem-fundo.svg" alt="nerdookê"><h1>⏹ Palco finalizado</h1><p>O link e o QR code dele não valem mais.</p><button class="btn btn-primario">🎬 Abrir um palco novo</button></main>`);
    $(".palco-vencido button").addEventListener("click", () => { abrindoSala ||= abrirSala().then(atualizarFila); });
  }
}
async function atualizarFila() {
  let r;
  if (MODO_PALCO && WEB && !PALCO && !salaPedida) { // só ao abrir a janela: depois de finalizado, espera o clique
    salaPedida = true;
    if (!minhaSala()) abrindoSala = abrirSala().catch(() => { salaPedida = false; });
  }
  if (abrindoSala) await abrindoSala;
  try { r = await api("/api/fila", { ms: 15000 }); } catch (e) {
    if (WEB && e.status === 401) { if (!PALCO) pedirLogin(); return 30000; } // o emprestado que venceu é avisado pelo verAcesso
    return;
  }
  $(".palco-login")?.remove();
  fila = r.fila;
  const mudou = JSON.stringify(fila);
  if (mudou !== filaAntes || tocando || ytAtual) { filaAntes = mudou; filaMexeu = Date.now(); }
  if (WEB) conferirSala(r.sala);
  if (r.endereco !== enderecoCel) {
    enderecoCel = r.endereco;
    $("#endereco-celular").textContent = enderecoCel.split("#")[0]; // no site, o convite vai só dentro do QR
    desenharQR($("#qr"), enderecoCel);
    desenharQR($("#qr-espera"), enderecoCel);
    desenharQR($("#qr-canto-img"), enderecoCel);
  }
  renderFila();
  verificarFila();
  // no site, sem festa (10 minutos parado) ou com a página escondida, pergunta menos: poupa o banco gratuito
  if (WEB && (Date.now() - filaMexeu > 600000 || (!MODO_PALCO && document.hidden))) return 20000;
}
if (WEB) document.addEventListener("visibilitychange", () => { if (!document.hidden) atualizarFila(); });
// o login venceu: o controle vai para a tela de entrar; o palco avisa e volta sozinho quando entrarem de novo
function pedirLogin() {
  if (tocando || ytAtual) return;
  if (!MODO_PALCO) return location.replace("/login?volta=/");
  if (!$(".palco-vencido")) document.body.insertAdjacentHTML("beforeend", `<main class="palco-vencido palco-login"><img src="/static/marca/logo-sem-fundo.svg" alt="nerdookê"><h1>🔑 Entre de novo</h1><p>O login venceu. Entre no controle, neste computador: o palco volta sozinho.</p></main>`);
}

let arrastandoFila = null; // {uid, li, de}: enquanto arrasta, a lista não é redesenhada
function renderFila() {
  if (arrastandoFila) return;
  $("#cont-fila").textContent = fila.length ? `(${fila.length})` : "";
  $("#aba-fila-cont").textContent = fila.length;
  $("#aba-fila-cont").classList.toggle("escondido", !fila.length);
  porHtml($("#lista-fila"), fila.map((it, i) => {
    const t = it.yt ? tarefas["yt-" + it.yt.id] : null;
    const selo = it.estado === "baixando" ? `<span class="selo meh">baixando ${t?.progresso || 0}%</span>`
      : it.estado === "erro" ? `<span class="selo" title="${esc(it.erro || "")}">falhou</span>`
      : it.yt && !it.musica ? `<span class="selo">YouTube</span>` : "";
    return `<li data-uid="${esc(it.uid)}"><span class="fila-alca" title="Arraste para mudar a ordem (ou use ↑ e ↓ com ele selecionado)"
        aria-label="Mudar a ordem: arraste ou use as setas" role="button" tabindex="0">⠿</span><span class="fila-pos">${i + 1}</span>
      <div class="info"><b>${esc(it.nome)}</b> — ${esc(it.titulo)} <small>${esc(it.artista || "")}</small></div>${selo}
      <button class="btn-mini" data-f="iniciar" title="Começar agora" aria-label="Começar agora">▶</button>
      <button class="btn-mini" data-f="topo" title="Passar para o começo" aria-label="Passar para o começo">⤒</button>
      <button class="btn-mini" data-f="remover" title="Tirar da fila" aria-label="Tirar da fila">✕</button></li>`;
  }).join(""));
  $("#fila-vazia").classList.toggle("escondido", fila.length > 0);
  renderEspera();
}
// arrastar pela alça ⠿ muda a ordem (mouse e toque); com a alça selecionada, ↑ e ↓ também
async function moverNaFila(uid, posicao) {
  await api("/api/fila/mover", { corpo: { uid, posicao } }).catch((e) => toast(e.message));
  await atualizarFila();
}
$("#lista-fila").addEventListener("pointerdown", (ev) => {
  const alca = ev.target.closest(".fila-alca");
  if (!alca || ev.button > 0) return;
  ev.preventDefault();
  const li = alca.closest("li"), lista = $("#lista-fila");
  arrastandoFila = { uid: li.dataset.uid, li, de: [...lista.children].indexOf(li) };
  li.classList.add("arrastando");
  alca.setPointerCapture(ev.pointerId);
  const mover = (e) => {
    const outros = [...lista.children].filter((x) => x !== li);
    const depois = outros.find((x) => { const r = x.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    lista.insertBefore(li, depois || null);
    const r = lista.getBoundingClientRect(); // perto da borda, a lista rola sozinha
    if (e.clientY < r.top + 24) lista.scrollTop -= 12; else if (e.clientY > r.bottom - 24) lista.scrollTop += 12;
  };
  const soltar = async () => {
    alca.removeEventListener("pointermove", mover);
    alca.removeEventListener("pointerup", soltar);
    alca.removeEventListener("pointercancel", soltar);
    li.classList.remove("arrastando");
    const para = [...lista.children].indexOf(li), { uid, de } = arrastandoFila;
    arrastandoFila = null;
    $("#lista-fila").dataset.h = ""; // redesenha com os números novos
    if (para !== de) await moverNaFila(uid, para); else renderFila();
  };
  alca.addEventListener("pointermove", mover);
  alca.addEventListener("pointerup", soltar);
  alca.addEventListener("pointercancel", soltar);
});
$("#lista-fila").addEventListener("keydown", async (ev) => {
  const alca = ev.target.closest(".fila-alca");
  if (!alca || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
  ev.preventDefault();
  ev.stopPropagation();
  const uid = alca.closest("li").dataset.uid, i = fila.findIndex((x) => x.uid === uid);
  const j = ev.key === "ArrowUp" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= fila.length) return;
  await moverNaFila(uid, j);
  $(`#lista-fila li[data-uid="${CSS.escape(uid)}"] .fila-alca`)?.focus();
});
// janela do palco sem música: QR code grande e, se houver fila, os próximos
function renderEspera() {
  if (!MODO_PALCO) return;
  $("#palco-espera").classList.toggle("com-fila", fila.length > 0);
  $("#espera-fila").classList.toggle("escondido", !fila.length);
  $("#espera-lista").innerHTML = fila.slice(0, 5).map((it) =>
    `<li><b>${esc(it.nome)}</b> <small>— ${esc(it.titulo)}</small></li>`).join("");
}
$("#lista-fila").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button[data-f]"), li = ev.target.closest("li[data-uid]");
  if (!b || !li) return;
  const it = fila.find((x) => x.uid === li.dataset.uid);
  if (b.dataset.f === "iniciar") {
    if (it?.estado === "pronta") iniciarItem(it);
    else toast(it?.estado === "erro" ? `Não deu para baixar: ${it.erro || "erro no download"}` : "Ainda baixando…", 5000);
    return;
  }
  if (b.dataset.f === "remover") await api("/api/fila/remover", { corpo: { uid: li.dataset.uid } }).catch(() => {});
  else await api("/api/fila/mover", { corpo: { uid: li.dataset.uid, para: "topo" } }).catch(() => {});
  atualizarFila();
});

// quando a TV fica livre (tela inicial ou fim da música), chama o próximo da fila
function verificarFila() {
  if (!MODO_PALCO || abrindo) return; // quem chama o próximo é a janela do palco
  if (proximoItem) {
    if (!fila.some((x) => x.uid === proximoItem.uid)) { esconderProximo(); sairDoFim(); }
    return;
  }
  const livre = telaLivre() && !tocando && !ytAtual && !document.querySelector("dialog[open]");
  const fimDaMusica = tocando && terminou && !rodando && !$("#resultado").classList.contains("formando"); // espera a nota aparecer
  if (!livre && !fimDaMusica) return;
  const it = fila.find((x) => x.estado === "pronta" && !filaDispensada.has(x.uid));
  if (it) mostrarProximo(it, fimDaMusica ? 15 : 10);
}
function mostrarProximo(it, seg) {
  proximoItem = it;
  $("#proximo-nome").textContent = it.nome;
  $("#proximo-musica").textContent = `${it.titulo}${it.artista ? " — " + it.artista : ""}`;
  $("#proximo").classList.remove("escondido");
  let falta = seg;
  const passo = () => {
    $("#proximo-contagem").textContent = `Começa em ${falta} s`;
    if (falta-- <= 0) iniciarItem(it);
  };
  clearInterval(proximoTimer);
  passo();
  proximoTimer = setInterval(passo, 1000);
}
function esconderProximo() {
  clearInterval(proximoTimer);
  proximoTimer = null;
  proximoItem = null;
  $("#proximo").classList.add("escondido");
}
async function iniciarItem(it) {
  if (!MODO_PALCO) { enviarPalco({ tipo: "item", it }); mostrarTela("tela-palco"); return; }
  abrindo++;
  try { await iniciarItemJa(it); } finally { abrindo--; }
}
async function iniciarItemJa(it) {
  esconderProximo();
  try { await api("/api/fila/iniciar", { corpo: { uid: it.uid } }); } catch {}
  fila = fila.filter((x) => x.uid !== it.uid);
  renderFila();
  if (tocando) fecharPalco();
  if (ytAtual) fecharYouTube();
  vezUid = it.uid;
  esconderProximo(); // fechar a tela pode ter chamado o próximo de novo
  if (it.musica) {
    await carregarTudo().catch(() => {}); // sem rede, vale o catálogo que já está aqui: a vez do cantor não se perde
    await abrirPalco(it.musica, { cantor: it.nome, ...(it.tom != null ? { tom: it.tom } : {}) });
  } else if (it.yt) abrirYouTube(it.yt.id, it.yt.titulo, it.nome);
}
$("#proximo-ja").addEventListener("click", () => proximoItem && iniciarItem(proximoItem));
$("#proximo-nao").addEventListener("click", () => { if (proximoItem) filaDispensada.add(proximoItem.uid); esconderProximo(); sairDoFim(); });
// ninguém vai cantar agora: a música que já acabou não fica parada na tela
function sairDoFim() { if (tocando && terminou && !rodando) fecharPalco(); }


// comandos que chegam do celular
let ultimoComando = null, vezUid = null, ytTom = null; // vezUid: o item da fila que está no palco; ytTom: tom do vídeo (null = som não ligado)
async function buscarComandos() {
  // sem ninguém cantando não há comando: poupa o banco gratuito. O que chegou nesse meio-tempo era para a música que já acabou
  if (WEB && !tocando && !ytAtual) { ultimoComando = null; return; }
  let r;
  try { r = await api(`/api/comandos?desde=${ultimoComando ?? -1}`, { ms: 15000 }); } catch { return; }
  const primeira = ultimoComando === null;
  ultimoComando = r.ultimo;
  if (!primeira && r.lista.length) {
    r.lista.forEach((c) => (c.uid === undefined || c.uid === vezUid) && executarComando(c.acao, c.valor)); // comando atrasado de quem já cantou não mexe na música do próximo
    setTimeout(informarAgora, 150); // o celular vê o novo tom/tamanho logo, sem esperar a próxima volta
  }
}
// comandos do celular do cantor da vez (o servidor só aceita estes)
function executarComando(a, valor) {
  if (a === "terminar") { // o cantor terminou a vez: chama o próximo (ou fecha)
    const prox = proximoItem || fila.find((x) => x.estado === "pronta" && !filaDispensada.has(x.uid));
    if (prox) return iniciarItem(prox);
    if (tocando) fecharPalco(); else if (ytAtual) fecharYouTube(); else esconderProximo();
    return;
  }
  if (ytAtual && (a === "tom+" || a === "tom-")) return canal?.postMessage({ tipo: "yt-tom", d: a === "tom+" ? 1 : -1 }); // quem muda é a janela principal
  if (!tocando) return;
  const acoes = {
    "tom+": () => mudarTom(1, false), "tom-": () => mudarTom(-1, false),
    guia: () => alternarGuia(true),
    "guia-vol": () => { ajusteDoCantor({ voz_guia: true, volume_guia: valor ?? 35 }); remontarGuia(); toast(`Voz-guia: ${valor ?? 35}%`, 1500); },
    "letra+": () => { letraDoCantor(10); toast(`Letra: ${status.tamanho_letra}%`, 1200); },
    "letra-": () => { letraDoCantor(-10); toast(`Letra: ${status.tamanho_letra}%`, 1200); },
  };
  acoes[a]?.();
}

// a TV conta para os celulares o que está tocando
const idJanela = Math.random().toString(36).slice(2);
let paradoDesde = 0; // último aviso de "nada tocando"
function informarAgora() {
  const tela = tocando ? "palco" : ytAtual ? "youtube" : "inicio";
  if (tela !== "inicio") paradoDesde = 0;
  else if (WEB && Date.now() - paradoDesde < 55000) return; // parado, um sinal por minuto basta
  else paradoDesde = Date.now();
  const corpo = { tela, cantor: cantorAtual, janela: idJanela };
  if (tela === "palco" && tocando) Object.assign(corpo, { musica: tocando.id, titulo: tocando.titulo, artista: tocando.artista,
    tempo: tempoAtual(), duracao: tocando.duracaoReal || tocando.duracao, rodando, tom: semitons, sinc,
    nota: notaLigada && melodia && notaPermitida() ? notaFinal() : null,
    guia: !!status.voz_guia, guia_vol: status.volume_guia ?? 35, guia_ok: !!tocando.instr_separado,
    volume: Number($("#volume").value), tamanho_letra: status.tamanho_letra || 100 });
  if (tela === "youtube" && ytAtual) Object.assign(corpo, { titulo: ytAtual.titulo, yt: ytAtual.id, tom: ytTom });
  return api("/api/agora", { corpo, ms: 15000 }).catch(() => {});
}
repetir(atualizarFila, WEB ? 4000 : 2000);
atualizarFila();
if (MODO_PALCO) { // só a janela do palco obedece aos celulares e informa o que toca
  repetir(buscarComandos, WEB ? 2000 : 800);
  repetir(informarAgora, WEB ? 5000 : 2000);
  buscarComandos();
}

$("#btn-nota").addEventListener("click", alternarNota);
$("#btn-preparar-nota").addEventListener("click", () => tocando && prepararNota(tocando));
$("#resultado-de-novo").addEventListener("click", () => { $("#resultado").classList.add("escondido"); zerarPlacar(); buscar(0); terminou = false; tocar(); });
$("#resultado-voltar").addEventListener("click", () => fecharPalco());
$("#cfg-nota-todas").addEventListener("click", async () => {
  try {
    const r = await api("/api/nota/todas", { corpo: {} });
    toast(r.na_fila ? `${r.na_fila} música(s) na fila. Leva uns minutos cada.` : "Todas já estão prontas.", 5000);
    await atualizarFilaVoz();
    renderLista();
    vigiarTarefas();
  } catch (e) { toast(e.message, 6000); }
});

// ================================================================ janela: trocar letra
const dlgLetra = $("#dlg-letra");
const musicaDaLetra = () => (MODO_PALCO ? tocando : estadoPalco && { id: estadoPalco.id, titulo: estadoPalco.titulo,
  artista: estadoPalco.artista, duracao: estadoPalco.duracao });
function usarLetra(l) {
  if (MODO_PALCO) aplicarLetra(l);
  else if (palcoVivo()) canal.postMessage({ tipo: "letra", id: estadoPalco.id, letra: l });
}
$("#btn-trocar-letra").addEventListener("click", () => abrirTrocaLetra());
function abrirTrocaLetra() {
  const tocando = musicaDaLetra();
  if (!tocando) return;
  $("#busca-letra").value = `${tocando.artista} ${tocando.titulo}`.trim();
  $("#resultados-letra").innerHTML = "";
  $("#letra-manual").value = "";
  dlgLetra.showModal();
  buscarLetras();
}
async function buscarLetras() {
  const ul = $("#resultados-letra");
  ul.innerHTML = "<li>Buscando…</li>";
  try {
    const res = await api(`/api/lrclib?q=${encodeURIComponent($("#busca-letra").value)}`);
    const tocando = musicaDaLetra();
    const dur = tocando.duracaoReal || tocando.duracao;
    ul.innerHTML = res.length ? res.map((r) => `
      <li data-id="${esc(String(r.id))}">
        <div class="info">${esc(r.artista)} – <b>${esc(r.titulo)}</b><br>
        <small>${esc(r.album || "")} • ${mmss(r.duracao)}${Math.abs((r.duracao || 0) - dur) <= 4 ? " (mesma duração ✓)" : ""}</small></div>
        <span class="selo ${r.sincronizada ? "bom" : ""}">${r.sincronizada ? "sincronizada" : "sem tempo"}</span>
      </li>`).join("") : "<li>Nada encontrado. Tente outro termo.</li>";
  } catch (e) { ul.innerHTML = `<li>${esc(e.message)}</li>`; }
}
$("#form-busca-letra").addEventListener("submit", (e) => { e.preventDefault(); buscarLetras(); });
$("#resultados-letra").addEventListener("click", async (ev) => {
  const li = ev.target.closest("li[data-id]");
  if (!li) return;
  try {
    usarLetra(await api(`/api/letra/${musicaDaLetra().id}`, { corpo: { lrclib_id: Number(li.dataset.id) } }));
    dlgLetra.close();
    toast("Letra trocada");
  } catch (e) { toast(e.message); }
});
$("#btn-salvar-manual").addEventListener("click", async () => {
  const txt = $("#letra-manual").value.trim();
  if (!txt) return;
  try {
    usarLetra(await api(`/api/letra/${musicaDaLetra().id}`, { corpo: { lrc: txt } }));
    dlgLetra.close();
    toast("Letra salva");
  } catch (e) { toast(e.message); }
});
document.querySelectorAll("[data-fechar]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));

// ================================================================ janela: configurações
// tamanho da letra no palco (Configurações)
function aplicarTamanhoLetra(pct) {
  document.documentElement.style.setProperty("--escala-letra", (pct || 100) / 100);
  const v = document.getElementById("rc-letra-valor");
  if (v) v.textContent = `${pct || 100}%`;
}
// Tamanho da letra pelo painel do Palco: muda na janela do palco na hora e fica salvo.
let salvarLetraTimer = null;
function letraDoCantor(d) {
  ajusteDoCantor({ tamanho_letra: Math.max(60, Math.min(200, (status.tamanho_letra || 100) + d)) });
  aplicarTamanhoLetra(status.tamanho_letra);
}
function mudarLetraPalco(pct) {
  pct = Math.max(60, Math.min(200, pct));
  ajusteDoAdmin({ tamanho_letra: pct });
  aplicarTamanhoLetra(pct);
  canal?.postMessage({ tipo: "tamanho-letra", v: pct });
  clearTimeout(salvarLetraTimer);
  salvarLetraTimer = setTimeout(() => api("/api/config", { corpo: { tamanho_letra: pct } }).catch(() => {}), 400);
}
$("#rc-letra-menos").addEventListener("click", () => mudarLetraPalco((status.tamanho_letra || 100) - 10));
$("#rc-letra-mais").addEventListener("click", () => mudarLetraPalco((status.tamanho_letra || 100) + 10));
$("#rc-letra-normal").addEventListener("click", () => mudarLetraPalco(100));
// Atraso do som: compensa a demora da TV / mesa de som / Bluetooth para letra e vídeo baterem com o som
let salvarAtrasoTimer = null;
function mostrarAtraso(ms) { const v = document.getElementById("rc-atraso-valor"); if (v) v.textContent = `${ms > 0 ? "+" : ""}${ms} ms`; }
function mudarAtraso(ms) {
  ms = Math.max(-1000, Math.min(1500, ms));
  status.atraso_som = ms;
  mostrarAtraso(ms);
  canal?.postMessage({ tipo: "atraso-som", v: ms });
  clearTimeout(salvarAtrasoTimer);
  salvarAtrasoTimer = setTimeout(() => api("/api/config", { corpo: { atraso_som: ms } }).catch(() => {}), 400);
}
$("#rc-atraso-menos").addEventListener("click", () => mudarAtraso((status.atraso_som || 0) - 50));
$("#rc-atraso-mais").addEventListener("click", () => mudarAtraso((status.atraso_som || 0) + 50));
$("#rc-atraso-zero").addEventListener("click", () => mudarAtraso(0));
// voz-guia e nota pelo painel do Palco
$("#rc-guia").addEventListener("change", (e) => { aplicarGuia(e.target.checked); canal?.postMessage({ tipo: "guia", on: status.voz_guia, vol: status.volume_guia }); });
$("#rc-guia-vol").addEventListener("input", (e) => {
  const v = Number(e.target.value);
  $("#rc-guia-valor").textContent = `${v}%`;
  clearTimeout(guiaTimer);
  guiaTimer = setTimeout(() => { aplicarGuia(status.voz_guia, v); canal?.postMessage({ tipo: "guia", on: status.voz_guia, vol: v }); }, 300);
});
// Mascote: o visual segue o estilo da música, menos nos estilos desligados em Configurações
const visualLigado = (k) => status.mascote_estilo !== false && !(status.mascote_desligados || []).includes(k);
function visualAtual() {
  // com mais de uma tag, vale a primeira que tem um visual ligado
  return (tocando?.tags || []).map(visualDo).find((k) => k !== "padrao" && visualLigado(k)) || "padrao";
}
function aplicarMascote() {
  const palco = $("#qr-canto .mascote"), k = visualAtual();
  if (palco.dataset.visual !== k) { palco.dataset.visual = k; palco.innerHTML = desenharMascote(k); }
  const grade = $("#cfg-mascotes");
  if (MODO_PALCO || !grade) return;
  if (!grade.children.length) {
    grade.innerHTML = Object.entries(VISUAIS).filter(([v]) => v !== "padrao").map(([v, d]) =>
      `<button type="button" role="switch" data-visual="${v}" title="${esc(d.desc)}"><span class="mascote" aria-hidden="true">${desenharMascote(v)}</span>${esc(d.nome)}<small></small></button>`).join("");
  }
  $("#cfg-mascote").checked = status.mascote_estilo !== false;
  grade.classList.toggle("desligado", status.mascote_estilo === false);
  for (const b of grade.children) {
    const on = !(status.mascote_desligados || []).includes(b.dataset.visual);
    b.setAttribute("aria-checked", on);
    b.querySelector("small").textContent = on ? "Ligado" : "Desligado";
  }
}
async function mudarMascote(mudanca) {
  Object.assign(status, mudanca);
  aplicarMascote();
  try {
    await api("/api/config", { corpo: { mascote_estilo: status.mascote_estilo !== false, mascote_desligados: status.mascote_desligados || [] } });
    canal?.postMessage({ tipo: "config" });
  } catch (ex) { toast(ex.message); }
}
$("#cfg-mascote").addEventListener("change", (e) => mudarMascote({ mascote_estilo: e.target.checked }));
$("#cfg-mascotes").addEventListener("click", (e) => {
  const v = e.target.closest("[data-visual]")?.dataset.visual, fora = status.mascote_desligados || [];
  if (v) mudarMascote({ mascote_desligados: fora.includes(v) ? fora.filter((x) => x !== v) : [...fora, v] });
});
// QR no palco (tela dos cantores): canto, tamanho e mostrar
function aplicarQRPalco() {
  aplicarMascote();
  const c = document.getElementById("qr-canto");
  if (c) {
    c.dataset.canto = status.qr_canto || "inf-dir";
    c.style.setProperty("--qr-tam", `${status.qr_tamanho || 120}px`);
    c.classList.toggle("desligado", status.qr_mostrar === false);
  }
  const r = document.getElementById("rc-qr-tam");
  if (!r) return;
  if (r !== document.activeElement) r.value = status.qr_tamanho || 120;
  $("#rc-qr-valor").textContent = `${status.qr_tamanho || 120} px`;
  $("#rc-qr-mostrar").checked = status.qr_mostrar !== false;
  document.querySelectorAll("#rc-qr-canto button").forEach((b) => b.classList.toggle("ativo", b.dataset.canto === (status.qr_canto || "inf-dir")));
}
let qrTimer = null;
function mudarQRPalco(mudanca) {
  Object.assign(status, mudanca);
  aplicarQRPalco();
  clearTimeout(qrTimer);
  qrTimer = setTimeout(async () => {
    await api("/api/config", { corpo: { qr_canto: status.qr_canto, qr_tamanho: status.qr_tamanho, qr_mostrar: status.qr_mostrar } }).catch(() => {});
    canal?.postMessage({ tipo: "config" });
  }, 250);
}
$("#rc-qr-canto").addEventListener("click", (e) => { const b = e.target.closest("[data-canto]"); if (b) mudarQRPalco({ qr_canto: b.dataset.canto }); });
$("#rc-qr-tam").addEventListener("input", (e) => mudarQRPalco({ qr_tamanho: Number(e.target.value) }));
$("#rc-qr-mostrar").addEventListener("change", (e) => mudarQRPalco({ qr_mostrar: e.target.checked }));
// QR flutuante da tela Palco: arrasta pela barra, muda o tamanho pelo canto; lembra onde ficou
(function qrFlutuante() {
  const caixa = $("#qr-flutuante"), barra = caixa.querySelector(".qr-flut-barra");
  const salvo = lerJSON("qrFlutuante", null);
  const guardar = () => localStorage.setItem("qrFlutuante", JSON.stringify({
    x: caixa.offsetLeft, y: caixa.offsetTop, w: caixa.offsetWidth, oculto: caixa.classList.contains("escondido") }));
  const encaixar = () => { // não deixa sair da janela
    caixa.style.left = Math.max(0, Math.min(innerWidth - 60, caixa.offsetLeft)) + "px";
    caixa.style.top = Math.max(0, Math.min(innerHeight - 40, caixa.offsetTop)) + "px";
  };
  if (salvo) {
    Object.assign(caixa.style, { left: salvo.x + "px", top: salvo.y + "px", right: "auto", bottom: "auto", width: salvo.w + "px" });
    if (salvo.oculto) { caixa.classList.add("escondido"); $("#qr-flut-abrir").classList.remove("escondido"); }
  }
  barra.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest("button")) return;
    const dx = ev.clientX - caixa.offsetLeft, dy = ev.clientY - caixa.offsetTop;
    caixa.style.right = caixa.style.bottom = "auto";
    barra.setPointerCapture(ev.pointerId);
    const mover = (e) => { caixa.style.left = e.clientX - dx + "px"; caixa.style.top = e.clientY - dy + "px"; };
    const soltar = () => { barra.removeEventListener("pointermove", mover); encaixar(); guardar(); };
    barra.addEventListener("pointermove", mover);
    barra.addEventListener("pointerup", soltar, { once: true });
  });
  new ResizeObserver(() => { if (caixa.offsetWidth) guardar(); }).observe(caixa);
  window.addEventListener("resize", encaixar);
  $("#qr-flut-fechar").addEventListener("click", () => { caixa.classList.add("escondido"); $("#qr-flut-abrir").classList.remove("escondido"); guardar(); });
  $("#qr-flut-abrir").addEventListener("click", () => { caixa.classList.remove("escondido"); $("#qr-flut-abrir").classList.add("escondido"); encaixar(); guardar(); });
})();
$("#rc-nota-ativa").addEventListener("change", async (e) => {
  status.nota_ativa = e.target.checked;
  await api("/api/config", { corpo: { nota_ativa: status.nota_ativa } }).catch(() => {});
  canal?.postMessage({ tipo: "config" });
  toast(status.nota_ativa ? "Nota ligada" : "Nota desligada: o app não usa o microfone", 2000);
});
$("#sub-abas").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-sub]");
  if (!b) return;
  document.querySelectorAll("#sub-abas button").forEach((x) => x.classList.toggle("ativo", x === b));
  document.querySelectorAll("#tela-admin .sub-tela").forEach((t) => t.classList.toggle("ativa", t.id === b.dataset.sub));
  if (b.dataset.sub === "adm-salas") carregarSalas();
  if (b.dataset.sub === "adm-tags") { tagEditando = null; carregarTags(); }
});
// ---- Admin → Tags: criar, renomear e excluir em todas as músicas
let tagEditando = null; // nome da tag aberta para renomear
async function carregarTags() {
  if (WEB || !acesso.admin) return;
  try { tagsAdmin = await api("/api/tags"); desenharTags(); } catch (e) { $("#tag-conta").textContent = /rota não encontrada/.test(e.message) ? "O nerdookê aberto ainda é o de antes da atualização. Rode parar-nerdoke.sh e abra de novo: fechar só a janela não basta." : e.message; }
}
const quantasMusicas = (n) => `${n} música${n === 1 ? "" : "s"}`;
function desenharTags() {
  const q = norm($("#tag-filtro").value).trim(), lista = tagsAdmin.filter((x) => norm(x.nome).includes(q));
  $("#tag-conta").textContent = `${lista.length} tag${lista.length === 1 ? "" : "s"}`;
  $("#tag-lista").innerHTML = lista.map((x) => x.nome === tagEditando
    ? `<li class="item" data-tag="${esc(x.nome)}"><form class="tag-edita"><input class="cfg-input" maxlength="60" autocomplete="off" value="${esc(x.nome)}" aria-label="Novo nome da tag ${esc(x.nome)}" required>
      <button class="btn btn-primario btn-pequeno">Salvar</button><button type="button" class="btn btn-pequeno" data-tag-acao="cancelar">Cancelar</button></form></li>`
    : `<li class="item" data-tag="${esc(x.nome)}"><div class="info"><div class="titulo">${esc(x.nome)}</div>
      <div class="artista">${x.musicas ? quantasMusicas(x.musicas) : "nenhuma música"}${x.sugestoes ? ` · ${x.sugestoes} nas sugestões` : ""}</div></div>
      <span class="acoes-item">${x.musicas ? `<button class="btn btn-pequeno" data-tag-acao="ver">Ver músicas</button>` : ""}
      <button class="btn btn-pequeno" data-tag-acao="editar">✏ Renomear</button>
      <button class="btn btn-apagar" data-tag-acao="excluir" title="Excluir a tag" aria-label="Excluir a tag ${esc(x.nome)}">🗑</button></span></li>`).join("");
  const campo = $("#tag-lista .tag-edita input");
  if (campo) { campo.focus(); campo.select(); }
}
async function mudarTag(corpo, aviso) {
  try {
    tagsAdmin = await api("/api/tags", { corpo });
    tagEditando = null;
    desenharTags();
    toast(aviso, 4000);
    canal?.postMessage({ tipo: "config" });
    await Promise.all([carregarTudo(), carregarSugestoes()]);
    return true;
  } catch (e) { toast(e.message, 6000); }
}
$("#tag-filtro").addEventListener("input", desenharTags);
$("#tag-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const nome = $("#tag-nome").value.trim();
  if (nome && await mudarTag({ acao: "criar", nome }, `Tag “${nome}” criada`)) $("#tag-nome").value = "";
});
$("#tag-lista").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const nome = ev.target.closest("[data-tag]").dataset.tag, novo = ev.target.querySelector("input").value.trim().replace(/\s+/g, " ");
  if (!novo || novo === nome) { tagEditando = null; return desenharTags(); }
  const chave = (t) => norm(t).replace(/[^\p{L}\p{N}_]+/gu, " ").trim() || t;
  const igual = tagsAdmin.find((x) => x.nome !== nome && chave(x.nome) === chave(novo));
  if (igual && !confirm(`Já existe a tag “${igual.nome}”. Juntar as duas? As músicas de “${nome}” passam para ela, e não dá para separar depois.`)) return;
  mudarTag({ acao: "renomear", nome, novo, juntar: !!igual }, igual ? `Agora tudo está em “${igual.nome}”` : `Tag renomeada para “${novo}”`);
});
$("#tag-lista").addEventListener("keydown", (ev) => { if (ev.key === "Escape" && tagEditando) { tagEditando = null; desenharTags(); } });
$("#tag-lista").addEventListener("click", (ev) => {
  const acao = ev.target.closest("[data-tag-acao]")?.dataset.tagAcao, x = acao && tagsAdmin.find((y) => y.nome === ev.target.closest("[data-tag]").dataset.tag);
  if (!x) return;
  if (acao === "editar" || acao === "cancelar") { tagEditando = acao === "editar" ? x.nome : null; return desenharTags(); }
  if (acao === "ver") {
    $("#admin-filtro").value = "";
    Object.assign(filtro, { estilo: x.nome, voz: "", final: "", nota: "todas" });
    localStorage.setItem("filtrosCatalogo", JSON.stringify(filtro));
    $('#sub-abas [data-sub="adm-catalogo"]').click();
    renderLista();
    return $("#lista-admin").scrollIntoView({ block: "start" });
  }
  const partes = [x.musicas ? `Ela sai de ${quantasMusicas(x.musicas)} (as músicas continuam no catálogo)` : "Nenhuma música usa esta tag",
    x.sugestoes ? "a categoria some das Sugestões" : ""].filter(Boolean).join(", e ");
  if (confirm(`Excluir a tag “${x.nome}”? ${partes}.`)) mudarTag({ acao: "excluir", nome: x.nome }, `Tag “${x.nome}” excluída`);
});
if (WEB) { // no site não há Catálogo (editar é no computador; para ver e ouvir, o Buscar): o Admin abre em Palcos
  $('#sub-abas [data-sub="adm-catalogo"]').remove();
  $("#adm-catalogo").classList.remove("ativa");
  $('#sub-abas [data-sub="adm-salas"]').classList.add("ativo");
  $("#adm-salas").classList.add("ativa");
}

let cfgLido = {}; // como as configurações estavam ao abrir: "Salvar" só manda o que foi mudado aqui
function cfgTela() {
  return { youtube_api_key: $("#cfg-chave").value, permitir_download_youtube: $("#cfg-download").checked };
}
// Admin pelo celular: sem a senha, a tela de Admin mostra só o login
let acesso = { local: true, admin: true, senha: false };
// palco emprestado (link do admin): sem a aba Admin, com o nome da festa e a validade no alto
function mostrarEmprestado(p) {
  if (!p) { // venceu ou foi cancelado: não corta quem está cantando
    if (tocando || ytAtual) return;
    if (!$(".palco-vencido")) document.body.insertAdjacentHTML("beforeend", `<main class="palco-vencido"><img src="/static/marca/logo-sem-fundo.svg" alt="nerdookê"><h1>⏰ Este palco venceu ou foi finalizado</h1><p>Peça um link novo a quem criou o palco para você.</p></main>`);
    return;
  }
  $(".palco-vencido")?.remove();
  document.body.classList.add("emprestado");
  if (MODO_PALCO) return;
  $("#palco-emprestado").classList.remove("escondido");
  $("#pe-nome").textContent = p.nome;
  $("#pe-ate").textContent = quandoFoi(p.exp);
  empFim = Date.now() + p.resta; // o servidor diz quanto falta: o relógio deste computador pode estar errado
  mostrarResta();
}
let empFim = 0;
function mostrarResta() { // na meia hora final, a faixa fica em destaque (só no controle: a TV fica livre para a letra)
  if (!empFim) return;
  const falta = empFim - Date.now(), perto = falta <= 30 * 60e3;
  $("#pe-resta").textContent = falta <= 0 ? "o prazo acabou" : falta < 60e3 ? "falta menos de 1 min" : `tempo restante: ${duracaoDe(Math.floor(falta / 60e3) * 60e3)}`;
  $("#palco-emprestado").classList.toggle("perto-do-fim", perto);
  $("#pe-dica").classList.toggle("escondido", perto);
  $("#pe-fim").classList.toggle("escondido", !perto);
}
if (PALCO) { repetir(verAcesso, 60000); if (!MODO_PALCO) repetir(mostrarResta, 10000); }
async function verAcesso() {
  try { acesso = await api("/api/admin/eu"); } catch { if (PALCO) return acesso; /* servidor fora: fica como estava */ }
  if (WEB && PALCO) mostrarEmprestado(acesso.palco);
  else if (WEB && !acesso.admin) return pedirLogin(), acesso; // o site é do admin; os convidados usam /celular
  document.body.classList.toggle("sem-admin", !acesso.admin);
  document.body.classList.toggle("admin-celular", acesso.admin && !acesso.local);
  $("#adm-login").classList.toggle("escondido", acesso.admin);
  $("#adm-sessao").classList.toggle("escondido", !(acesso.admin && !acesso.local));
  return acesso;
}
$("#adm-login-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const msg = $("#adm-login-msg");
  msg.textContent = "Conferindo…";
  try {
    await api("/api/admin/entrar", { corpo: { senha: $("#adm-senha").value } });
    $("#adm-senha").value = "";
    msg.textContent = "";
    await verAcesso();
    mostrarTela("tela-admin");
    toast("Pronto: você está no Admin.");
  } catch (e) { msg.textContent = e.message; }
});
$("#adm-sair").addEventListener("click", async () => {
  await api("/api/admin/sair", { corpo: {} }).catch(() => {});
  await verAcesso();
  if (WEB) return;
  toast("Você saiu do Admin.");
});
function mostrarSenhaAdmin(tem) {
  $("#cfg-senha-estado").textContent = tem ? "✓ Senha criada: o celular pode abrir o Admin com ela."
    : "Sem senha: o Admin só abre neste computador.";
  $("#cfg-senha-apagar").classList.toggle("escondido", !tem);
}
$("#cfg-senha-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const senha = $("#cfg-senha").value;
  if (senha.length < 6) return toast("Use uma senha de pelo menos 6 caracteres.");
  try {
    await api("/api/admin/senha", { corpo: { senha } });
    $("#cfg-senha").value = "";
    mostrarSenhaAdmin(true);
    toast("Senha do Admin salva.");
  } catch (e) { toast(e.message); }
});
$("#cfg-senha-apagar").addEventListener("click", async () => {
  if (!confirm("Apagar a senha? O Admin volta a abrir só neste computador e os celulares saem.")) return;
  try { await api("/api/admin/senha", { corpo: { senha: "" } }); mostrarSenhaAdmin(false); toast("Senha apagada."); }
  catch (e) { toast(e.message); }
});

// ---------------------------------------------------------------- Admin → Palcos (só no site)
const quandoFoi = (ms) => (ms ? new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");
const duracaoDe = (ms) => { const m = Math.max(0, Math.round(ms / 60e3)), d = Math.floor(m / 1440), h = Math.floor(m / 60) % 24;
  return d ? `${d} d${h ? ` ${h} h` : ""}` : h ? `${h} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`; };
let empDias = 1, empLista = [];
const empAbertos = new Set(); // palcos com os detalhes à mostra
// os detalhes de um palco, valendo ou do histórico (não há nome de quem cantou no histórico: só a fila de agora tem nomes)
function detalhesPalco({ palco: p, tocadas, fila, agora }) {
  const vezes = new Map();
  for (const x of tocadas) vezes.set(x.t, (vezes.get(x.t) || 0) + 1);
  const mais = [...vezes].sort((a, b) => b[1] - a[1])[0], meu = p.tipo === "admin", tom = (n) => (n ? ` · tom ${n > 0 ? "+" : "−"}${Math.abs(n)}` : "");
  const nomeDe = (x) => esc([x.titulo, x.artista].filter(Boolean).join(" · "));
  const linhas = [
    ["Tipo", meu ? "Seu palco" : "Temporário, para outra pessoa"],
    ["Situação", p.vencido ? (p.fim ? "Finalizado por você" : "Encerrado") : p.aoVivo ? "🟢 Ligado agora" : p.aberto ? "Desligado (o link ainda vale)" : "Ainda não foi aberto"],
    ["Criado em", quandoFoi(p.criado)],
    p.vencido ? [p.fim ? "Finalizado em" : "Encerrou em", quandoFoi(p.fim || p.exp)] : ["Vale até", `${quandoFoi(p.exp)} (faltam ${duracaoDe(p.exp - Date.now())})`],
    p.estendido > 0 && ["Prazo estendido", `${p.estendido} ${p.estendido === 1 ? "vez" : "vezes"}`],
    p.fim && p.ate > p.fim && ["Valeria até", quandoFoi(p.ate)],
    ["Aberto pela 1ª vez", p.aberto ? quandoFoi(p.aberto) : "Nunca"],
    p.aberto && ["Último sinal", `${quandoFoi(p.visto)}${p.visto - p.aberto > 6e4 ? ` (${duracaoDe(p.visto - p.aberto)} depois de aberto)` : ""}`],
    ["Músicas tocadas", `${p.musicas}${vezes.size && vezes.size < tocadas.length ? ` (${vezes.size} diferentes)` : ""}`],
    mais?.[1] > 1 && ["Mais tocada", `${esc(mais[0])} (${mais[1]} vezes)`],
    fila && ["Tocando agora", agora ? `${nomeDe(agora)}${agora.cantor ? ` · 🎤 ${esc(agora.cantor)}` : ""}${agora.duracao ? ` · ${mmss(agora.tempo || 0)} de ${mmss(agora.duracao)}` : ""}${tom(agora.tom)}${agora.rodando === false ? " · pausada" : ""}` : "Nada"],
  ].filter(Boolean);
  return `<dl>${linhas.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`
    + (fila ? `<b>Na fila (${fila.length})</b>${meu ? " <small>a mesma em todos os seus palcos</small>" : ""}${fila.length ? `<ol>${fila.map((x) => `<li>${esc(x.nome)}: ${nomeDe(x)}<small>${tom(x.tom)} · pedida ${quandoFoi(x.pedido * 1000)}</small></li>`).join("")}</ol>` : "<p><small>Ninguém na fila.</small></p>"}` : "")
    + `<b>O que tocou</b> <small>da última para a primeira</small>${tocadas.length ? `<ol>${tocadas.map((x) => `<li>${esc(x.t)} <small>${quandoFoi(x.q)}</small></li>`).join("")}</ol>` : "<p><small>Nenhuma música ainda.</small></p>"}`;
}
async function carregarDetalhes(sala, caixa) {
  try { caixa.innerHTML = detalhesPalco(await api(`/api/palcos/detalhes?sala=${encodeURIComponent(sala)}`)); return true; }
  catch (e) { caixa.textContent = e.message; return false; }
}
function mostrarDetalhes(li) {
  const sala = li.dataset.sala, aberto = empAbertos.has(sala), caixa = li.querySelector(".pal-det"), b = li.querySelector("[data-det]");
  caixa.classList.toggle("escondido", !aberto);
  b.setAttribute("aria-expanded", aberto);
  b.textContent = aberto ? "▴ Detalhes" : "▾ Detalhes";
  if (aberto) carregarDetalhes(sala, caixa);
}
async function carregarSalas() {
  if (!WEB || !acesso.admin) return;
  const hist = api("/api/estatisticas").then(mostrarHistorico).catch((e) => { $("#hist-corpo").textContent = e.message; });
  try { empLista = await api("/api/palcos"); desenharPalcos(); } catch (e) { $("#emp-lista").textContent = e.message; }
  await hist;
}
function desenharPalcos() {
  $("#emp-lista").innerHTML = empLista.map((p) => `<li class="item" data-sala="${p.sala}"><div class="info"><div class="titulo">${p.meu ? "🎬 Seu palco" : "🎁 " + esc(p.nome)}</div>
    <div class="artista">${p.meu ? "aberto" : "temporário, criado"} em ${quandoFoi(p.criado)} · vale até ${quandoFoi(p.exp)}${p.atual ? " · <b>o mais novo</b>" : ""}</div></div>
    <div class="acoes-item"><button class="btn btn-pequeno" data-det="${p.sala}" aria-expanded="false">▾ Detalhes</button>${p.meu ? "" : `<button class="btn btn-pequeno" data-mais="${p.sala}" aria-expanded="false">⏱ Estender</button>`}<button class="btn btn-pequeno" data-ver="${p.sala}">🔗 Link</button><button class="btn btn-pequeno" data-fim="${p.sala}">⏹ Finalizar</button></div>${p.meu ? "" : `<div class="pal-mais escondido">Somar ao prazo: ${[[0.25, "+6 horas"], [1, "+1 dia"], [3, "+3 dias"], [7, "+7 dias"]].map(([n, t]) => `<button class="btn btn-pequeno" data-somar="${n}">${t}</button>`).join("")}<small>O link, o QR code e a fila continuam os mesmos.</small></div>`}<div class="pal-det escondido">Carregando…</div></li>`).join("")
    || `<li class="aviso-fino">Nenhum palco valendo agora. Ao abrir o palco, ele aparece aqui.</li>`;
  for (const li of document.querySelectorAll("#emp-lista [data-sala]")) if (empAbertos.has(li.dataset.sala)) mostrarDetalhes(li);
}
function mostrarLinkPalco(p) {
  const link = p.meu ? `${location.origin}/celular#${p.convite}` : `${location.origin}/#p=${p.token}`;
  $("#emp-link").value = link;
  $("#emp-link-nome").textContent = p.meu ? "Seu palco: link dos celulares, o mesmo do QR code. Quem tiver o link entra na fila." : `${p.nome}: quem tiver este link abre o palco.`;
  $("#emp-whats").href = "https://wa.me/?text=" + encodeURIComponent(p.meu ? `🎤 Escolha sua música no nerdookê:\n${link}`
    : `🎤 Seu palco do nerdookê "${p.nome}" está pronto! Vale até ${quandoFoi(p.exp)}.\n\nAbra este link no Chrome do computador ligado na TV:\n${link}`);
  $("#emp-res").classList.remove("escondido");
  $("#emp-res").scrollIntoView({ block: "nearest", behavior: "smooth" });
}
$("#emp-dias").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-dias]");
  if (!b) return;
  empDias = Number(b.dataset.dias);
  document.querySelectorAll("#emp-dias [data-dias]").forEach((x) => { x.classList.toggle("btn-primario", x === b); x.setAttribute("aria-pressed", x === b); });
});
$("#emp-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("#emp-criar").disabled = true;
  try {
    const p = await api("/api/emprestados", { corpo: { nome: $("#emp-nome").value, dias: empDias } });
    $("#emp-nome").value = "";
    mostrarLinkPalco(p);
    await carregarSalas();
  } catch (e) { toast(e.message, 5000); } finally { $("#emp-criar").disabled = false; }
});
$("#emp-copiar").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#emp-link").value); toast("Link copiado"); } catch { $("#emp-link").select(); }
});
$("#emp-lista").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button"), li = b?.closest("li"), p = empLista.find((x) => x.sala === li?.dataset.sala);
  if (!p) return;
  if (b.dataset.mais) return b.setAttribute("aria-expanded", !li.querySelector(".pal-mais").classList.toggle("escondido"));
  if (b.dataset.somar) {
    const botoes = li.querySelectorAll("[data-somar]");
    botoes.forEach((x) => { x.disabled = true; }); // dois cliques não somam duas vezes
    try {
      const r = await api("/api/palcos/estender", { corpo: { sala: p.sala, dias: Number(b.dataset.somar) } });
      toast(`${p.nome}: vale até ${quandoFoi(r.exp)}`, 5000);
      await carregarSalas();
    } catch (e) { toast(e.message, 5000); botoes.forEach((x) => { x.disabled = false; }); }
    return;
  }
  if (b.dataset.det) { if (!empAbertos.delete(p.sala)) empAbertos.add(p.sala); return mostrarDetalhes(b.closest("li")); }
  if (b.dataset.ver) return mostrarLinkPalco(p);
  const ultimo = p.meu && empLista.filter((x) => x.meu).length === 1;
  if (!confirm(`Finalizar ${p.meu ? "o seu palco" : `o palco "${p.nome}"`}? O link e o QR code dele param de funcionar${!p.meu || ultimo ? " e a fila é apagada" : ""}. Uma música que já esteja tocando vai até o fim.`)) return;
  await finalizar({ sala: p.sala }, "Palco finalizado");
});
async function finalizar(corpo, msg) {
  try { await api("/api/palcos/finalizar", { corpo }); $("#emp-res").classList.add("escondido"); toast(msg); } catch (e) { toast(e.message, 5000); }
  await Promise.all([carregarSalas(), atualizarFila()]);
}
$("#sala-nova").addEventListener("click", () => {
  if (!empLista.some((p) => p.meu)) return toast("Você não tem palco aberto.");
  if (confirm("Finalizar todos os seus palcos? Os QR codes param de funcionar e a fila é apagada. Os temporários continuam.")) finalizar({ todos: true }, "Seus palcos foram finalizados");
});
function mostrarHistorico(d) {
  const situacao = (p) => (p.vencido ? (p.fim ? "finalizado" : "encerrado") : p.aoVivo ? "🟢 ligado agora" : !p.aberto ? "ainda não aberto" : `visto ${quandoFoi(p.visto)}`);
  $("#hist-corpo").innerHTML = d.palcos.map((p) => `<details class="hist-palco" data-sala="${esc(p.sala)}"><summary><b>${esc(p.tipo === "admin" ? "Seu palco" : p.nome || "(sem nome)")}</b>
    <small>criado ${quandoFoi(p.criado)} · ${situacao(p)} · ${p.musicas} música${p.musicas === 1 ? "" : "s"}</small></summary>
    <p class="hist-acoes">${p.vencido ? "" : `<button class="btn btn-pequeno" data-fim="${esc(p.sala)}">⏹ Finalizar este palco</button>`}<button class="btn btn-pequeno" data-apagar="${esc(p.sala)}">🗑 Excluir do histórico</button></p><div class="pal-det">Carregando…</div></details>`).join("") || "Nenhum palco ainda.";
  $("#hist-limpar").classList.toggle("escondido", !d.palcos.length);
}
$("#hist-corpo").addEventListener("toggle", async (ev) => { // abriu um palco: busca os detalhes
  const det = ev.target;
  if (!det.open || det.dataset.lido) return;
  det.dataset.lido = "1";
  if (!await carregarDetalhes(det.dataset.sala, det.querySelector(".pal-det"))) det.dataset.lido = "";
}, true);
$("#hist-corpo").addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (b?.dataset.fim && confirm("Finalizar este palco? O link e o QR code dele param de funcionar. Uma música que já esteja tocando vai até o fim.")) await finalizar({ sala: b.dataset.fim }, "Palco finalizado");
  if (b?.dataset.apagar && confirm("Excluir este palco do histórico? A lista de músicas dele não volta. Se ele estiver aberto, continua funcionando.")) await apagarHist({ sala: b.dataset.apagar }, "Excluído do histórico");
});
async function apagarHist(corpo, msg) {
  try { await api("/api/historico/apagar", { corpo }); toast(msg); } catch (e) { toast(e.message, 5000); }
  await carregarSalas();
}
$("#hist-limpar").addEventListener("click", () => {
  if (confirm("Limpar o histórico de todos os palcos? Não dá para desfazer. Os palcos abertos continuam funcionando, e a lista Mais cantadas não muda.")) apagarHist({ todos: true }, "Histórico limpo");
});
for (const id of ["#hist-atualizar", "#emp-atualizar"]) $(id).addEventListener("click", carregarSalas);

async function carregarAdmin() {
  if (!(await verAcesso()).admin) return;
  const [c, s] = await Promise.all([api("/api/config"), api("/api/status")]);
  mostrarSenhaAdmin(c.senha_admin);
  $("#cfg-senha-endereco").textContent = (s.endereco_celular || "").replace(/\/celular$/, "/#admin");
  $("#cfg-chave").value = c.youtube_api_key;
  $("#cfg-download").checked = c.permitir_download_youtube;
  cfgLido = cfgTela();
  demucsOk = Boolean(s.demucs);
  await atualizarFilaVoz();
  renderLista();
  carregarGravacoes();
}

// ---------------------------------------------------------------- painéis "Preparar a nota" e "Preparando agora"
// Os dois mostram a mesma fila do Demucs (uma música por vez): a nota é um pedaço dela.
let filaPausada = false, demucsOk = true, segVoz = null, segMelodia = null;
async function lerEstadoFila() {
  const d = await api("/api/nota/fila").catch(() => null);
  if (d) { filaPausada = d.pausada; segVoz = d.seg_voz || segVoz; segMelodia = d.seg_melodia || segMelodia; }
}
// minutos por música: o tempo medido das últimas de cada tipo (quando já há), senão a média guardada.
// Tirar a voz leva minutos; quando a voz já foi tirada, ler a melodia leva segundos.
const minVoz = () => (segVoz ? segVoz / 60 : MIN_POR_MUSICA.voz);
const minItem = (t) => (t.so_melodia ? (segMelodia ? segMelodia / 60 : MIN_POR_MUSICA.melodia) : minVoz());
const somaMin = (itens) => itens.reduce((n, [, t]) => n + minItem(t), 0);
// "(7 de 1777 · ≈ 3,5 dias)" no título do painel
function contador(el, feitas, total, minutos) {
  el.innerHTML = total ? `(${feitas} de ${total}${minutos > 0 ? ` <span class="estimativa">· ≈ ${duracaoTexto(minutos)}</span>` : ""})` : "";
}
const FILA_MAX_LISTA = 60; // com milhares na fila, a lista mostra só as primeiras
async function atualizarFilaVoz() {
  tarefas = await api("/api/tarefas").catch(() => tarefas);
  await lerEstadoFila();
  renderFilaNota();
}
// a etapa em que a música está: "Passo 2 de 5 · Igualando o volume…" (tirar a voz também mostra a %)
function faseTarefa(t) {
  const nome = (t.mensagem || "Preparando…").replace(/…$/, "") + (t.etapa === "voz" ? `… ${t.progresso || 0}%` : "…");
  return t.passos?.length && t.passo ? `Passo ${t.passo} de ${t.passos.length} · ${nome}` : nome;
}
function fracTarefa(t) {
  if (!t.passos?.length || !t.passo) return (t.progresso || 0) / 100;
  // tirar a voz leva quase todo o tempo; as outras etapas valem um pedaço igual do que sobra
  const dentro = t.etapa === "voz" ? (t.progresso || 0) / 100 : 0.5;
  return Math.min(1, (t.passo - 1 + dentro) / t.passos.length);
}
// a lista das etapas da música, com a atual em destaque: ✓ feitas, ▶ a de agora, · as que faltam
function etapasTarefa(t) {
  if (!t.passos?.length) return "";
  return `<ol class="etapas">${t.passos.map((n, i) => {
    const c = i + 1 < t.passo ? "feita" : i + 1 === t.passo ? "agora" : "";
    return `<li class="${c}">${c === "feita" ? "✓" : c === "agora" ? "▶" : "·"} ${esc(n)}</li>`;
  }).join("")}</ol>`;
}
function situacao(el, texto, classe = "") { el.textContent = texto; el.className = `imp-resumo-curto ${classe}`; }
function barras(idBarra, idMini, pct, vazio) {
  $(idBarra).style.width = $(idMini).style.width = `${Math.max(0, Math.min(100, pct))}%`;
  $(idMini).parentElement.classList.toggle("vazio", vazio);
}
function renderFilaNota() {
  const demucs = Object.entries(tarefas).filter(([, t]) => t.tipo === "demucs");
  const lista = demucs.filter(([, t]) => t.estado === "rodando" || t.estado === "fila")
    .sort(([, a], [, b]) => (a.estado === "rodando" ? -1 : b.estado === "rodando" ? 1 : (a.pedido || 0) - (b.pedido || 0)));
  const feitas = demucs.filter(([, t]) => t.estado === "ok").length, total = feitas + lista.length;
  const agora = lista.find(([, t]) => t.estado === "rodando");
  const mAgora = agora && (catalogo.find((x) => x.id === agora[0]) || agora[1]);
  const fase = (t) => faseTarefa(t).toLowerCase();
  const fracAgora = agora ? fracTarefa(agora[1]) : 0;
  const restoAte = (n) => Math.max(0, somaMin(lista.slice(0, n)) - (agora ? fracAgora * minItem(agora[1]) : 0));
  const restoFila = restoAte(lista.length); // até a fila inteira acabar

  // ---- Preparando agora
  contador($("#cfg-fila-cont"), feitas, total, restoFila);
  if (!lista.length) situacao($("#fila-resumo-curto"), "✅ nada na fila");
  else if (filaPausada) situacao($("#fila-resumo-curto"), agora ? "⏸ pausando depois desta" : `⏸ pausada (faltam ${lista.length})`, "pausada");
  else situacao($("#fila-resumo-curto"), agora ? `▶ ${mAgora.titulo || ""} — ${fase(agora[1])}` : "na fila", "rodando");
  barras("#fila-progresso", "#fila-mini", total ? ((feitas + fracAgora) / total) * 100 : 0, !lista.length);
  $("#fila-atual").innerHTML = agora
    ? `▶ ${esc(mAgora.titulo || "")}<small>${esc(mAgora.artista || "")} • ${fase(agora[1])}${lista.length > 1 ? ` • faltam ${lista.length - 1} (≈ ${duracaoTexto(restoFila)})` : ""}</small>${etapasTarefa(agora[1])}`
    : lista.length ? (filaPausada ? `⏸ Pausada (faltam ${lista.length}, ≈ ${duracaoTexto(restoFila)} quando continuar).` : "Começando…") : "✅ Nada na fila agora.";
  $("#fila-pausar").classList.toggle("escondido", !lista.length || filaPausada);
  $("#fila-continuar").classList.toggle("escondido", !filaPausada);
  $("#cfg-cancelar-todas").classList.toggle("escondido", !lista.length);
  porHtml($("#cfg-fila-lista"), lista.slice(0, FILA_MAX_LISTA).map(([id, t]) => {
    const m = catalogo.find((x) => x.id === id) || t;
    const f = t.estado === "fila" ? (filaPausada ? "Pausada" : "Na fila") : faseTarefa(t);
    return `<li><div class="info"><b>${esc(m.titulo || id)}</b><small>${esc(m.artista || "")} • ${f}${t.nota ? " • nota" : ""}</small>
      ${t.estado === "rodando" ? `${etapasTarefa(t)}<div class="barra"><div style="width:${Math.round(fracTarefa(t) * 100)}%"></div></div>` : ""}</div>
      <button class="btn" data-cancelar="${esc(id)}">Cancelar</button></li>`;
  }).join("") + (lista.length > FILA_MAX_LISTA ? `<li class="mais">… e mais ${lista.length - FILA_MAX_LISTA}</li>` : ""));

  // ---- Preparar a nota
  const comVoz = catalogo.filter((m) => !ehKaraoke(m)); // versões karaokê: "Preparar nota" na própria música
  const prontas = comVoz.filter((m) => m.melodia).length, todasProntas = comVoz.length > 0 && prontas === comVoz.length;
  const naFila = lista.filter(([, t]) => t.nota), agoraNota = agora && agora[1].nota ? agora : null;
  const posUltimaNota = lista.reduce((p, [, t], i) => (t.nota ? i + 1 : p), 0);
  const restoNota = restoAte(posUltimaNota); // a fila anda em ordem: a nota acaba quando passar a última dela
  const foraDaFila = Math.max(0, comVoz.length - prontas - naFila.length);
  contador($("#nota-cont"), prontas, comVoz.length,
    naFila.length ? restoNota : foraDaFila * minVoz());
  if (naFila.length) situacao($("#nota-resumo-curto"), filaPausada ? `⏸ pausada (${naFila.length} na fila)` : `▶ preparando (${naFila.length} na fila)`, filaPausada ? "pausada" : "rodando");
  else situacao($("#nota-resumo-curto"), todasProntas ? "✅ todas prontas" : comVoz.length ? `faltam ${comVoz.length - prontas}` : "");
  const fracNota = agoraNota ? fracAgora : 0;
  barras("#nota-progresso", "#nota-mini", comVoz.length ? ((prontas + fracNota) / comVoz.length) * 100 : 0, !comVoz.length);
  const mNota = agoraNota && (catalogo.find((x) => x.id === agoraNota[0]) || agoraNota[1]);
  $("#nota-atual").innerHTML = agoraNota
    ? `▶ ${esc(mNota.titulo || "")}<small>${esc(mNota.artista || "")} • ${fase(agoraNota[1])}${naFila.length > 1
      ? ` • faltam ${naFila.length - 1}, todas prontas em ≈ ${duracaoTexto(restoNota)} (a fila anda em ordem)` : ""}</small>`
    : naFila.length ? (filaPausada ? `⏸ Pausada (${naFila.length} na fila).`
      : `${naFila.length} na fila, esperando a vez (a voz das importadas vem antes): a nota de todas fica pronta em ≈ ${duracaoTexto(restoNota)}.`)
    : todasProntas ? "✅ Todas as músicas estão com a nota pronta."
    : `Faltam ${foraDaFila} músicas sem nota (≈ ${duracaoTexto(foraDaFila * minVoz())} de preparo, depois do que já está na fila).`;
  $("#cfg-nota-todas").classList.toggle("escondido", todasProntas);
  $("#cfg-nota-todas").disabled = !demucsOk;
  $("#cfg-nota-todas").textContent = naFila.length ? "▶ Pôr as que faltam na fila" : "▶ Preparar todas";
  $("#nota-pausar").classList.toggle("escondido", !naFila.length || filaPausada);
  $("#nota-continuar").classList.toggle("escondido", !filaPausada || !naFila.length);
  $("#nota-cancelar").classList.toggle("escondido", !naFila.length);
}
$("#cfg-fila-lista").addEventListener("click", async (ev) => {
  const b = ev.target.closest("[data-cancelar]");
  if (!b) return;
  await api("/api/nota/cancelar", { corpo: { id: b.dataset.cancelar } }).catch((e) => toast(e.message));
  await atualizarFilaVoz();
  renderLista();
});
async function cancelarFila(corpo, pergunta) {
  if (!confirm(pergunta)) return;
  const r = await api("/api/nota/cancelar", { corpo }).catch((e) => toast(e.message));
  if (r) toast(`${r.canceladas} música(s) tirada(s) da fila`);
  await atualizarFilaVoz();
  renderLista();
}
$("#cfg-cancelar-todas").addEventListener("click", () => cancelarFila({ todas: true },
  "Tirar todas as músicas da fila? A que está sendo preparada agora para. Dá para pôr de novo depois."));
$("#nota-cancelar").addEventListener("click", () => cancelarFila({ so_nota: true },
  "Tirar da fila as músicas que iam preparar a nota? As que já estão prontas continuam prontas."));
async function pausarFila(sim) {
  try {
    filaPausada = (await api("/api/nota/pausar", { corpo: { pausar: sim } })).pausada;
    toast(sim ? "Fila pausada: termina a música atual e espera." : "Fila retomada", 4000);
  } catch (e) { toast(e.message); }
  await atualizarFilaVoz();
  vigiarTarefas();
}
for (const id of ["#nota-pausar", "#fila-pausar"]) $(id).addEventListener("click", () => pausarFila(true));
for (const id of ["#nota-continuar", "#fila-continuar"]) $(id).addEventListener("click", () => pausarFila(false));
$("#cfg-salvar").addEventListener("click", async () => {
  try {
    // só o que mudou nesta tela: o celular e o painel do Palco podem ter mudado o resto enquanto isso
    const agora_ = cfgTela(), corpo = {};
    for (const [k, v] of Object.entries(agora_)) if (v !== cfgLido[k]) corpo[k] = v;
    if (Object.keys(corpo).length) await api("/api/config", { corpo });
    cfgLido = agora_;
    await carregarTudo();
    canal?.postMessage({ tipo: "config" });
    toast("Configurações salvas");
  } catch (e) { toast(e.message); }
});

// ================================================================ ponte entre a janela principal e a do palco
function palcoVivo() { return MODO_PALCO || Date.now() - ultimoEstado < 2500; }

function enviarPalco(msg) {
  if (!canal) return toast("Este navegador não consegue abrir o palco em outra janela.");
  if (palcoVivo()) canal.postMessage(msg);
  else { pendentes.push(msg); garantirPalco(); }
}
function garantirPalco() {
  if (MODO_PALCO || palcoVivo()) return true;
  return !!abrirJanelaPalco();
}
function abrirJanelaPalco() {
  // segundo monitor, se o navegador deixar; senão, onde a janela do palco estava da última vez
  let pos = "width=1280,height=720";
  const outra = telasExtras?.screens?.find((t) => t !== telasExtras.currentScreen);
  const g = lerJSON("palcoPos", null);
  if (outra) pos = `left=${outra.availLeft},top=${outra.availTop},width=${outra.availWidth},height=${outra.availHeight}`;
  else if (g) pos = `left=${g.x},top=${g.y},width=${g.w},height=${g.h}`;
  // "" primeiro: se a janela já existe, só pega a referência sem recarregar (não interrompe a música)
  const w = window.open("", "videoke-palco" + PALCO.slice(0, 20), "popup," + pos);
  if (!w) {
    toast("O navegador bloqueou a janela do palco. Permita pop-ups para este endereço e clique em 🖥 Abrir palco.", 9000);
    return null;
  }
  let jaEhPalco = false;
  try { jaEhPalco = w.location.search.includes("palco"); } catch {}
  if (!jaEhPalco) w.location.href = "/?palco=1" + (PALCO ? "#p=" + PALCO : "");
  palcoJanela = w;
  pedirCheia = true;
  return w;
}
function delegarTelaCheia() {
  // passa o clique de quem está no controle para a janela do palco poder entrar em tela cheia
  const w = palcoJanela && !palcoJanela.closed ? palcoJanela : null;
  try {
    if (w) w.postMessage({ tipo: "tela-cheia" }, { targetOrigin: location.origin, delegate: "fullscreen" });
    else canal.postMessage({ tipo: "tela-cheia" });
  } catch { canal.postMessage({ tipo: "tela-cheia" }); }
}

if (!MODO_PALCO) {
  // controles do palco ficam nesta tela e mandam tudo para a janela do palco
  const ctl = $("#controles");
  $("#rc-controles").appendChild(ctl);
  let arrastandoRc = false;
  ctl.addEventListener("click", (ev) => {
    const b = ev.target.closest("button[id]");
    if (!b) return;
    ev.stopPropagation();
    ev.preventDefault();
    if (b.id === "btn-trocar-letra") return abrirTrocaLetra(); // a janela abre aqui
    if (palcoVivo()) canal.postMessage({ tipo: "clicar", id: b.id });
  }, true);
  for (const fim of ["pointerup", "pointercancel"]) ctl.addEventListener(fim, () => setTimeout(() => (arrastandoRc = false)), true);
  for (const tipo of ["input", "change", "pointerdown"]) {
    ctl.addEventListener(tipo, (ev) => {
      const el = ev.target;
      if (el.tagName !== "INPUT" || !el.id) return;
      ev.stopPropagation();
      if (tipo === "pointerdown") { if (el.id === "progresso") arrastandoRc = true; return; }
      if (el.id === "progresso" && tipo === "input") return;
      if (el.id === "progresso") arrastandoRc = false;
      if (palcoVivo()) canal.postMessage({ tipo: "valor", id: el.id, v: el.value, evento: tipo });
    }, true);
  }
  document.querySelectorAll("[data-rc]").forEach((b) => b.addEventListener("click", () => {
    if (palcoVivo()) canal.postMessage({ tipo: "clicar", id: b.dataset.rc });
  }));
  $("#rc-abrir").addEventListener("click", async () => {
    if (palcoVivo()) { pedirCheia = false; return toast("O palco já está aberto. Arraste a janela para a TV ou o segundo monitor."); }
    // abre já (no clique), senão o navegador pode bloquear como pop-up; depois leva para o outro monitor
    const w = abrirJanelaPalco();
    if (w && !telasExtras && window.screen.isExtended && "getScreenDetails" in window) {
      try {
        telasExtras = await window.getScreenDetails();
        const outra = telasExtras.screens.find((t) => t !== telasExtras.currentScreen);
        if (outra) { w.moveTo(outra.availLeft, outra.availTop); w.resizeTo(outra.availWidth, outra.availHeight); }
      } catch {}
    }
  });
  $("#rc-cheia").addEventListener("click", () => {
    if (!palcoVivo()) return toast("Abra o palco primeiro.");
    delegarTelaCheia();
  });

  function aplicarEstado(d) {
    if (d.guia && (d.guia.on !== !!status.voz_guia || d.guia.vol !== status.volume_guia)) {
      status.voz_guia = d.guia.on; status.volume_guia = d.guia.vol; mostrarGuia();
    }
    // o painel mostra o valor do Admin; o que o cantor mudou pelo celular vale só na vez dele
    if (d.tamanho_letra && d.tamanho_letra !== status.tamanho_letra) {
      status.tamanho_letra = d.tamanho_letra;
    }
    if (d.atraso_som != null && d.atraso_som !== status.atraso_som) { status.atraso_som = d.atraso_som; mostrarAtraso(d.atraso_som); }
    for (const [id, x] of Object.entries(d.ctrl || {})) {
      const el = document.getElementById(id);
      if (!el || !ctl.contains(el)) continue;
      if (el.className !== x.c) el.className = x.c;
      if (x.t !== undefined && el.textContent !== x.t) el.textContent = x.t;
      if (x.v !== undefined && el !== document.activeElement && !(id === "progresso" && arrastandoRc)) el.value = x.v;
      el.disabled = !!x.d;
      if (x.title && el.title !== x.title) el.title = x.title;
    }
    atualizarRemoto();
  }
  // ---- tom e nota do vídeo do YouTube: o som do palco passa por esta janela (tom-video.js) e, com o microfone,
  // serve para dar a nota (nota-video.js)
  let somVideo = null, ouvinte = null, tomN = 0, videoDe = null, inicioDe = null, ligandoSom = false;
  function desenharSomVideo() {
    const pode = podeMudarTom(), tocando = palcoVivo() && estadoPalco?.tela === "youtube";
    $("#rc-yt").classList.toggle("chamando", tocando && pode && !somVideo);
    $("#rc-yt-parar").classList.toggle("escondido", !tocando);
    $("#rc-yt-valor").textContent = tomN > 0 ? `+${tomN}` : tomN < 0 ? `−${-tomN}` : "0";
    $("#rc-yt-menos").disabled = $("#rc-yt-mais").disabled = $("#rc-yt-ligar").disabled = !pode || !tocando || ligandoSom;
    $("#rc-yt-ligar").classList.toggle("escondido", !!somVideo && (!!ouvinte || !notaPermitida()));
    $("#rc-yt-ligar").textContent = somVideo ? "🎤 Ligar nota" : notaPermitida() ? "🎤 Ligar nota e tom" : "🎵 Ligar tom";
    $("#rc-yt-titulo").textContent = !tocando ? "🎬 Nota e tom no karaokê do YouTube" : ouvinte ? "🎤 Ouvindo a música e a sua voz: a nota sai no fim do vídeo" : somVideo ? "🎬 Vídeo do YouTube, sem nota" : "🎬 Quer nota ou mudar o tom deste vídeo?";
    $("#rc-yt-dica").textContent = !pode ? "Este navegador não ouve o som do vídeo: use o Chrome ou o Edge no computador."
      : !tocando ? "O botão funciona quando um karaokê do YouTube estiver tocando no palco."
      : somVideo ? "O som está saindo por esta janela: deixe ela aberta. A nota é aproximada, porque o vídeo não tem a voz do cantor."
      : "Ligue no começo da música. O navegador pede para compartilhar: escolha a guia “nerdookê: palco”, com o áudio ligado.";
  }
  function acompanharSomDoVideo(tela, d) {
    if (tela === "youtube" && (d.yt !== videoDe || d.ytInicio !== inicioDe)) { // cada vídeo começa do zero
      videoDe = d.yt; inicioDe = d.ytInicio; tomN = 0; // o mesmo vídeo duas vezes seguidas também é outra vez
      somVideo?.setTom(0); ouvinte?.zerar();
      // começado por um clique aqui (fila, "Começar já"): o navegador só deixa pedir o som logo depois do clique
      if (querSozinho() && perguntado !== d.yt && navigator.userActivation?.isActive) ligarSomVideo();
      perguntado = null;
    }
    if (tela !== "youtube") videoDe = null; // o mesmo vídeo de novo também
    if (tela === "palco") somVideo?.desligar(); // música do catálogo: o som volta a sair direto do palco
    const tomDoVideo = tela === "youtube" && somVideo ? tomN : null; // o palco conta ao celular do cantor
    if (d && d.ytTom !== undefined && d.ytTom !== tomDoVideo) canal.postMessage({ tipo: "yt-som", tom: tomDoVideo });
    if (ouvinte && !notaPermitida()) { ouvinte.parar(); ouvinte = null; }
    desenharSomVideo();
  }
  // pedir sozinho: antes de o vídeo começar, para a nota valer desde o início. O navegador sempre pergunta.
  let perguntado = null;
  const querSozinho = () => podeMudarTom() && !somVideo && !ligandoSom && localStorage.getItem("ytSozinho") !== "0";
  $("#rc-yt-auto").checked = localStorage.getItem("ytSozinho") !== "0";
  $("#rc-yt-auto").addEventListener("change", (e) => localStorage.setItem("ytSozinho", e.target.checked ? "1" : "0"));
  $("#rc-yt-auto").closest("label").classList.toggle("escondido", !podeMudarTom());
  pedirSomEAbrir = async (id, abrir) => {
    if (!querSozinho()) return abrir();
    let abriu = false;
    const umaVez = () => { if (!abriu) { abriu = true; abrir(); } };
    if (palcoVivo() && estadoPalco?.tela === "palco") umaVez(); // toca por cima de uma música do catálogo: ela precisa parar antes
    else if (!garantirPalco()) return umaVez();
    const limite = setTimeout(umaVez, 15000); // a pergunta ficou sem resposta: o vídeo não espera para sempre
    for (let i = 0; i < 40 && !(palcoVivo() && estadoPalco?.tela !== "palco"); i++) await new Promise((r) => setTimeout(r, 100));
    perguntado = id;
    if (palcoVivo()) { window.focus(); await ligarSomVideo(); }
    clearTimeout(limite);
    umaVez();
  };
  async function ouvirCantor() {
    const som = somVideo;
    if (!som || ouvinte || !notaPermitida()) return;
    const microfone = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } })
      .catch((e) => toast("Sem nota: não consegui usar o microfone (" + e.message + "). O tom funciona.", 6000));
    if (microfone && somVideo === som && !ouvinte) ouvinte = ouvirVideo(som.ctx, som.fonte, microfone, () => tomN);
    else microfone?.getTracks().forEach((t) => t.stop());
  }
  async function ligarSomVideo() {
    if (ligandoSom) return;
    if (somVideo) { // o som já veio; faltou o microfone
      ligandoSom = true;
      await ouvirCantor();
      ligandoSom = false;
      return desenharSomVideo();
    }
    ligandoSom = true;
    desenharSomVideo();
    try {
      const som = await ligarTomDoVideo(() => {
        ouvinte?.parar();
        somVideo = ouvinte = null;
        if (estadoPalco?.tela === "youtube") toast("O som do vídeo desligou aqui: ele segue no tom original e sem nota.", 5000);
        tomN = 0;
        desenharSomVideo();
      });
      somVideo = som;
      if (estadoPalco?.tela === "palco") som.desligar(); // a música trocou enquanto o navegador perguntava
      else {
        canal.postMessage({ tipo: "som-fora" });
        await ouvirCantor();
      }
    } catch (e) { toast(e.message, 7000); }
    ligandoSom = false;
    desenharSomVideo();
  }
  async function mudarTomVideo(dt) {
    if (!somVideo) await ligarSomVideo();
    if (somVideo) {
      tomN = Math.max(-12, Math.min(12, tomN + dt));
      somVideo.setTom(tomN);
      canal.postMessage({ tipo: "yt-som", tom: tomN });
    }
    desenharSomVideo();
  }
  tomDoCelular = (d) => { if (somVideo && estadoPalco?.tela === "youtube") mudarTomVideo(d); };
  function fecharNotaDoVideo(id) {
    if (!ouvinte || id !== videoDe) return;
    const r = ouvinte.resultado();
    ouvinte.zerar();
    if (r.motivo) return toast(`Sem nota: ${r.motivo}.`, 7000);
    tomN = 0;
    somVideo.setTom(0); // os sons da nota saem no tom deles
    canal.postMessage({ tipo: "yt-nota", id, ...r });
  }
  $("#rc-yt-ligar").addEventListener("click", ligarSomVideo);
  $("#rc-yt-menos").addEventListener("click", () => mudarTomVideo(-1));
  $("#rc-yt-mais").addEventListener("click", () => mudarTomVideo(1));

  function atualizarRemoto() {
    const vivo = palcoVivo(), d = vivo ? estadoPalco : null;
    $("#aba-palco-luz").classList.toggle("on", vivo);
    $("#rc-estado").classList.toggle("on", vivo);
    $("#rc-estado").textContent = !vivo ? "Palco fechado: clique em 🖥 Abrir palco"
      : d?.somPreso ? "🔇 O palco está sem som: clique uma vez na janela do palco para a música começar"
      : d?.tela_cheia ? "Palco aberto • tela cheia" : "Palco aberto • clique nele (ou em ⛶) para a tela cheia";
    $("#rc-estado").classList.toggle("alerta", !!d?.somPreso);
    $("#rc-abrir").textContent = vivo ? "🖥 Palco aberto" : "🖥 Abrir palco";
    const tela = d?.tela || "espera";
    $("#rc-titulo").textContent = tela === "espera" ? "Nada tocando" : d.titulo;
    $("#rc-sub").textContent = tela === "espera" ? (vivo ? "O palco mostra o QR code para os celulares." : "")
      : `${d.artista || ""}${d.cantor ? (d.artista ? " — " : "") + "🎤 " + d.cantor : ""}`;
    $("#rc-controles").classList.toggle("escondido", tela !== "palco");
    renderOpcoes(tela === "palco" ? d?.opcoes : null, d?.ctrl || {});
    acompanharSomDoVideo(tela, d);
    $("#rc-placar").classList.toggle("escondido", d?.placar == null);
    if (d?.placar != null) $("#rc-placar-valor").textContent = d.placar;
    $("#rc-proximo").classList.toggle("escondido", !d?.proximo);
    if (d?.proximo) {
      $("#rc-proximo-nome").textContent = d.proximo.nome;
      $("#rc-proximo-musica").textContent = d.proximo.musica;
      $("#rc-proximo-cont").textContent = d.proximo.cont;
    }
    atualizarMini();
  }
  // ---- painel de opções: chaves grandes que ligam e desligam no palco
  const OPCOES = [
    { k: "voz", tecla: "v", nome: "Voz do cantor original", desc: "Desligada, toca só o instrumental." },
    { k: "letra", tecla: "l", nome: "Letra do nerdookê por cima do vídeo", desc: "Só para vídeos que não mostram a letra. Normalmente a letra já vem no vídeo." },
    { k: "nota", tecla: "n", nome: "Nota (pontuação)", desc: "Avalia a afinação da sua voz no microfone, dentro do tom da música." },
    { k: "mic", tecla: "m", nome: "Microfone na caixa", desc: "Sua voz sai pela caixa de som, com eco.",
      faixas: [["vol-voz", "Volume"], ["eco", "Eco"]] },
    { k: "dueto", tecla: "d", nome: "Dueto", desc: "Letra colorida por cantor. Clique numa linha no palco para trocar quem canta." },
    { k: "gravar", tecla: "g", nome: "Gravar", desc: "Grava a música com a sua voz. Fica em Admin → Gravações." },
  ];
  const listaOp = $("#rc-opcoes-lista");
  listaOp.innerHTML = OPCOES.map((o) => `
    <div class="rc-opcao" data-k="${o.k}">
      <div class="rc-opcao-topo">
        <div class="opcao-texto"><b>${o.nome} <kbd>${o.tecla.toUpperCase()}</kbd></b><small class="rc-opcao-desc">${o.desc}</small></div>
        <label class="chave grande"><input type="checkbox" data-tecla="${o.tecla}" aria-label="${o.nome}"><span class="trilho"></span></label>
      </div>
      ${(o.faixas || []).map(([id, nome]) => `<label class="rc-faixa"><span>${nome}</span>
        <input type="range" min="0" max="100" data-alvo="${id}"></label>`).join("")}
      <button class="btn rc-preparar escondido">Preparar nota desta música</button>
    </div>`).join("");
  const bloqueioOp = {}; // evita que o estado antigo desfaça o clique enquanto o palco responde
  listaOp.addEventListener("change", (ev) => {
    const cx = ev.target.closest("input[data-tecla]");
    if (!cx) return;
    const k = cx.closest(".rc-opcao").dataset.k;
    bloqueioOp[k] = Date.now();
    if (palcoVivo()) canal.postMessage({ tipo: "tecla", key: cx.dataset.tecla, code: "", shift: false });
  });
  listaOp.addEventListener("input", (ev) => {
    const r = ev.target.closest("input[data-alvo]");
    if (r && palcoVivo()) canal.postMessage({ tipo: "valor", id: r.dataset.alvo, v: r.value, evento: "input" });
  });
  listaOp.addEventListener("click", (ev) => {
    const b = ev.target.closest(".rc-preparar");
    if (b && palcoVivo()) canal.postMessage({ tipo: "clicar", id: "btn-preparar-nota" });
  });
  function renderOpcoes(op, ctrl) {
    $("#rc-opcoes").classList.toggle("escondido", !op);
    if (!op) return;
    for (const card of listaOp.children) {
      const k = card.dataset.k, x = op[k];
      if (!x) continue;
      const cx = card.querySelector("input[data-tecla]");
      if (!(Date.now() - (bloqueioOp[k] || 0) < 1200)) cx.checked = !!x.on;
      cx.disabled = !x.ok && !x.on;
      card.classList.toggle("indisponivel", !x.ok && !x.on);
      card.classList.toggle("ligada", !!x.on);
      const desc = card.querySelector(".rc-opcao-desc");
      const texto = !x.ok && !x.on ? x.motivo : OPCOES.find((o) => o.k === k).desc;
      if (desc.textContent !== texto) desc.textContent = texto;
      card.querySelector(".rc-preparar").classList.toggle("escondido", !(x.preparar && !x.ok));
      card.querySelectorAll("input[data-alvo]").forEach((r) => {
        r.closest(".rc-faixa").classList.toggle("escondido", !x.on);
        const v = ctrl[r.dataset.alvo]?.v;
        if (v !== undefined && r !== document.activeElement) r.value = v;
      });
    }
  }

  canal?.addEventListener("message", ({ data: d }) => {
    if (d.tipo === "yt-fim") fecharNotaDoVideo(d.id);
    if (d.tipo === "yt-tom") tomDoCelular(d.d);
    if (d.tipo === "estado" || d.tipo === "pronto") {
      ultimoEstado = Date.now();
      if (d.tipo === "estado") { estadoPalco = d; aplicarEstado(d); }
      if (pendentes.length) { const p = pendentes; pendentes = []; p.forEach((m) => canal.postMessage(m)); }
      if (d.tipo === "pronto" && pedirCheia) {
        pedirCheia = false;
        if (navigator.userActivation?.isActive) delegarTelaCheia();
      }
    } else if (d.tipo === "toast") toast(d.msg, d.ms);
  });
  canal?.postMessage({ tipo: "ping" });
  setInterval(atualizarRemoto, 1000);
  atualizarRemoto();
  // já deram permissão para ver os monitores? então o palco abre direto no segundo
  if ("getScreenDetails" in window) {
    navigator.permissions?.query({ name: "window-management" })
      .then((p) => { if (p.state === "granted") window.getScreenDetails().then((d) => (telasExtras = d)); }).catch(() => {});
  }
} else {
  // ---- janela do palco
  mostrarTela("palco-espera");
  function enviarEstado() {
    const ctrl = {};
    document.querySelectorAll("#controles [id]").forEach((el) => {
      const input = el.tagName === "INPUT";
      ctrl[el.id] = { c: el.className, d: el.disabled, title: el.title,
        t: input || el.children.length ? undefined : el.textContent, v: input ? el.value : undefined };
    });
    canal?.postMessage({ tipo: "estado", tela: tocando ? "palco" : ytAtual ? "youtube" : "espera",
      id: tocando?.id, titulo: tocando?.titulo || ytAtual?.titulo || "", artista: tocando?.artista || "",
      duracao: tocando?.duracaoReal || tocando?.duracao, cantor: cantorAtual,
      placar: tocando && notaLigada && melodia && notaPermitida() ? notaFinal() ?? "—" : null,
      proximo: proximoItem ? { nome: proximoItem.nome, musica: $("#proximo-musica").textContent, cont: $("#proximo-contagem").textContent } : null,
      yt: ytAtual?.id, ytInicio: ytAtual?.inicio, ytTom, tela_cheia: !!document.fullscreenElement, ctrl, opcoes: estadoOpcoes(),
      somPreso: somPreso(), guia: { on: !!(doAdmin || status).voz_guia, vol: (doAdmin || status).volume_guia ?? 35 },
      tamanho_letra: (doAdmin || status).tamanho_letra || 100, atraso_som: status.atraso_som || 0 });
  }
  function estadoOpcoes() {
    if (!tocando) return null;
    const karaoke = tocando.instrumental && !tocando.instr_separado;
    const semMelodia = karaoke ? "Prepare a nota: o app busca a gravação original para tirar a melodia (alguns minutos)."
      : "Precisa preparar a nota desta música (alguns minutos).";
    const prep = !$("#btn-preparar-nota").classList.contains("escondido");
    return {
      voz: { on: versao === "original", ok: !!tocando.instr_separado,
        motivo: karaoke ? "Esta versão de karaokê já vem sem voz." : "A voz ainda não foi separada desta música." },
      letra: { on: letraNerdoke, ok: !!tocando.video && linhas.length > 0,
        motivo: tocando.video ? "Esta música não tem letra sincronizada." : "Sem vídeo: a letra do nerdookê já aparece." },
      nota: { on: notaLigada && notaPermitida(), ok: !!melodia && notaPermitida(),
        motivo: notaPermitida() ? semMelodia : "A nota está desligada na aba Palco.", preparar: prep && notaPermitida() },
      mic: { on: monitorLigado, ok: true },
      dueto: { on: duetoLigado, ok: linhas.length > 0, motivo: "Precisa da letra sincronizada." },
      gravar: { on: !!gravacao, ok: true },
    };
  }
  canal?.addEventListener("message", async ({ data: d }) => {
    if (d.tipo === "ping") return enviarEstado();
    if (d.tipo === "yt-som") { ytTom = d.tom; setTimeout(informarAgora, 50); return; }
    if (d.tipo === "abrir" || d.tipo === "youtube") vezUid = null; // começou no computador: não é a vez de nenhum celular
    if (d.tipo === "abrir") { if (tocando) fecharPalco(); return abrirPalco(d.id, d.opcoes || {}); }
    if (d.tipo === "youtube") { if (tocando) fecharPalco(); if (ytAtual) fecharYouTube(); return abrirYouTube(d.id, d.titulo, d.cantor); }
    if (d.tipo === "yt-nota") return mostrarNotaVideo(d);
    if (d.tipo === "som-fora") { if (!gravacao) fecharMic(); return; } // o som sai pela janela principal: a voz daqui voltaria no meio da música
    if (d.tipo === "item") return iniciarItem(d.it);
    if (d.tipo === "parar") { if (tocando) fecharPalco(); else if (ytAtual) fecharYouTube(); return; }
    if (d.tipo === "clicar") { const el = document.getElementById(d.id); if (el && !el.disabled) el.click(); return enviarEstado(); }
    if (d.tipo === "valor") {
      const el = document.getElementById(d.id);
      if (el) { el.value = d.v; el.dispatchEvent(new Event(d.evento || "input")); }
      return;
    }
    if (d.tipo === "tecla") { tratarTecla({ key: d.key, code: d.code, shiftKey: d.shift, target: document.body, preventDefault() {} }); return enviarEstado(); }
    if (d.tipo === "config") {
      carregarSugestoes(); // tag renomeada: o mascote segue com a roupa dela
      return carregarTudo().then(() => { // nota desligada nas configurações: o palco solta o microfone
        if (!notaPermitida() && mic && !monitorLigado && !gravacao) fecharMic();
      });
    }
    if (d.tipo === "tamanho-letra") { ajusteDoAdmin({ tamanho_letra: d.v }); return aplicarTamanhoLetra(d.v); }
    if (d.tipo === "atraso-som") { status.atraso_som = d.v; return; }
    if (d.tipo === "guia") return aplicarGuia(d.on, d.vol, false);
    if (d.tipo === "vigiar") { vigiarTarefas(); return; }
    if (d.tipo === "letra") { if (tocando && tocando.id === d.id) aplicarLetra(d.letra); return; }
    if (d.tipo === "tela-cheia") pedirTelaCheia();
  });
  window.addEventListener("message", (ev) => {
    if (ev.origin === location.origin && ev.data?.tipo === "tela-cheia") pedirTelaCheia();
  });
  function pedirTelaCheia() {
    if (document.fullscreenElement) return;
    document.documentElement.requestFullscreen().catch(() => $("#dica-tela-cheia").classList.remove("escondido"));
  }
  const dica = $("#dica-tela-cheia");
  const atualizarDica = () => dica.classList.toggle("escondido", !!document.fullscreenElement);
  document.addEventListener("fullscreenchange", () => { atualizarDica(); enviarEstado(); });
  document.addEventListener("click", () => { if (!document.fullscreenElement && !saiuDaTelaCheia) pedirTelaCheia(); });
  atualizarDica();
  // bloqueio de som do navegador: a janela do palco só toca depois de um clique (ou tecla) nela
  const liberarSom = () => { garantirAudio(); if (ctx.state !== "running") ctx.resume().catch(() => {}); };
  document.addEventListener("pointerdown", liberarSom, true);
  document.addEventListener("keydown", liberarSom, true);
  setInterval(() => {
    const preso = somPreso();
    $("#liberar-som").classList.toggle("escondido", !preso);
  }, 400);
  // cursor some quando o mouse para
  let cursorTimer;
  document.addEventListener("mousemove", () => {
    document.body.classList.remove("sem-cursor");
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => document.body.classList.add("sem-cursor"), 2000);
  });
  // lembra onde a janela estava (para abrir no mesmo monitor da próxima vez)
  const guardarPosicao = () => { if (!document.fullscreenElement)
    localStorage.setItem("palcoPos", JSON.stringify({ x: screenX, y: screenY, w: outerWidth, h: outerHeight })); };
  setInterval(guardarPosicao, 5000);
  window.addEventListener("beforeunload", guardarPosicao);
  setInterval(enviarEstado, 500);
  canal?.postMessage({ tipo: "pronto" });
  enviarEstado();
}

// ================================================================ importação das sugestões (Admin → Catálogo)
let impFeitas = null, impQtd = Number(localStorage.getItem("impQtd") || 10), impDados = null;
if (/^[01]$/.test(localStorage.getItem("impEstilos") || "")) localStorage.removeItem("impEstilos"); // antes guardava também se o painel estava aberto
const impMarcados = new Set([].concat(lerJSON("impEstilos", []) || []));
const MIN_POR_MUSICA = { baixar: 0.4, voz: 3, melodia: 0.2 }; // medido: ~25 s para baixar, ~3 min para tirar a voz, ~10 s só a melodia
function duracaoTexto(min) {
  if (min < 60) return `${Math.max(1, Math.round(min))} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${(min / 60 / 24).toFixed(1).replace(".", ",")} dias`;
}
function renderEstilosImport(d) {
  const caixa = $("#imp-estilos");
  if (!d?.estilos) return; // o painel ainda não carregou
  if (!impMarcados.size && !localStorage.getItem("impEstilos")) d.estilos.forEach((e) => impMarcados.add(e.nome));
  caixa.innerHTML = d.estilos.map((e) => `<label class="imp-estilo ${impMarcados.has(e.nome) ? "ativo" : ""}">
    <input type="checkbox" data-estilo="${esc(e.nome)}" ${impMarcados.has(e.nome) ? "checked" : ""}>
    ${esc(e.nome)} <small title="Já no catálogo por esta importação">${e.importadas}</small></label>`).join("");
  document.querySelectorAll("#imp-qtd button").forEach((b) => b.classList.toggle("ativo", Number(b.dataset.q) === impQtd));
  if (document.activeElement !== $("#imp-qtd-num")) $("#imp-qtd-num").value = impQtd;
  estimarImport();
}
// estimativa: a lista desce no ranking até ter N cantáveis por estilo; as do catálogo ficam marcadas como tal
function estimarImport() {
  if (!impDados) return;
  const n = impMarcados.size * impQtd;
  $("#imp-estimativa").innerHTML = !impMarcados.size ? "Marque pelo menos um estilo."
    : `Até <b>${n}</b> música(s) (${impQtd} de cada estilo marcado; ${$("#imp-ineditas").checked
      ? "só novas: a busca desce no ranking e, quando ele acaba, segue pelas mais tocadas dos artistas do estilo"
      : "as que já estão no catálogo contam e aparecem na lista, desmarcadas"}).
       Baixar: ≈ ${duracaoTexto(n * MIN_POR_MUSICA.baixar)} • tirar a voz: ≈ ${duracaoTexto(n * MIN_POR_MUSICA.voz)}
       (em segundo plano) • espaço: até ≈ ${(n * 15 / 1024).toFixed(1).replace(".", ",")} GB`;
  $("#imp-importar").disabled = !impMarcados.size;
}
$("#imp-estilos").addEventListener("change", (ev) => {
  const c = ev.target.closest("input[data-estilo]");
  if (!c) return;
  if (c.checked) impMarcados.add(c.dataset.estilo); else impMarcados.delete(c.dataset.estilo);
  c.closest("label").classList.toggle("ativo", c.checked);
  localStorage.setItem("impEstilos", JSON.stringify([...impMarcados]));
  estimarImport();
});
$("#imp-todos").addEventListener("click", () => { impDados?.estilos.forEach((e) => impMarcados.add(e.nome)); localStorage.setItem("impEstilos", JSON.stringify([...impMarcados])); renderEstilosImport(impDados); });
$("#imp-nenhum").addEventListener("click", () => { impMarcados.clear(); localStorage.setItem("impEstilos", "[]"); renderEstilosImport(impDados); });
$("#imp-qtd").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-q]");
  if (!b) return;
  impQtd = Number(b.dataset.q);
  localStorage.setItem("impQtd", impQtd);
  $("#imp-qtd-num").value = impQtd;
  renderEstilosImport(impDados);
});
// quantidade digitada (1 a 500); os botões continuam como atalho
$("#imp-qtd-num").addEventListener("input", (ev) => {
  const n = Math.round(Number(ev.target.value));
  if (!n || n < 1) return; // ainda digitando
  impQtd = Math.min(500, n);
  localStorage.setItem("impQtd", impQtd);
  renderEstilosImport(impDados);
});
$("#imp-qtd-num").addEventListener("change", (ev) => { ev.target.value = impQtd; });
$("#imp-qtd-num").addEventListener("keydown", (ev) => { if (ev.key === "Enter") $("#imp-importar").click(); });
async function acaoImport(corpo, msg) {
  try {
    const d = await api("/api/importar", { corpo });
    if (msg) toast(typeof msg === "function" ? msg(d) : msg, 3500);
  } catch (e) { toast(e.message); }
  vigiarImportacao();
}
// janela para escolher o que importar (por estilos ou por artista)
let dli = { itens: [], marcadas: new Set(), tags: {}, pedido: null, seq: 0, carregando: false };
const dliChave = (x) => `${norm(x.titulo)}|${norm(x.artista)}`;
const dliSemLetra = (x) => /sem letra$/.test(x.situacao); // nem simples: marcada, entra só o áudio
const dliPode = (x) => x.situacao === "nova" || dliSemLetra(x); // as outras não dá para marcar
const dliJaTem = (x) => x.situacao === "no catálogo" || x.situacao === "na lista";
const dliGrupo = (x) => (x.fora ? "⛔ Ficam de fora (sem letra nenhuma ou em outra língua)" : x.categoria);
function dliVisiveis() {
  const f = norm($("#dli-filtro").value || ""), ocultar = $("#dli-ocultar").checked;
  return dli.itens.filter((x) => (!f || norm(`${x.titulo} ${x.artista} ${x.categoria}`).includes(f)) && !(ocultar && dliJaTem(x)));
}
// estilos que podem ser escolhidos (sem as listas, como ⭐ Clássicos)
function dliTags(atual) {
  const t = new Set([...(sugestoes?.categorias || []).filter((c) => !c.todas && !c.historico).map((c) => c.nome), ...catalogo.flatMap((x) => x.tags)]);
  if (atual) t.add(atual);
  return [...t].filter((n) => !/^(🔎|🎤)/u.test(n)).sort((a, b) => a.replace(/^[^\p{L}]+/u, "").localeCompare(b.replace(/^[^\p{L}]+/u, ""), "pt-BR"));
}
function renderDli() {
  const visiveis = dliVisiveis();
  let grupo = null;
  $("#dli-lista").innerHTML = visiveis.map((x) => {
    const k = dliChave(x), nova = x.situacao === "nova", g = dliGrupo(x);
    let cab = "";
    if (g !== grupo && (x.fora || !dli.pedido?.artista)) {
      grupo = g;
      const doGrupo = visiveis.filter((y) => dliGrupo(y) === g && dliPode(y));
      cab = `<li class="dli-grupo${x.fora ? " dli-grupo-fora" : ""}">${doGrupo.length
        ? `<label><input type="checkbox" data-grupo="${esc(g)}" ${doGrupo.every((y) => dli.marcadas.has(dliChave(y))) ? "checked" : ""}> ${esc(g)}</label>`
        : esc(g)} <small>${doGrupo.length ? "marcar o grupo" : ""}</small></li>`;
    }
    const bloqueada = !dliPode(x);
    const ouvir = /^https:\/\/[a-z0-9-]+\.dzcdn\.net\//.test(x.previa || "")
      ? `<button type="button" class="dli-ouvir${dliTocando === x.previa ? " tocando" : ""}" data-previa="${esc(x.previa)}" title="Ouvir 30 segundos">${dliTocando === x.previa ? "⏸" : "▶"}</button>` : "";
    const tag = dli.tags[k] ?? x.tag, tags = x.tag === undefined || bloqueada ? "" : `<select class="dli-tag" data-tag-de="${esc(k)}" aria-label="Tag de ${esc(x.titulo)}" title="Estilo sugerido: pode trocar">
      <option value="">🏷 Escolher ao baixar</option>${dliTags(tag).map((t) => `<option ${t === tag ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
    return `${cab}<li class="${bloqueada ? "dli-bloq" : ""}">${ouvir}<label>
      <input type="checkbox" data-k="${esc(k)}" ${dli.marcadas.has(k) ? "checked" : ""} ${bloqueada ? "disabled" : ""}>
      <span class="dli-nome"><b>${esc(x.titulo)}</b> <small>${esc(x.artista)}</small></span>
      ${x.internacional ? `<span class="dli-sit dli-inter">🌎 internacional</span>` : ""}
      ${x.apagada ? `<span class="dli-sit">🗑 você tinha apagado</span>` : ""}
      ${x.letra_simples ? `<span class="dli-sit dli-semletra" title="Não há letra sincronizada pronta: depois de tirar a voz, o nerdookê sincroniza a letra ouvindo o cantor (uns 2 min a mais)">letra sincronizada pela voz</span>` : ""}
      ${dliSemLetra(x) ? `<span class="dli-sit dli-semletra" title="Não achei letra nenhuma. Marcada, entra só o áudio (dá para pôr a letra depois, no palco)">sem letra · dá para marcar (só o áudio)</span>`
        : nova ? "" : `<span class="dli-sit">${esc(x.situacao)}</span>`}</label>${tags}</li>`;
  }).join("") || `<li class="aviso-fino">${dli.carregando ? "Procurando…" : "Nada encontrado."}</li>`;
  contarDli();
}
function contarDli() {
  const novas = dli.itens.filter((x) => x.situacao === "nova").length, fora = dli.itens.filter((x) => x.fora).length;
  $("#dli-contagem").textContent = `${novas} nova(s) • ${dli.marcadas.size} marcada(s)` + (fora ? ` • ${fora} de fora` : "");
  $("#dli-ok").textContent = `▶ Importar ${dli.marcadas.size} música(s)`;
  $("#dli-ok").disabled = !dli.marcadas.size || dli.carregando;
  if (dli.carregando) $("#dli-ok").textContent = `Conferindo… (${dli.marcadas.size} marcada(s))`;
}
// a janela abre na hora e vai se enchendo: o servidor monta a lista em segundo plano e a janela pergunta o andamento
function ordenarDli(itens) {
  const ordem = new Map();
  itens.forEach((x) => { if (!ordem.has(x.categoria)) ordem.set(x.categoria, ordem.size); });
  return itens.map((x, i) => [x, i]).sort(([a, i], [b, j]) => (!!a.fora - !!b.fora) || (ordem.get(a.categoria) - ordem.get(b.categoria)) || (i - j))
    .map(([x]) => x);
}
function mostrarProgressoDli(d) {
  const p = d && d.alvo ? Math.min(100, Math.round((d.achadas / d.alvo) * 100)) : 0;
  $("#dli-progresso").classList.toggle("escondido", !dli.carregando);
  $("#dli-prog-barra").style.width = `${p}%`;
  $("#dli-prog-texto").textContent = !d ? "Começando…"
    : `Conferindo as letras${d.etapa ? ` de ${d.etapa}` : ""}… ${d.achadas} de ${d.alvo} (${p}%). Na 1ª vez pode levar alguns minutos; já dá para ir marcando.`;
}
function receberDli(d, final) {
  const antes = new Set(dli.itens.map(dliChave));
  dli.itens = ordenarDli(d.itens || []);
  // as novas que chegaram vêm marcadas (sem desfazer o que você já desmarcou)
  dli.itens.forEach((x) => { if (!antes.has(dliChave(x)) && x.situacao === "nova") dli.marcadas.add(dliChave(x)); });
  if (final) { // a conferência terminou: o que mudou de situação no fim deixa de valer
    const ok = new Set(dli.itens.filter(dliPode).map(dliChave));
    dli.marcadas.forEach((k) => { if (!ok.has(k)) dli.marcadas.delete(k); });
  }
  renderDli();
}
async function abrirDli(pedido) {
  pedido = { ...pedido, internacionais: $("#imp-inter").checked, ineditas: $("#imp-ineditas").checked };
  dli.pedido = pedido;
  const vez = ++dli.seq;
  dli.carregando = true; // enquanto confere, não deixa importar
  dli.itens = []; dli.marcadas = new Set(); dli.tags = {};
  $("#dli-titulo").textContent = pedido.artista ? `As mais tocadas de ${pedido.artista}` : "Escolha o que importar";
  if (!pedido.artista_id) $("#dli-artista").classList.add("escondido");
  $("#dli-filtro").value = "";
  $("#dli-lista").innerHTML = `<li class="aviso-fino">Procurando…</li>`;
  mostrarProgressoDli(null);
  contarDli();
  if (!$("#dlg-import").open) $("#dlg-import").showModal();
  let id;
  try { id = (await api("/api/importar", { corpo: { acao: "candidatas", ...pedido } })).montagem; }
  catch (e) { if (vez === dli.seq) { dli.carregando = false; mostrarProgressoDli(null); toast(e.message); } return; }
  for (;;) {
    await new Promise((r) => setTimeout(r, 700));
    if (vez !== dli.seq || !$("#dlg-import").open) return; // fechou a janela ou pediu outra lista
    let d;
    try { d = await api("/api/importar", { corpo: { acao: "candidatas-estado", montagem: id } }); }
    catch (e) { dli.carregando = false; mostrarProgressoDli(null); contarDli(); toast(e.message); return; }
    if (vez !== dli.seq) return;
    if (d.erro) { dli.carregando = false; mostrarProgressoDli(d); contarDli(); toast(d.erro, 6000); return; }
    if (!d.pronto) { mostrarProgressoDli(d); receberDli(d, false); continue; }
    dli.carregando = false;
    mostrarProgressoDli(d);
    if (pedido.artista && !d.artista && !d.musica) { $("#dli-lista").innerHTML = `<li class="aviso-fino">Não achei esse artista nem essa música.</li>`; contarDli(); return; }
    if (d.artista) $("#dli-titulo").textContent = `As mais tocadas de ${d.artista}`;
    else if (d.musica) $("#dli-titulo").textContent = `Gravações de “${d.musica}”`;
    const sel = $("#dli-artista-sel");
    $("#dli-artista").classList.toggle("escondido", !(d.artistas && d.artistas.length > (d.musica ? 0 : 1)));
    sel.innerHTML = (d.musica ? `<option value="" selected>Músicas com esse nome (ou escolha um artista)</option>` : "") + (d.artistas || []).map((a) => `<option value="${esc(String(a.id))}" ${a.nome === d.artista ? "selected" : ""}>${esc(a.nome)} (${a.fas.toLocaleString("pt-BR")} fãs)</option>`).join("");
    receberDli(d, true);
    return;
  }
}
$("#dli-artista-sel").addEventListener("change", (ev) => {
  if (ev.target.value) abrirDli({ ...dli.pedido, artista_id: Number(ev.target.value) });
});
$("#dli-filtro").addEventListener("input", renderDli);
// ouvir antes de importar: os 30 segundos de prévia do Deezer
let dliTocando = null;
const dliAudio = new Audio();
dliAudio.crossOrigin = "anonymous"; // o Deezer permite: dá para nivelar o volume no navegador
// volume parecido entre as prévias: mede o som e ajusta o ganho aos poucos (com limitador para não distorcer)
let dliNivel = null;
function nivelarDli() {
  if (dliNivel) { dliNivel.ctx.resume(); return; }
  try {
    const ctx = new AudioContext();
    const fonte = ctx.createMediaElementSource(dliAudio);
    const medidor = ctx.createAnalyser(); medidor.fftSize = 2048;
    const ganho = ctx.createGain();
    const teto = ctx.createDynamicsCompressor();
    teto.threshold.value = -3; teto.knee.value = 0; teto.ratio.value = 20; teto.attack.value = 0.003; teto.release.value = 0.15;
    fonte.connect(medidor); fonte.connect(ganho); ganho.connect(teto); teto.connect(ctx.destination);
    const buf = new Float32Array(medidor.fftSize);
    let media = 0;
    setInterval(() => {
      if (dliAudio.paused) { media = 0; return; }
      medidor.getFloatTimeDomainData(buf);
      let soma = 0; for (const v of buf) soma += v * v;
      const rms = Math.sqrt(soma / buf.length);
      if (rms < 0.003) return; // silêncio: não sobe o ganho
      media = media ? media * 0.85 + rms * 0.15 : rms;
      const alvo = Math.min(6, Math.max(0.3, 0.16 / media)); // ~ -16 dBFS de média
      ganho.gain.setTargetAtTime(alvo, ctx.currentTime, 0.3);
    }, 100);
    dliNivel = { ctx };
  } catch { /* sem Web Audio: toca no volume original */ }
}
dliAudio.addEventListener("ended", () => { dliTocando = null; renderDli(); });
function pararDliAudio() { dliAudio.pause(); if (dliTocando) { dliTocando = null; renderDli(); } }
$("#dli-lista").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-previa]");
  if (!b) return;
  ev.preventDefault();
  if (dliTocando === b.dataset.previa) return pararDliAudio();
  dliTocando = b.dataset.previa;
  nivelarDli();
  dliAudio.src = dliTocando;
  dliAudio.play().catch(() => { dliTocando = null; toast("Não deu para tocar a prévia desta música"); renderDli(); });
  renderDli();
});
$("#dlg-import").addEventListener("close", pararDliAudio);
$("#dli-lista").addEventListener("change", (ev) => {
  const gr = ev.target.closest("input[data-grupo]");
  if (gr) { // marca / desmarca o grupo inteiro (só o que está à vista e dá para marcar)
    dliVisiveis().filter((y) => dliGrupo(y) === gr.dataset.grupo && dliPode(y))
      .forEach((y) => (gr.checked ? dli.marcadas.add(dliChave(y)) : dli.marcadas.delete(dliChave(y))));
    return renderDli();
  }
  const tg = ev.target.closest("select[data-tag-de]");
  if (tg) { dli.tags[tg.dataset.tagDe] = tg.value; return; }
  const c = ev.target.closest("input[data-k]");
  if (!c) return;
  if (c.checked) dli.marcadas.add(c.dataset.k); else dli.marcadas.delete(c.dataset.k);
  contarDli(); // não redesenha a lista: o foco fica no item
});
$("#dli-ocultar").checked = localStorage.getItem("dliOcultar") === "1";
$("#dli-ocultar").addEventListener("change", (ev) => { localStorage.setItem("dliOcultar", ev.target.checked ? "1" : "0"); renderDli(); });
$("#dli-todas").addEventListener("click", () => { dli.itens.filter((x) => x.situacao === "nova").forEach((x) => dli.marcadas.add(dliChave(x))); renderDli(); });
$("#dli-nenhuma").addEventListener("click", () => { dli.marcadas.clear(); renderDli(); });
$("#dli-ok").addEventListener("click", async () => {
  const itens = dli.itens.filter((x) => dli.marcadas.has(dliChave(x)))
    .map((x) => ({ categoria: x.tag === undefined ? x.categoria : dli.tags[dliChave(x)] ?? x.tag, titulo: x.titulo, artista: x.artista, internacional: !!x.internacional,
      sem_sincronia: dliSemLetra(x) }));
  $("#dlg-import").close();
  await acaoImport({ acao: "importar", itens }, (d) => d.novas ? `${d.novas} música(s) entraram na lista de importação` : "Essas já estavam na lista");
});
$("#imp-importar").addEventListener("click", () => abrirDli({ estilos: [...impMarcados], quantidade: impQtd }));
$("#imp-inter").checked = localStorage.getItem("impInter") === "1";
$("#imp-inter").addEventListener("change", (ev) => localStorage.setItem("impInter", ev.target.checked ? "1" : "0"));
$("#imp-ineditas").checked = localStorage.getItem("impIneditas") !== "0"; // ligada, a não ser que você desligue
$("#imp-ineditas").addEventListener("change", (ev) => { localStorage.setItem("impIneditas", ev.target.checked ? "1" : "0"); estimarImport(); });
$("#imp-banda-ver").addEventListener("click", () => {
  const nome = $("#imp-banda-nome").value.trim();
  if (!nome) { $("#imp-banda-nome").focus(); return; }
  if (/youtu\.?be|^https?:/i.test(nome)) {
    const id = idDoYouTube(nome);
    return id ? baixarLinkYouTube(id) : toast("Não reconheci esse link do YouTube");
  }
  abrirDli({ artista: nome, quantidade: Number($("#imp-banda-qtd").value) });
});
$("#imp-banda-nome").addEventListener("keydown", (ev) => { if (ev.key === "Enter") $("#imp-banda-ver").click(); });
// estilos (tags) das sugestões: escondidos ou à mostra (fica salvo)
function mostrarEstilosImport(sim) {
  $("#imp-escolha").classList.toggle("escondido", !sim);
  $("#imp-estilos-alternar").setAttribute("aria-expanded", String(sim));
  $("#imp-estilos-alternar .imp-seta").textContent = sim ? "▾" : "▸";
  localStorage.setItem("impEstilosAberto", sim ? "1" : "0");
}
mostrarEstilosImport(localStorage.getItem("impEstilosAberto") === "1");
$("#imp-estilos-alternar").addEventListener("click", () => mostrarEstilosImport($("#imp-escolha").classList.contains("escondido")));
$("#imp-pausar").addEventListener("click", () => acaoImport({ acao: "pausar" }, "A importação pausa depois da música atual"));
$("#imp-continuar").addEventListener("click", () => acaoImport({ acao: "continuar" }, "Importação retomada"));
$("#imp-refazer").addEventListener("click", () => acaoImport({ acao: "refazer" }, "Tentando de novo as que falharam"));
$("#imp-cancelar").addEventListener("click", () => {
  if (confirm("Cancelar o que ainda não foi baixado? As músicas que já entraram ficam no catálogo.")) acaoImport({ acao: "cancelar" }, "Importação cancelada");
});
$("#imp-limpar-falhas").addEventListener("click", () => {
  if (confirm("Esquecer as músicas que não entraram? Elas saem desta lista e podem ser tentadas de novo numa próxima importação. As apagadas por você continuam fora.")) acaoImport({ acao: "limpar-falhas" }, "Lista das que não entraram limpa");
});
$("#imp-limpar").addEventListener("click", () => {
  if (confirm("Limpar a lista da importação e as que não entraram? As músicas do catálogo ficam, com o estilo de cada uma, e as apagadas por você continuam fora.")) acaoImport({ acao: "limpar" }, "Histórico limpo");
});
// painéis recolhíveis: o título abre e fecha; recolhido, mostra só o andamento resumido (fica salvo)
function recolhivel(painel, botao, chave) {
  const aplicar = (sim) => {
    $(painel).classList.toggle("recolhido", sim);
    $(botao).setAttribute("aria-expanded", String(!sim));
    localStorage.setItem(chave, sim ? "1" : "0");
  };
  $(botao).addEventListener("click", () => aplicar(!$(painel).classList.contains("recolhido")));
  aplicar(localStorage.getItem(chave) === "1");
}
recolhivel("#painel-import", "#imp-alternar", "impRecolhido");
recolhivel("#cfg-fila-nota", "#fila-alternar", "filaRecolhida");
recolhivel("#painel-nota", "#nota-alternar", "notaRecolhida");
// ⬇ o que está baixando agora (importação, links do YouTube, troca das ao vivo) e as próximas da fila
function renderBaixando(d, vivo, yt) {
  const linhas = [];
  yt.forEach((t) => linhas.push(`<li><span class="imp-b-ico">⬇</span><b>${esc(t.titulo || "Vídeo do YouTube")}</b>
    <span class="imp-b-pc">${Math.round(t.progresso || 0)}%</span></li>`));
  if (vivo?.rodando) linhas.push(`<li><span class="imp-b-ico">🔄</span><span><b>Trocando as ao vivo pelo karaokê:</b>
    ${esc(vivo.atual || "")} <small>(${esc(vivo.etapa || "")}; faltam ${vivo.faltam})</small></span>
    <button class="btn btn-pequeno" id="imp-vivo-parar" ${vivo.parar ? "disabled" : ""}>${vivo.parar ? "parando…" : "⏸ Pausar troca"}</button></li>`);
  const prox = d.proximas || [];
  const html = (linhas.length ? `<ul class="imp-b-lista">${linhas.join("")}</ul>` : "")
    + (prox.length ? `<details class="imp-b-prox" ${$("#imp-baixando .imp-b-prox")?.open ? "open" : ""}>
      <summary>Próximas na fila para baixar (${d.pendentes})</summary><ul>${prox.map((x) =>
        `<li>${esc(x.titulo)} — <small>${esc(x.artista)}</small><button class="imp-b-tirar" data-chave="${esc(x.chave)}" title="Tirar da fila">✕</button></li>`).join("")}
      ${d.pendentes > prox.length ? `<li class="aviso-fino">… e mais ${d.pendentes - prox.length}</li>` : ""}</ul></details>` : "");
  if ($("#imp-baixando").dataset.html !== html) { $("#imp-baixando").dataset.html = html; $("#imp-baixando").innerHTML = html; }
}
$("#imp-baixando").addEventListener("click", async (ev) => {
  const t = ev.target.closest(".imp-b-tirar");
  if (t) { await acaoImport({ acao: "tirar", chave: t.dataset.chave }, "Tirada da fila"); return; }
  if (ev.target.closest("#imp-vivo-parar")) {
    await api("/api/ao-vivo", { corpo: { acao: "parar" } }).catch((e) => toast(e.message));
    toast("A troca pausa depois da música atual");
    vigiarImportacao();
  }
});
async function vigiarImportacao() {
  if (MODO_PALCO) return;
  let d;
  try { d = await api("/api/importar"); } catch { return; }
  const primeira = !impDados;
  d.parando = d.parando && d.rodando; // depois de parar, "parando" não vale mais
  impDados = d;
  if (primeira || !$("#imp-estilos").children.length) renderEstilosImport(d);
  const c = d.contagem || {};
  const ok = Object.entries(c).reduce((n, [k, v]) => n + (/^ok\b|^já estava$/.test(k) ? v : 0), 0), falhas = d.feitas - ok;
  const vivo = await api("/api/ao-vivo").catch(() => null);
  const baixandoYT = Object.values(tarefas).filter((t) => t.tipo === "download" && t.estado === "rodando");
  $("#imp-andamento").classList.toggle("escondido", !d.total && !vivo?.rodando && !baixandoYT.length);
  renderBaixando(d, vivo, baixandoYT);
  const restoImp = (d.pendentes || 0) * MIN_POR_MUSICA.baixar;
  contador($("#imp-cont"), d.feitas, d.total, restoImp);
  contador($("#imp-cont-topo"), d.feitas, d.total, restoImp);
  barras("#imp-progresso", "#imp-mini", d.total ? (d.feitas / d.total) * 100 : 0, !d.total);
  $("#imp-atual").innerHTML = d.rodando && d.atual
    ? `▶ ${esc(d.atual)}<small>${esc(d.etapa || "…")}</small>`
    : d.parando ? "Pausando depois desta música…"
    : !d.pendentes ? "✅ Importação terminada." : `⏸ Pausada (faltam ${d.pendentes}, ≈ ${duracaoTexto(restoImp)} quando continuar).`;
  const partes = [`${ok} no catálogo`, `${falhas} não entraram`];
  if (d.pendentes) partes.push(`faltam ${d.pendentes} (≈ ${duracaoTexto(restoImp)})`);
  if (d.tirando_voz) partes.push(`depois vem preparar (passo 2): ${d.tirando_voz} na fila (≈ ${duracaoTexto(d.tirando_voz * minVoz())})`);
  if (d.opus?.rodando) partes.push(`convertendo para Opus: faltam ${d.opus.faltam} (${(d.opus.economia / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GB economizados desde que o servidor ligou)`);
  $("#imp-resumo").textContent = partes.join(" • ");
  if (!d.total) situacao($("#imp-resumo-curto"), "");
  else if (d.parando) situacao($("#imp-resumo-curto"), "⏸ pausando depois desta", "pausada");
  else if (d.rodando) situacao($("#imp-resumo-curto"), `▶ ${d.atual || "importando"}`, "rodando");
  else situacao($("#imp-resumo-curto"), d.pendentes ? `⏸ pausada (faltam ${d.pendentes})` : "✅ terminada", d.pendentes ? "pausada" : "");
  $("#imp-recentes").innerHTML = (d.recentes || []).map((x) => {
    const bom = /^ok\b/.test(x.estado) || x.estado === "já estava";
    const txt = { ok: "entrou no catálogo", "ok (outra fonte)": "entrou, letra de outra fonte",
      "ok (letra pela voz)": "entrou; a letra será sincronizada pela voz", "ok (letra simples)": "entrou, com a letra simples",
      "ok (sem letra)": "entrou, só o áudio",
      "já estava": "já estava no catálogo" }[x.estado] || x.estado;
    return `<li><span class="${bom ? "ok" : "falha"}">${bom ? "✓" : "✕"}</span><b>${esc(x.titulo)}</b> — ${esc(x.artista)}
      <span>${esc(txt)}</span></li>`;
  }).join("");
  const nao = d.nao_entraram || [];
  $("#imp-n-problemas").textContent = nao.length;
  $("#imp-problemas-caixa").classList.toggle("escondido", !nao.length);
  $("#imp-limpar-falhas").classList.toggle("escondido", !nao.some((x) => x.motivo !== "apagada por você"));
  const grupos = {};
  nao.forEach((x) => (grupos[x.motivo] ||= []).push(x));
  const assinatura = JSON.stringify(nao.map((x) => x.titulo + x.motivo));
  if ($("#imp-problemas").dataset.ass !== assinatura) { // não redesenha (e não fecha os grupos) a cada 5 s
    $("#imp-problemas").dataset.ass = assinatura;
    $("#imp-problemas").innerHTML = Object.entries(grupos).map(([motivo, xs]) =>
      `<details class="imp-grupo"><summary><b>${esc(motivo)}</b> (${xs.length})</summary><ul>${xs.map((x) =>
        `<li>${esc(x.titulo)} — ${esc(x.artista)}${x.categoria ? ` <small>${esc(x.categoria)}</small>` : ""}</li>`).join("")}</ul></details>`).join("");
  }
  $("#imp-pausar").classList.toggle("escondido", !d.rodando || d.parando);
  $("#imp-continuar").classList.toggle("escondido", d.rodando || !d.pendentes);
  $("#imp-refazer").classList.toggle("escondido", d.rodando || !(c.erro > 0));
  $("#imp-cancelar").classList.toggle("escondido", !d.pendentes);
  $("#imp-limpar").classList.toggle("escondido", d.rodando || !d.total);
  if (impFeitas !== null && d.feitas !== impFeitas) carregarTudo().then(() => impDados && renderEstilosImport(impDados)).catch(() => {});
  impFeitas = d.feitas;
}
if (!MODO_PALCO && !WEB) { vigiarImportacao(); repetir(vigiarImportacao, 5000); }

// ================================================================ enviar ao site (Admin → Catálogo): o drive.py faz o trabalho
let sitePedido = 0;
async function verEnvio() {
  if (!acesso.admin || abaAtual !== "tela-admin" || document.hidden) return;
  const d = await api("/api/site");
  const indo = d.estado === "rodando" || Date.now() - sitePedido < 2000, dia = (s) => new Date(s * 1000).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  $("#site-barra").classList.toggle("escondido", !indo);
  $("#site-progresso").style.width = d.total ? `${(d.feitas / d.total) * 100}%` : "0";
  $("#site-enviar").disabled = indo;
  $("#site-enviar").textContent = indo ? "Enviando…" : "☁ Enviar ao site";
  $("#site-cancelar").classList.toggle("escondido", d.estado !== "rodando" || !d.pid || !!d.final);
  const muitas = /--forcar/.test(d.erro || "");
  $("#site-forcar").classList.toggle("escondido", indo || d.estado !== "erro" || !muitas);
  const mb = (d.bytes / 1e6).toFixed(d.bytes < 1e7 ? 1 : 0).replace(".", ",");
  $("#site-texto").textContent = indo ? (d.final ? "Terminando: atualizando a lista do site…" : d.total ? `Conferindo ${d.feitas} de ${d.total} músicas · ${mb} MB enviados${d.inicio ? `, desde ${new Date(d.inicio * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : ""}. Pode continuar usando o nerdookê; o que você mudar agora vai no próximo envio.` : "Começando…")
    : d.estado === "erro" ? "⚠ " + (muitas ? d.erro.split("Se elas foram")[0] + "Se você apagou mesmo, confirme no botão abaixo." : d.erro)
    : d.estado === "cancelado" ? `✕ Envio cancelado em ${dia(d.fim)}. O que já subiu fica guardado e o próximo envio continua dali.`
    : d.estado === "pronta" ? `✓ Enviado em ${dia(d.fim)}: ${d.enviados} arquivo(s) novo(s) ou mudado(s), ${d.apagados} para a lixeira do Drive.` : "";
  const vence = d.vence ?? (d.autorizado_em ? d.autorizado_em + 7 * 86400 : null);
  const resta = vence ? Math.ceil((vence - Date.now() / 1000) / 86400) : vence === 0 ? 99 : null;
  $("#site-aviso").classList.toggle("escondido", !(resta === null || resta <= 2));
  $("#site-aviso").textContent = resta === null ? "O Google Drive ainda não foi autorizado neste computador (veja o LEIAME)."
    : `A autorização do Google vale 7 dias enquanto o app está em teste e ${resta > 0 ? `vence em ${resta} dia(s)` : "pode ter vencido"}. O LEIAME mostra como renovar.`;
}
// o que mudou aqui e ainda não foi para o Drive: a lista fica na caixa "Enviar ao site" e o número, na aba Admin
async function verPendentes() {
  if (!acesso.admin || document.hidden) return;
  const d = await api("/api/site/pendentes"), n = d.musicas.length + d.geral.length, bolha = $("#aba-site-cont");
  bolha.classList.toggle("escondido", !n);
  bolha.textContent = n > 99 ? "99+" : n;
  bolha.title = `☁ ${n} ${n === 1 ? "item ainda não enviado" : "itens ainda não enviados"} ao site`;
  $("#site-pendentes").classList.toggle("escondido", !n);
  const conta = (t) => d.musicas.filter((m) => m.tipo === t).length, s = (k, um, mais) => (k ? [`${k} ${k === 1 ? um : mais}`] : []);
  $("#site-pend-titulo").textContent = "⏳ Falta enviar: " + [...s(conta("nova"), "música nova", "músicas novas"), ...s(conta("mudou"), "música mudada", "músicas mudadas"),
    ...s(conta("apagada"), "música apagada", "músicas apagadas"), ...d.geral.map((g) => g.toLowerCase())].join(", ");
  const LIMITE = 300, html = d.geral.map((g) => `<li>${esc(g)}</li>`).join("") + d.musicas.slice(0, LIMITE).map((m) =>
    `<li>${esc(m.titulo)} — ${esc(m.artista)} <small>${m.tipo === "nova" ? "nova" : m.tipo === "apagada" ? "apagada: sai do site" : "mudou: " + esc(m.mudou.join(", "))}</small></li>`).join("")
    + (d.musicas.length > LIMITE ? `<li>e mais ${d.musicas.length - LIMITE}</li>` : "");
  if ($("#site-pend-lista").dataset.ass !== html) { $("#site-pend-lista").dataset.ass = html; $("#site-pend-lista").innerHTML = html; }
}
const pedirEnvio = async (forcar) => {
  try { sitePedido = Date.now(); await api("/api/site/enviar", { corpo: { forcar } }); await verEnvio(); } catch (e) { sitePedido = 0; toast(e.message, 8000); verEnvio().catch(() => {}); }
};
$("#site-enviar").addEventListener("click", () => pedirEnvio(false));
$("#site-cancelar").addEventListener("click", async (ev) => {
  const b = ev.currentTarget;
  b.disabled = true;
  b.textContent = "Cancelando…";
  try { await api("/api/site/cancelar", { corpo: {} }); sitePedido = 0; toast("Envio cancelado"); } catch (e) { toast(e.message, 5000); }
  await verEnvio().catch(() => {});
  b.disabled = false;
  b.textContent = "✕ Cancelar envio";
});
$("#site-forcar").addEventListener("click", () => confirm("Tirar do site todas as músicas apagadas aqui? Elas ficam 30 dias na lixeira do Drive.") && pedirEnvio(true));
if (!MODO_PALCO && !WEB) { repetir(verEnvio, 2000); verPendentes().catch(() => {}); repetir(verPendentes, 20000); }

// ================================================================ início
if (WEB && !MODO_PALCO && location.hash !== "#admin") mostrarTela("tela-palco"); // no site, entra direto no controle do palco
verAcesso().then(() => { if (!MODO_PALCO && location.hash === "#admin") mostrarTela("tela-admin"); });
carregarSugestoes();
carregarTudo().catch((e) => toast("Servidor fora do ar? " + e.message, 8000));
api("/api/tarefas").then((t) => { tarefas = t; if (Object.keys(t).length) vigiarTarefas(); }).catch(() => {});
// letras chegam em segundo plano no primeiro uso
setTimeout(() => { if (!tocando) carregarTudo().catch(() => {}); }, 8000);

// acesso para testes automáticos (não muda nada no uso normal)
window.__videoke = { audio: () => ctx, saida: () => ganho, tempo: () => tempoAtual(), linhas: () => linhas, sinc: () => sinc, vozDaLinha, gravando: () => !!gravacao, melodia: () => melodia, rastro: () => rastro.slice(), placar: () => ({ ...placar, nota: notaFinal() }) };


// ---------------------------------------------------------------- tema de cores
const TEMAS = ["noite", "tropical", "ambar"];
function aplicarTema(tema, suave = false) {
  tema = TEMAS.includes(tema) ? tema : "noite";
  const raiz = document.documentElement;
  if (raiz.dataset.tema === tema) return marcarTema(tema);
  if (suave) { raiz.classList.add("trocando-tema"); setTimeout(() => raiz.classList.remove("trocando-tema"), 900); }
  raiz.dataset.tema = tema;
  try { localStorage.setItem("tema", tema); } catch { /* sem localStorage */ }
  marcarTema(tema);
}
function marcarTema(tema) {
  document.querySelectorAll("#cfg-temas button").forEach((b) => {
    const ativo = b.dataset.tema === tema;
    b.classList.toggle("ativo", ativo); b.setAttribute("aria-checked", ativo);
  });
}
document.querySelectorAll("#cfg-temas button").forEach((b) => b.addEventListener("click", () => {
  status.tema = b.dataset.tema;
  aplicarTema(b.dataset.tema, true);
  api("/api/config", { corpo: { tema: b.dataset.tema } }).catch(() => {});
}));
// a janela do palco (e outras abas) troca junto, sem recarregar
addEventListener("storage", (e) => { if (e.key === "tema" && e.newValue) aplicarTema(e.newValue, true); });

// ---------------------------------------------------------------- logo na cor do tema, com olhos vivos
async function logoVivo() {
  let txt;
  try { txt = await (await fetch("/static/marca/logo-sem-fundo.svg")).text(); } catch { return; }
  const doc = new DOMParser().parseFromString(txt, "image/svg+xml");
  const svg = doc.documentElement;
  if (svg.nodeName !== "svg") return;
  svg.querySelectorAll('[fill="#ffcf3f"]').forEach((e) => { e.removeAttribute("fill"); e.style.fill = "var(--destaque)"; });
  svg.querySelectorAll('[stroke="#ffcf3f"]').forEach((e) => { e.removeAttribute("stroke"); e.style.stroke = "var(--destaque)"; });
  const c = [...svg.querySelectorAll("circle")]; // por olho: branco, pupila, brilho, aro
  for (let i = 0; i + 3 < c.length; i += 4) {
    const NS = "http://www.w3.org/2000/svg";
    const olho = doc.createElementNS(NS, "g"); olho.setAttribute("class", "olho");
    const pupila = doc.createElementNS(NS, "g"); pupila.setAttribute("class", "pupila");
    c[i].before(olho);
    olho.append(c[i], pupila);
    pupila.append(c[i + 1], c[i + 2]);
  }
  svg.removeAttribute("width"); svg.removeAttribute("height");
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "nerdookê");
  document.querySelectorAll(".marca img[src$='logo-sem-fundo.svg']").forEach((img) => {
    const novo = document.importNode(svg, true);
    novo.classList.add("logo-svg");
    img.replaceWith(novo);
  });
}
logoVivo();


// ---------------------------------------------------------------- pulso de luz quando o refrão começa
let refraoPiscou = false;
let chavesRefrao = new Set(); // começo de cada refrão da música
const chaveLinha = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
function pulsoRefrao() {
  const p = $("#pulso-refrao");
  if (!p) return;
  p.classList.remove("ativo"); void p.offsetWidth; p.classList.add("ativo");
}


// ---------------------------------------------------------------- letra rolando com zoom
// a linha cantada sobe para o lugar da anterior (diminuindo) e a próxima sobe e cresce até virar a atual
function rolarLetra() {
  const caixa = $("#letra"), ant = $("#l-anterior"), at = $("#l-atual"), prox = $("#l-proxima");
  const centro = (el) => el.offsetTop + el.offsetHeight / 2;
  caixa.style.setProperty("--de-atual", `${centro(at) - centro(ant)}px`);
  caixa.style.setProperty("--de-prox", `${centro(prox) - centro(at)}px`);
  const escAnt = (at.offsetHeight || 1) / (ant.offsetHeight || at.offsetHeight || 1);
  caixa.style.setProperty("--esc-ant", Math.min(2.4, Math.max(1, escAnt)).toFixed(2));
  caixa.classList.remove("rolou"); void caixa.offsetWidth; caixa.classList.add("rolou");
}
