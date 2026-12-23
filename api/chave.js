// GET /api/chave → a chave pública que confere as mensagens da sala (veja envelope() em _comum.js)
import { chavePublica, json, rota } from "./_comum.js";

export default rota(async (req, res) => {
  json(res, 200, chavePublica(), { "Cache-Control": "public, max-age=3600" });
});
