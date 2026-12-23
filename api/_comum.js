// Partes comuns das funções (arquivos com "_" na frente não viram rota na Vercel).
// Não há banco de dados: a sessão do admin e o convite da sala são assinados com SEGREDO (HMAC).
import crypto from "node:crypto";

export const EMAIL_ADMIN = (process.env.ADMIN_EMAIL || "danielrenato@outlook.com").trim().toLowerCase();
const DIAS_SESSAO = 30;
export const DIAS_SALA = 7;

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
export function criarSessao(email) {
  const dados = b64(JSON.stringify({ e: email, x: Date.now() + DIAS_SESSAO * 864e5 }));
  return `${dados}.${assinar("sessao|" + dados)}`;
}

export function lerCookie(req, nome) {
  for (const parte of String(req.headers.cookie || "").split(";")) {
    const [k, ...v] = parte.trim().split("=");
    if (k === nome) return decodeURIComponent(v.join("="));
  }
  return "";
}

export function ehAdmin(req) {
  try {
    const [dados, sig] = lerCookie(req, "sessao").split(".");
    if (!dados || !sig || !iguais(sig, assinar("sessao|" + dados))) return false;
    const s = JSON.parse(Buffer.from(dados, "base64url").toString());
    return s.e === EMAIL_ADMIN && s.x > Date.now();
  } catch { return false; }
}

export function cookieSessao(req, valor, dias = DIAS_SESSAO) {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
  return [`sessao=${encodeURIComponent(valor)}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${Math.round(dias * 86400)}`,
    ...(local ? [] : ["Secure"])].join("; ");
}

// ---------------------------------------------------------------- convite da sala (vai no QR code)
// sala = código aleatório (também é o nome dos tópicos no ntfy); o convite prova que foi o admin que criou.
export function novaSala() {
  return b64(crypto.randomBytes(15)); // 20 caracteres
}

export function convite(sala) {
  const exp = Date.now() + DIAS_SALA * 864e5;
  return { sala, exp, convite: `${sala}.${exp}.${assinar(`sala|${sala}|${exp}`)}` };
}

export function conviteValido(texto) {
  try {
    const [sala, exp, sig] = String(texto || "").split(".");
    if (!/^[A-Za-z0-9_-]{20}$/.test(sala) || !/^\d+$/.test(exp) || !sig) return null;
    if (!iguais(sig, assinar(`sala|${sala}|${exp}`)) || Number(exp) < Date.now()) return null;
    return sala;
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
  if (origem && new URL(origem).host !== req.headers.host) throw new Erro(403, "origem não permitida");
  if (req.headers["sec-fetch-site"] === "cross-site") throw new Erro(403, "origem não permitida");
}

export async function corpo(req) {
  if (req.body && typeof req.body === "object") return req.body; // a Vercel já leu
  let txt = "";
  for await (const parte of req) {
    txt += parte;
    if (txt.length > 16 * 1024) throw new Erro(413, "pedido grande demais");
  }
  try { return JSON.parse(txt || "{}"); } catch { throw new Erro(400, "JSON inválido"); }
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
