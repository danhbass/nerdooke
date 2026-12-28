// POST /api/registro {acao: "vivo" | "tocou", sala?, id?, titulo?}
// O palco avisa que está ligado (a cada minuto) e cada música que começa. Vale para o palco emprestado
// (cabeçalho X-Palco, a sala vem do token) ou para o admin (sala no corpo). Sem Upstash, só responde ok.
import { Erro, corpo, ehAdmin, json, palcoValido, postSeguro, rota } from "./_comum.js";
import { finalizada, palcoVivo, registrarMusica, registrarPalco, temRegistro } from "./_registro.js";

export default rota(async (req, res) => {
  postSeguro(req);
  const d = await corpo(req);
  const p = palcoValido(req.headers["x-palco"]);
  let sala = p?.sala || null;
  if (!sala && ehAdmin(req) && /^[A-Za-z0-9_-]{20}$/.test(d.sala || "")) sala = d.sala;
  if (!sala) throw new Erro(401, "palco inválido ou vencido");
  if (!temRegistro()) return json(res, 200, { ok: true, guardado: false });
  if (await finalizada(sala)) throw new Erro(401, "Este palco foi finalizado.");
  if (d.acao === "vivo") {
    if (p) await registrarPalco(sala, { nome: p.nome, tipo: "emprestado", exp: p.exp }); // palcos criados antes do registro
    else await registrarPalco(sala, { nome: "Palco do admin", tipo: "admin", exp: "" });
    await palcoVivo(sala, true);
  } else if (d.acao === "tocou") {
    if (!/^[A-Za-z0-9_-]{11}$/.test(d.id || "")) throw new Erro(400, "vídeo inválido");
    await registrarMusica(sala, d.id, typeof d.titulo === "string" ? d.titulo : "");
  } else throw new Erro(400, "ação desconhecida");
  json(res, 200, { ok: true, guardado: true });
});
