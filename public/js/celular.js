// Celular: entra na sala pelo convite do QR code, procura no YouTube, põe na fila e vira controle na sua vez.
import { $, $$, aleatorio, api, esc, gravarJSON, lerJSON, mmss, ouvir, publicar, toast, topicoEstado, ultima } from "/js/comum.js";

// ---------------------------------------------------------------- convite (vem no QR code, depois do #)
let doLink = "";
try { doLink = decodeURIComponent(location.hash.slice(1)); } catch { /* link estragado: vale o convite guardado */ }
if (/^[A-Za-z0-9_-]{20}\.\d+\.[A-Za-z0-9_-]+$/.test(doLink)) {
  localStorage.setItem("convite", doLink);
  history.replaceState(null, "", location.pathname); // o convite não fica à mostra na barra de endereço
}
const convite = localStorage.getItem("convite") || "";
const [sala, exp] = convite.split(".");
let recusado = false; // o servidor disse que o convite não vale mais (venceu ou a TV criou uma sala nova)
const valido = () => Boolean(sala) && Number(exp) > Date.now() && !recusado;
let dono = localStorage.getItem("dono");
if (!/^[a-z0-9]{16,40}$/.test(dono || "")) { dono = aleatorio(24); localStorage.setItem("dono", dono); }
const chaveMeus = `meus_${sala}`;
let meus = lerJSON(chaveMeus, []);
const guardarMeus = () => gravarJSON(chaveMeus, meus.slice(-30));
function conviteRecusado(e) {
  if (e?.status !== 401) return;
  recusado = true;
  desenhar();
}
const enviar = (msg) => publicar("p", msg, { convite }).catch((e) => { conviteRecusado(e); throw e; }); // pedido para a TV

let estado = null, aba = "escolher", karaoke = localStorage.getItem("karaoke") !== "0";
const aguardando = new Map(); // uid → timer (pedido enviado, esperando a TV confirmar)
let avisadoVez = null, avisadoProximo = null;

// ---------------------------------------------------------------- estado da sala (publicado pela TV)
function receberEstado(e) {
  if (!e || e.v !== 1 || typeof e.ts !== "number" || e.ts > Date.now() + 120000) return; // relógio do futuro: descarta
  if (estado && e.ts < estado.ts) return;
  estado = e;
  const naFila = new Set([...(e.fila || []).map((x) => x.u), e.agora?.u]);
  for (const [u, t] of aguardando) {
    const recusa = (e.recusados || []).find((r) => r.u === u);
    if (naFila.has(u)) { clearTimeout(t); aguardando.delete(u); }
    else if (recusa) { clearTimeout(t); aguardando.delete(u); meus = meus.filter((x) => x !== u); guardarMeus(); toast(recusa.motivo, 6000); }
  }
  // tira da lista "minhas" o que já saiu da fila (e não está esperando confirmação)
  const total = e.total ?? (e.fila || []).length;
  if ((e.fila || []).length === total) { meus = meus.filter((u) => naFila.has(u) || aguardando.has(u)); guardarMeus(); }
  desenhar();
}

async function atualizar(pedirSeVazio = false) { // busca o último estado publicado pela TV
  try {
    const u = await ultima(topicoEstado(sala), "12h", (d) => d?.v === 1 && Number.isFinite(d.ts)); // pula os avisos de "palco aberto aqui"
    if (u) receberEstado(u.dados);
    else if (pedirSeVazio) enviar({ tipo: "oi" }).catch(() => {});
  } catch { /* o ouvinte tenta de novo */ }
}

let pararDeOuvir = null;
function escutar() {
  pararDeOuvir?.();
  pararDeOuvir = ouvir(topicoEstado(sala), receberEstado, {
    desde: "1m",
    aoMudarConexao: (ok) => { $("#conexao").textContent = ok ? "● conectado" : "○ reconectando…"; },
  });
}

