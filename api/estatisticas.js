// GET /api/estatisticas (só admin) → {ativo, palcos, top, diferentes}; com ?sala=... → {tocadas: [...]} daquele palco
import { Erro, ehAdmin, json, rota } from "./_comum.js";
import { resumo, tocadas, temRegistro } from "./_registro.js";

export default rota(async (req, res) => {
  if (req.method !== "GET") throw new Erro(405, "use GET");
  if (!ehAdmin(req)) throw new Erro(401, "entre como admin");
  if (!temRegistro()) return json(res, 200, { ativo: false });
  const sala = new URL(req.url, "http://x").searchParams.get("sala");
  if (sala) {
    if (!/^[A-Za-z0-9_-]{20}$/.test(sala)) throw new Erro(400, "sala inválida");
    return json(res, 200, { ativo: true, tocadas: await tocadas(sala) });
  }
  json(res, 200, { ativo: true, ...(await resumo()) });
});
