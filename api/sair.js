// POST /api/sair → apaga o cookie de sessão
import { cookieSessao, json, postSeguro, rota } from "./_comum.js";

export default rota(async (req, res) => {
  postSeguro(req);
  json(res, 200, { ok: true }, { "Set-Cookie": cookieSessao(req, "", 0) });
});
