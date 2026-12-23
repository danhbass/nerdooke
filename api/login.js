// POST /api/login {email, senha} → cookie de sessão. Só o email do admin entra.
import { EMAIL_ADMIN, Erro, corpo, cookieSessao, criarSessao, json, postSeguro, rota, senhaConfere } from "./_comum.js";

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

export default rota(async (req, res) => {
  postSeguro(req);
  const { email, senha } = await corpo(req);
  if (typeof email !== "string" || typeof senha !== "string" || senha.length > 200) throw new Erro(400, "preencha email e senha");
  const emailOk = email.trim().toLowerCase() === EMAIL_ADMIN;
  const senhaOk = senhaConfere(senha); // roda sempre, com ou sem o email certo
  if (!emailOk || !senhaOk) {
    await espera(800 + Math.random() * 400); // tentativas em série ficam lentas
    throw new Erro(401, "Email ou senha incorretos.");
  }
  json(res, 200, { ok: true }, { "Set-Cookie": cookieSessao(req, criarSessao(EMAIL_ADMIN)) });
});
