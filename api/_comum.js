// Partes comuns das funções (arquivos com "_" na frente não viram rota na Vercel).
// A sessão do admin e o convite da sala são assinados com SEGREDO (HMAC).
import crypto from "node:crypto";

// o email do admin não aparece aqui (este código é público): sem ADMIN_EMAIL na Vercel, vale o que tem este resumo SHA-256
const resumo = (t) => crypto.createHash("sha256").update(t).digest("hex");
const RESUMO_ADMIN = process.env.ADMIN_EMAIL ? resumo(process.env.ADMIN_EMAIL.trim().toLowerCase())
  : "3ea0232d5c24b1781fa92527219f514bd3f20d8ca4e8515a218ad81de2cea934";
export const emailDoAdmin = (email) => iguais(resumo(String(email).trim().toLowerCase()), RESUMO_ADMIN);
const DIAS_SESSAO = 1; // o celular esquecido com o login aberto perde o acesso no dia seguinte
const MAX_SESSAO = 2 * 864e5; // renovado pelo palco ou não, depois de 2 dias entra com a senha de novo

function segredo() {
  const s = process.env.SEGREDO || "";
  if (s.length < 32) throw new Erro(500, "Falta configurar SEGREDO (32 caracteres ou mais) na Vercel.");
  return s;
}

export class Erro extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

const b64 = (buf) => Buffer.from(buf).toString("base64url");
const assinar = (texto) => b64(crypto.createHmac("sha256", segredo()).update(texto).digest());

function iguais(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------------------------------------------------------------- senha (scrypt)
// formato: scrypt:N:r:p:sal:hash  (gerado por ferramentas/gerar-hash.mjs)
export function senhaConfere(senha) {
  const guardado = process.env.ADMIN_SENHA_HASH || "";
  const p = guardado.split(":");
  const falso = p.length !== 6 || p[0] !== "scrypt";
  const [N, r, pp] = falso ? [16384, 8, 1] : p.slice(1, 4).map(Number);
  const sal = falso ? Buffer.alloc(16) : Buffer.from(p[4], "base64url");
  const alvo = falso ? Buffer.alloc(32) : Buffer.from(p[5], "base64url");
  // calcula sempre (mesmo sem hash configurado), para o tempo da resposta não entregar nada
  const h = crypto.scryptSync(String(senha), sal, alvo.length, { N, r, p: pp, maxmem: 256 * N * r });
  return !falso && crypto.timingSafeEqual(h, alvo);
}

// ---------------------------------------------------------------- sessão do admin (cookie)
// A assinatura leva junto o hash da senha: trocar a senha derruba todos os logins abertos.
const assinarSessao = (dados) => assinar(`sessao|${process.env.ADMIN_SENHA_HASH || ""}|${dados}`);
export function criarSessao(inicio = Date.now()) {
  const dados = b64(JSON.stringify({ i: inicio, x: Math.min(Date.now() + DIAS_SESSAO * 864e5, inicio + MAX_SESSAO) }));
  return `${dados}.${assinarSessao(dados)}`;
}

export function lerCookie(req, nome) {
  for (const parte of String(req.headers.cookie || "").split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nome) return decodeURIComponent(v.join("="));
  }
  return "";
}

// a sessão de quem pede: { i: quando entrou com a senha, x: até quando vale }, ou null
export function sessao(req) {
  try {
    const [dados, sig] = lerCookie(req, "sessao").split(".");
    if (!dados || !sig || !iguais(sig, assinarSessao(dados))) return null;
    const s = JSON.parse(Buffer.from(dados, "base64url").toString());
    return Date.now() < Math.min(s.x, s.i + MAX_SESSAO) ? s : null;
  } catch { return null; }
}
export const ehAdmin = (req) => Boolean(sessao(req));

export function cookieSessao(req, valor, dias = DIAS_SESSAO) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  return [`sessao=${encodeURIComponent(valor)}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${Math.round(dias * 86400)}`,
    ...(local ? [] : ["Secure"])].join("; ");
}

