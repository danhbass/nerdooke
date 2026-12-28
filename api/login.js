// POST /api/login {email, senha} → cookie de sessão. Só o email do admin entra.
import crypto from "node:crypto";
import { Erro, corpo, cookieSessao, criarSessao, emailDoAdmin, json, postSeguro, rota, senhaConfere } from "./_comum.js";
import { redis, semFalhar } from "./_registro.js";

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_ERROS = 8, JANELA = "900"; // por endereço de internet: 8 tentativas a cada 15 minutos

export default rota(async (req, res) => {
  postSeguro(req);
  const { email, senha } = await corpo(req);
  if (typeof email !== "string" || typeof senha !== "string" || senha.length > 200) throw new Erro(400, "preencha email e senha");
  // conta antes de conferir a senha, para que tentativas ao mesmo tempo também contem. Do endereço, só um resumo é guardado
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "local").split(",")[0].trim();
  const rede = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip; // no IPv6, a casa inteira
  const chave = "nd:login:" + crypto.createHmac("sha256", process.env.SEGREDO || "").update(rede).digest("base64url").slice(0, 22);
  const [n] = (await semFalhar(redis([["INCR", chave], ["EXPIRE", chave, JANELA, "NX"]]))) || [];
  if (n > MAX_ERROS) throw new Erro(429, "Muitas tentativas. Espere 15 minutos e tente de novo.");
  const emailOk = emailDoAdmin(email);
  const senhaOk = senhaConfere(senha); // roda sempre, com ou sem o email certo
  if (!emailOk || !senhaOk) {
    await espera(800 + Math.random() * 400); // tentativas em série ficam lentas
    throw new Erro(401, "Email ou senha incorretos.");
  }
  await semFalhar(redis([["DEL", chave]]));
  json(res, 200, { ok: true }, { "Set-Cookie": cookieSessao(req, criarSessao()) });
});
