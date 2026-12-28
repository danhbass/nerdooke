// POST /api/sala {sala?} → {sala, convite, exp}
//  - admin: sem "sala" cria uma nova; com "sala" renova o convite da mesma sala (o QR muda, a fila continua).
//  - palco emprestado (cabeçalho X-Palco): renova o convite da sala dele, que vence junto com o palco.
import { Erro, convite, corpo, ehAdmin, json, novaSala, palcoValido, postSeguro, rota } from "./_comum.js";
import { finalizada } from "./_registro.js";

export default rota(async (req, res) => {
  postSeguro(req);
  const p = palcoValido(req.headers["x-palco"]);
  if (p && await finalizada(p.sala)) throw new Erro(401, "Este palco foi finalizado. Peça um link novo a quem criou.");
  if (p) return json(res, 200, convite(p.sala, p.exp));
  if (req.headers["x-palco"]) throw new Erro(401, "Este palco venceu. Peça um link novo a quem criou.");
  if (!ehAdmin(req)) throw new Erro(401, "entre como admin");
  const { sala } = await corpo(req);
  if (sala !== undefined && !/^[A-Za-z0-9_-]{20}$/.test(String(sala))) throw new Erro(400, "sala inválida");
  json(res, 200, convite(sala && !(await finalizada(sala)) ? sala : novaSala()));
});
