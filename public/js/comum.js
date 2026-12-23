// Partes usadas pelo palco e pelo celular.
import qrcode from "/vendor/qrcode.mjs";

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const mmss = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
export const aleatorio = (n = 16) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => "abcdefghijkmnpqrstuvwxyz23456789"[x % 32]).join(""); };

export function lerJSON(chave, padrao) {
  try { const v = JSON.parse(localStorage.getItem(chave)); return v ?? padrao; } catch { return padrao; }
}
export const gravarJSON = (chave, v) => localStorage.setItem(chave, JSON.stringify(v));

let toastTimer;
export function toast(msg, ms = 3500) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.textContent = msg;
  t.classList.add("visivel");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("visivel"), ms);
}

export async function api(url, { corpo, convite, palco, ms = 15000 } = {}) {
  const op = { headers: {}, signal: AbortSignal.timeout(ms) };
  if (corpo !== undefined) { op.method = "POST"; op.headers["Content-Type"] = "application/json"; op.body = JSON.stringify(corpo); }
  if (convite) op.headers["X-Convite"] = convite;
  if (palco) op.headers["X-Palco"] = palco; // palco emprestado: o link que o admin criou
  const r = await fetch(url, op);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.erro || `erro ${r.status}`), { status: r.status });
  return d;
}

export function desenharQR(alvo, url) {
  const q = qrcode(0, "M");
  q.addData(url);
  q.make();
  alvo.innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
}

// ---------------------------------------------------------------- mensagens da sala (ntfy.sh)
// Sem banco de dados: o celular publica os pedidos num tópico do ntfy e a TV (que guarda a fila) publica o
// estado em outro. O nome dos tópicos vem do código da sala, que é longo e aleatório (só quem leu o QR sabe).
// Limite do ntfy.sh grátis: mensagens de até 4 KB, guardadas por 12 h; rajadas de 60 por endereço de internet.
export const NTFY = "https://ntfy.sh";
export const topicoPedidos = (sala) => `nerdooke_${sala}_p`;
export const topicoEstado = (sala) => `nerdooke_${sala}_e`;

// O ntfy.sh não aceita envios direto do navegador: eles passam pela função /api/publicar, que assina cada um.
// canal "p" = pedidos para a TV (convite da sala); canal "e" = estado da sala (só a TV, com a sessão do admin).
export async function publicar(canal, msg, { sala, convite, palco } = {}) {
  if (JSON.stringify(msg).length > 3500) throw new Error("mensagem grande demais");
  for (let tentativa = 0; ; tentativa++) {
    try {
      return (await api("/api/publicar", { corpo: { canal, sala, msg }, convite, palco })).id;
    } catch (e) {
      if (e.status !== 429 || tentativa >= 3) throw e;
      await new Promise((ok) => setTimeout(ok, 4000 * (tentativa + 1)));
    }
  }
}

// Confere a assinatura que /api/publicar pôs. Mensagem mandada direto ao ntfy (sem assinatura certa) → null.
let chaveP = null;
const chave = () => (chaveP ??= api("/api/chave")
  .then((jwk) => crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]))
  .catch((e) => { chaveP = null; throw e; }));
const deB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export async function abrir(texto, topico) {
  try {
    const e = JSON.parse(texto);
    if (`nerdooke_${e.s}_${e.c}` !== topico || typeof e.m !== "string" || typeof e.a !== "string" || !Number.isFinite(e.t)) return null;
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, await chave(), deB64(e.a),
      new TextEncoder().encode(`nerdooke|${e.s}|${e.c}|${e.t}|${e.m}`));
    return ok ? { dados: JSON.parse(e.m), t: e.t, a: e.a } : null;
  } catch { return null; }
}

// a última mensagem assinada do tópico que passa no filtro (ou null)
export async function ultima(topico, desde = "12h", aceitar = () => true) {
  const r = await fetch(`${NTFY}/${topico}/json?poll=1&since=${encodeURIComponent(desde)}`, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`ntfy ${r.status}`);
  const linhas = (await r.text()).trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } })
    .filter((m) => m.event === "message");
  for (const m of linhas.reverse()) {
    const v = await abrir(m.message, topico);
    if (v && aceitar(v.dados)) return { id: m.id, ...v };
  }
  return null;
}

// ouve um tópico; chama fn(dados, id, {t, a}) a cada mensagem assinada, na ordem em que chegaram.
// Reconecta sozinho. Devolve uma função para parar.
export function ouvir(topico, fn, { desde, aoMudarConexao } = {}) {
  let es, parado = false, ultimoId = desde, espera = 1000, ordem = Promise.resolve();
  const conectar = () => {
    if (parado) return;
    es = new EventSource(`${NTFY}/${topico}/sse${ultimoId ? `?since=${encodeURIComponent(ultimoId)}` : ""}`);
    es.onopen = () => { espera = 1000; aoMudarConexao?.(true); };
    es.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.event !== "message") return;
      ultimoId = m.id;
      ordem = ordem.then(async () => {
        const v = await abrir(m.message, topico);
        if (v && !parado) fn(v.dados, m.id, v);
      }).catch((e) => console.error(e));
    };
    es.onerror = () => {
      es.close();
      aoMudarConexao?.(false);
      if (!parado) setTimeout(conectar, espera);
      espera = Math.min(espera * 2, 30000);
    };
  };
  conectar();
  return () => { parado = true; es?.close(); };
}