// ---------------------------------------------------------------- convite da sala (vai no QR code)
// sala = código aleatório; o convite prova que foi o admin que criou.
export function novaSala() {
  return b64(crypto.randomBytes(15)); // 20 caracteres
}

export const convite = (sala, exp) => `${sala}.${exp}.${assinar(`sala|${sala}|${exp}`)}`;

export function conviteValido(texto) {
  try {
    const [sala, exp, sig] = String(texto || "").split(".");
    if (!/^[A-Za-z0-9_-]{20}$/.test(sala) || !/^\d+$/.test(exp) || !sig) return null;
    if (!iguais(sig, assinar(`sala|${sala}|${exp}`)) || Number(exp) < Date.now()) return null;
    return sala;
  } catch { return null; }
}

// ---------------------------------------------------------------- palco para outra pessoa (link assinado)
// O admin cria; quem recebe abre o palco sem login. O link só vale para aquela sala. Quem diz até quando é
// o banco (acharSala, no desktop.js), não a data escrita no link: assim o prazo pode ser estendido sem trocar o link. Ele vence sozinho
// (ou antes, se for finalizado em Admin → Palcos).
export const DIAS_PALCO = [0.25, 1, 3, 7]; // 0,25 = 6 horas
export function tokenPalco(sala, exp, nome) {
  const n = b64(nome);
  return `${sala}.${exp}.${n}.${assinar(`palco|${sala}|${exp}|${n}`)}`;
}
export function linkPalco(nome, dias) {
  const sala = novaSala(), exp = Date.now() + dias * 864e5;
  return { sala, exp, nome, token: tokenPalco(sala, exp, nome) };
}
export function palcoValido(texto) {
  try {
    const [sala, exp, n, sig] = String(texto || "").split(".");
    if (!/^[A-Za-z0-9_-]{20}$/.test(sala) || !/^\d+$/.test(exp) || !/^[A-Za-z0-9_-]{0,400}$/.test(n) || !sig) return null;
    if (!iguais(sig, assinar(`palco|${sala}|${exp}|${n}`))) return null;
    return { sala, exp: Number(exp), nome: Buffer.from(n, "base64url").toString() };
  } catch { return null; }
}

// ---------------------------------------------------------------- HTTP
export function json(res, status, obj, extra = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (!extra["Cache-Control"]) res.setHeader("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

// POST só com JSON e da mesma origem (nenhum outro site consegue mandar comandos com a sessão do admin)
export function postSeguro(req) {
  if (req.method !== "POST") throw new Erro(405, "use POST");
  if (!String(req.headers["content-type"] || "").startsWith("application/json")) throw new Erro(415, "envie JSON");
  const origem = req.headers.origin;
  let host = null;
  try { host = origem ? new URL(origem).host : req.headers.host; } catch { /* "null" ou lixo */ }
  if (host !== req.headers.host) throw new Erro(403, "origem não permitida");
  if (req.headers["sec-fetch-site"] === "cross-site") throw new Erro(403, "origem não permitida");
}

export async function corpo(req) {
  const MAX = 16 * 1024, grande = () => new Erro(413, "pedido grande demais");
  if (Number(req.headers["content-length"]) > MAX) throw grande();
  let d = req.body; // a Vercel já leu
  if (d && typeof d === "object") { if (JSON.stringify(d).length > MAX) throw grande(); } else {
    let txt = "";
    for await (const parte of req) {
      txt += parte;
      if (txt.length > MAX) throw grande();
    }
    try { d = JSON.parse(txt || "{}"); } catch { throw new Erro(400, "JSON inválido"); }
  }
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new Erro(400, "JSON inválido");
  return d;
}

export function rota(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      json(res, e.status || 500, { erro: e.status ? e.message : "erro interno" });
      if (!e.status) console.error(e);
    }
  };
}
