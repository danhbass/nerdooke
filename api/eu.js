// GET /api/eu → {admin, youtube, palco} (o palco usa para saber se é o admin ou um palco emprestado válido)
import { ehAdmin, json, palcoValido, rota } from "./_comum.js";
import { finalizada } from "./_registro.js";

export default rota(async (req, res) => {
  let p = palcoValido(req.headers["x-palco"]);
  if (p && await finalizada(p.sala)) p = null;
  json(res, 200, { admin: ehAdmin(req), youtube: Boolean(process.env.YOUTUBE_API_KEY), palco: p && { exp: p.exp, nome: p.nome } });
});