async function conectar() {
  await atualizar(true);
  escutar();
  // Com a tela apagada, o celular corta a conexão sem avisar: ao voltar, pega o estado de novo e reabre a escuta.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { atualizar(); escutar(); }
  });
  setInterval(() => { if (document.visibilityState === "visible") atualizar(); }, 20000); // rede de segurança
}

// ---------------------------------------------------------------- desenho
function restante() { // quanto falta da música atual (s)
  const a = estado?.agora;
  return a ? Math.max(0, (a.d || 240) - (Date.now() - a.i) / 1000) : 0;
}

function desenhar() {
  const ok = valido();
  $("#sem-sala").classList.toggle("escondido", ok);
  if (!ok && convite) $("#sem-sala p").textContent = "Este convite venceu. Leia o QR code da TV de novo.";
  $("#abas").classList.toggle("escondido", !ok);
  $("#aba-escolher").classList.toggle("escondido", !ok || aba !== "escolher");
  $("#aba-fila").classList.toggle("escondido", !ok || aba !== "fila");
  for (const id of ["#vez", "#proximo", "#agora"]) if (!ok) $(id).classList.add("escondido");
  $("#dica").classList.toggle("escondido", !ok || localStorage.getItem("dicaVista") === "1");
  if (!ok) return;
  $$("#abas [data-aba]").forEach((b) => b.classList.toggle("ativo", b.dataset.aba === aba));
  const e = estado, fila = e?.fila || [];
  $("#n-fila").textContent = e?.total ? `(${e.total})` : "";
  // tocando agora / minha vez
  const a = e?.agora, minha = a && meus.includes(a.u);
  $("#agora").classList.toggle("escondido", !a || minha);
  if (a) { $("#agora-titulo").textContent = a.t; $("#agora-sub").textContent = `🎤 ${a.n}`; }
  $("#vez").classList.toggle("escondido", !minha);
  if (minha) {
    $("#vez-musica").textContent = a.t;
    $("#vez-tom").textContent = a.tom > 0 ? `+${a.tom}` : a.tom < 0 ? String(a.tom) : "original";
    if (avisadoVez !== a.u) { avisadoVez = a.u; navigator.vibrate?.([200, 100, 200]); }
  }
  // próximo
  const prox = e?.prox || fila[0]?.u;
  const souProximo = !minha && prox && meus.includes(prox);
  $("#proximo").classList.toggle("escondido", !souProximo);
  if (souProximo) {
    $("#proximo-musica").textContent = fila.find((x) => x.u === prox)?.t || "";
    if (avisadoProximo !== prox) { avisadoProximo = prox; navigator.vibrate?.(150); }
  }
  // fila com a espera de cada um
  let t = restante();
  $("#fila").innerHTML = fila.map((x, i) => {
    const eta = t; t += (x.d || 240) + 20;
    const meu = meus.includes(x.u);
    return `<li data-u="${esc(x.u)}"><span class="pos">${i + 1}</span><div class="info"><b>${esc(x.n)}${meu ? " (você)" : ""}</b>
      <small>${esc(x.t)} · ${i === 0 && !a ? "agora" : `em ~${Math.max(1, Math.round(eta / 60))} min`}</small></div>
      ${meu ? `<button class="mini" data-remover title="Tirar da fila">✕</button>` : ""}</li>`;
  }).join("") + (e && e.total > fila.length ? `<li class="apagado">… e mais ${e.total - fila.length}</li>` : "");
  $("#fila-vazia").classList.toggle("escondido", fila.length > 0);
}

