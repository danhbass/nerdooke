// GET /api/eu → {admin: true|false} (a tela do palco usa para mandar para o login)
import { ehAdmin, json, rota } from "./_comum.js";

export default rota(async (req, res) => {
  json(res, 200, { admin: ehAdmin(req), youtube: Boolean(process.env.YOUTUBE_API_KEY) });
});
