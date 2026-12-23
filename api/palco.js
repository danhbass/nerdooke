// POST /api/palco {nome, dias} (só admin) → link de um palco para outra pessoa: {token, sala, exp, nome}
import { DIAS_PALCO, Erro, corpo, ehAdmin, json, linkPalco, postSeguro, rota } from "./_comum.js";

export default rota(async (req, res) => {
  postSeguro(req);
  if (!ehAdmin(req)) throw new Erro(401, "entre como admin");
  const { nome, dias } = await corpo(req);
  const n = typeof nome === "string" ? nome.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  if (!n) throw new Erro(400, "dê um nome ao palco (ex.: Aniversário da Ana)");
  if (!DIAS_PALCO.includes(dias)) throw new Erro(400, "validade inválida");
  json(res, 200, linkPalco(n, dias));
});
