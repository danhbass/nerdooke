// Partes comuns das funções (arquivos com "_" na frente não viram rota na Vercel).
// Não há banco de dados: a sessão do admin e o convite da sala são assinados com SEGREDO (HMAC).
import crypto from "node:crypto";

export const EMAIL_ADMIN = (process.env.ADMIN_EMAIL || "danielrenato@outlook.com").trim().toLowerCase();
const DIAS_SESSAO = 1; // o celular esquecido com o login aberto perde o acesso no dia seguinte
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

export function fimSessao(req) {
  try {
    const [dados, sig] = lerCookie(req, "sessao").split(".");
    if (!dados || !sig || !iguais(sig, assinar("sessao|" + dados))) return false;
    const s = JSON.parse(Buffer.from(dados, "base64url").toString());
    // o segundo limite derruba também os logins antigos, feitos quando a validade era de 30 dias
    return s.e === EMAIL_ADMIN && s.x > Date.now() && s.x <= Date.now() + DIAS_SESSAO * 864e5 + 6e4 && s.x;
  } catch { return false; }
}
export const ehAdmin = (req) => Boolean(fimSessao(req)); // fimSessao: até quando o login vale (ou false)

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

export function convite(sala, ate = Infinity) {
  const exp = Math.min(Date.now() + DIAS_SALA * 864e5, ate); // o convite de um palco emprestado vence junto com ele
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

// ---------------------------------------------------------------- palco para outra pessoa (link assinado)
// O admin cria; quem recebe abre o palco sem login. O link só vale para aquela sala e vence sozinho
// (sem banco de dados não dá para cancelar antes: por isso a validade é curta).
export const DIAS_PALCO = [1, 3, 7];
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
    if (!iguais(sig, assinar(`palco|${sala}|${exp}|${n}`)) || Number(exp) < Date.now()) return null;
    return { sala, exp: Number(exp), nome: Buffer.from(n, "base64url").toString() };
  } catch { return null; }
}

// ---------------------------------------------------------------- mensagens da sala (ntfy.sh)
// Qualquer um que saiba o nome do tópico consegue mandar mensagens direto ao ntfy. Por isso toda mensagem que
// passa por /api/publicar sai assinada (ECDSA P-256), e o palco e os celulares ignoram o que não tem assinatura.
// A chave é derivada do SEGREDO: não há nada a mais para configurar. A pública sai em /api/chave.
let chaves = null;
function chavesSala() {
  if (chaves) return chaves;
  const d = crypto.createHmac("sha256", segredo()).update("nerdooke|chave-das-mensagens").digest();
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey(); // 04 | x (32) | y (32)
  const publica = { kty: "EC", crv: "P-256", x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) };
  chaves = { publica, privada: crypto.createPrivateKey({ key: { ...publica, d: b64(d) }, format: "jwk" }) };
  return chaves;
}
export const chavePublica = () => chavesSala().publica;

// envelope que vai para o ntfy: {c: canal, s: sala, t: quando, m: mensagem (texto JSON), a: assinatura}
export function envelope(sala, canal, texto) {
  const t = Date.now();
  const a = crypto.sign("sha256", Buffer.from(`nerdooke|${sala}|${canal}|${t}|${texto}`),
    { key: chavesSala().privada, dsaEncoding: "ieee-p1363" });
  return JSON.stringify({ c: canal, s: sala, t, m: texto, a: b64(a) });
}

// O celular guarda um "dono" secreto; no ntfy só aparece esta versão embaralhada, que não dá para usar no lugar dele.
export const idDono = (sala, dono) => assinar(`dono|${sala}|${dono}`).slice(0, 22);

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