// ---------------------------------------------------------------- busca
let seqBusca = 0; // uma busca que volta depois de a tela ser limpa não aparece mais
async function buscar(q) {
  q = q.trim();
  if (q.length < 2) return;
  const minha = ++seqBusca;
  $("#sugestoes").classList.add("escondido");
  $("#resultados").innerHTML = `<p class="apagado">Procurando no YouTube…</p>`;
  try {
    const d = await api(`/api/busca?q=${encodeURIComponent(q)}&k=${karaoke ? 1 : 0}`, { convite });
    if (minha !== seqBusca) return;
    resultados = d.itens;
    $("#resultados").innerHTML = resultados.map((v, i) => `<button class="resultado" data-i="${i}">
      <img src="https://i.ytimg.com/vi/${esc(v.id)}/mqdefault.jpg" alt="" loading="lazy">
      <span class="info"><b>${esc(v.titulo)}</b><small>${esc(v.canal)}${v.dur ? ` · ${mmss(v.dur)}` : ""}</small></span></button>`).join("")
      || `<p class="apagado">Nada encontrado. Tente outro nome${karaoke ? " ou desligue \"Só karaokê\"" : ""}.</p>`;
  } catch (e) {
    conviteRecusado(e);
    if (minha === seqBusca) $("#resultados").innerHTML = `<p class="erro">${esc(e.message)}</p>`;
  }
}
let resultados = [];
// Busca limpa: ao voltar para "Escolher", depois de pedir a música e ao tocar numa tag de sugestões
function limparBusca() {
  ++seqBusca;
  $("#busca").value = "";
  resultados = [];
  $("#resultados").innerHTML = "";
  $("#sugestoes").classList.remove("escondido");
}
$("#form-busca").addEventListener("submit", (ev) => { ev.preventDefault(); $("#busca").blur(); buscar($("#busca").value); });
$("#busca").addEventListener("input", () => {
  if (!$("#busca").value.trim()) { $("#resultados").innerHTML = ""; $("#sugestoes").classList.remove("escondido"); }
});
$("#b-karaoke").addEventListener("click", () => {
  karaoke = !karaoke;
  localStorage.setItem("karaoke", karaoke ? "1" : "0");
  $("#b-karaoke").classList.toggle("ativo", karaoke);
  $("#b-karaoke").setAttribute("aria-pressed", String(karaoke));
  if ($("#busca").value.trim()) buscar($("#busca").value);
});
$("#resultados").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-i]");
  if (b) abrirPrevia(resultados[Number(b.dataset.i)]);
});

// sugestões (só títulos: tocar numa faz a busca, que fica guardada para todos)
let categorias = [], cat = 0;
fetch("/sugestoes.json").then((r) => r.json()).then((d) => { categorias = d.categorias || []; desenharSugestoes(); }).catch(() => {});
function desenharSugestoes() {
  $("#sug-chips").innerHTML = categorias.map((c, i) => `<button class="btn btn-pequeno ${i === cat ? "ativo" : ""}" data-c="${i}">${esc(c.nome)}</button>`).join("");
  $("#sug-lista").innerHTML = (categorias[cat]?.musicas || []).map((m, i) => `<li data-s="${i}" style="cursor:pointer">
    <div class="info"><b>${esc(m.titulo)}</b><small>${esc(m.artista)}</small></div><span class="apagado">🔎</span></li>`).join("");
}
$("#sug-chips").addEventListener("click", (ev) => { const b = ev.target.closest("[data-c]"); if (b) { cat = Number(b.dataset.c); limparBusca(); desenharSugestoes(); } });
$("#sug-lista").addEventListener("click", (ev) => {
  const li = ev.target.closest("[data-s]");
  if (!li) return;
  const m = categorias[cat].musicas[Number(li.dataset.s)];
  $("#busca").value = `${m.titulo} ${m.artista}`;
  buscar($("#busca").value);
  scrollTo({ top: 0, behavior: "smooth" });
});

