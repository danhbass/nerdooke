// GET /api/estatisticas (só admin) → {ativo, palcos}. Os detalhes de um palco vêm de /api/palcos/detalhes (desktop.js)
import { Erro, ehAdmin, json, rota } from "./_comum.js";
import { resumo, temRegistro } from "./_registro.js";

export default rota(async (req, res) => {
  if (req.method !== "GET") throw new Erro(405, "use GET");
  if (!ehAdmin(req)) throw new Erro(401, "entre como admin");
  if (!temRegistro()) return json(res, 200, { ativo: false });
  json(res, 200, { ativo: true, ...(await resumo()) });
});
