// POST /api/sala {sala?} (só admin) → {sala, convite, exp}
// Sem "sala": cria uma nova. Com "sala": renova o convite da mesma sala (o QR code muda, a fila continua).
import { Erro, convite, corpo, ehAdmin, json, novaSala, postSeguro, rota } from "./_comum.js";

export default rota(async (req, res) => {
  postSeguro(req);
  if (!ehAdmin(req)) throw new Erro(401, "entre como admin");
  const { sala } = await corpo(req);
  if (sala !== undefined && !/^[A-Za-z0-9_-]{20}$/.test(String(sala))) throw new Erro(400, "sala inválida");
  json(res, 200, convite(sala || novaSala()));
});