// ---------------------------------------------------------------- prévia e pedido
let pv = null;
function abrirPrevia(v) {
  pv = { v, tom: 0 };
  $("#pv-titulo").textContent = v.titulo;
  $("#pv-sub").textContent = `${v.canal}${v.dur ? ` · ${mmss(v.dur)}` : ""}`;
  $("#pv-video").src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?playsinline=1&rel=0`;
  $("#pv-nome").value = localStorage.getItem("nome") || "";
  desenharTomPrevia();
  $("#previa").showModal();
}
function fecharPrevia() { $("#pv-video").src = "about:blank"; $("#previa").close(); }
function desenharTomPrevia() { $("#pv-tom").textContent = pv.tom > 0 ? `+${pv.tom}` : pv.tom < 0 ? String(pv.tom) : "original"; }
$("#pv-voltar").addEventListener("click", fecharPrevia);
$("#previa").addEventListener("close", () => { $("#pv-video").src = "about:blank"; });
$("#pv-tom-menos").addEventListener("click", () => { pv.tom = Math.max(-12, pv.tom - 1); desenharTomPrevia(); });
$("#pv-tom-mais").addEventListener("click", () => { pv.tom = Math.min(12, pv.tom + 1); desenharTomPrevia(); });
$("#pv-fila").addEventListener("click", async () => {
  const nome = $("#pv-nome").value.trim();
  if (!nome) { $("#pv-nome").focus(); toast("Escreva o seu nome"); return; }
  localStorage.setItem("nome", nome);
  const u = aleatorio(12), v = pv.v;
  $("#pv-fila").disabled = true;
  try {
    await enviar({ tipo: "pedir", u, dono, n: nome,
      v: { id: v.id, t: v.titulo.slice(0, 150), c: v.canal.slice(0, 80), d: v.dur || 0 }, tom: pv.tom });
    meus.push(u);
    guardarMeus();
    aguardando.set(u, setTimeout(() => {
      aguardando.delete(u);
      toast("A TV não confirmou o pedido. O palco está aberto? Veja a fila.", 6000);
      desenhar();
    }, 15000));
    fecharPrevia();
    limparBusca();
    toast(`"${v.titulo}" foi para a fila`);
    aba = "fila";
    desenhar();
  } catch (e) {
    toast("Não deu para pedir: " + e.message, 5000);
  } finally {
    $("#pv-fila").disabled = false;
  }
});

// ---------------------------------------------------------------- minha vez e fila
let ultimoCtl = 0;
async function controlar(a, v) {
  if (Date.now() - ultimoCtl < 400) return; // toque duplo
  ultimoCtl = Date.now();
  if (a === "tom" && estado?.agora) { estado.agora.tom = Math.max(-12, Math.min(12, (estado.agora.tom || 0) + v)); desenhar(); }
  try { await enviar({ tipo: "ctl", dono, a, v }); }
  catch (e) { toast(e.message); }
}
$("#vez-tom-menos").addEventListener("click", () => controlar("tom", -1));
$("#vez-tom-mais").addEventListener("click", () => controlar("tom", 1));
$("#vez-fim").addEventListener("click", () => { if (confirm("Terminar a sua vez e chamar o próximo?")) controlar("fim"); });
$("#fila").addEventListener("click", async (ev) => {
  const li = ev.target.closest("[data-u]");
  if (!li || !ev.target.closest("[data-remover]")) return;
  if (!confirm("Tirar esta música da fila?")) return;
  try { await enviar({ tipo: "remover", u: li.dataset.u, dono }); toast("Pedido enviado"); }
  catch (e) { toast(e.message); }
});
$("#dica-ok").addEventListener("click", () => { localStorage.setItem("dicaVista", "1"); desenhar(); });
$("#abas").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-aba]");
  if (!b) return;
  if (b.dataset.aba === "escolher") limparBusca(); // tocar em "Escolher" de novo começa do zero
  aba = b.dataset.aba;
  desenhar();
});

$("#b-karaoke").classList.toggle("ativo", karaoke);
$("#b-karaoke").setAttribute("aria-pressed", String(karaoke));
desenhar();
if (valido()) { conectar(); setInterval(desenhar, 30000); } // o "em ~N min" anda sozinho (e o convite vencido aparece)
