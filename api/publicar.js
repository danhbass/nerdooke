// POST /api/publicar  {canal: "p" | "e", sala?, msg}
// O ntfy.sh recusa mensagens enviadas direto do navegador; então elas passam por aqui.
//  - canal "p" (pedidos para a TV): precisa do convite da sala (cabeçalho X-Convite) ou da sessão do admin.
//  - canal "e" (estado da sala, que os celulares leem): só o admin (a TV).
import { Erro, conviteValido, corpo, ehAdmin, json, postSeguro, rota } from "./_comum.js";

const NTFY = (process.env.NTFY_URL || "https://ntfy.sh").replace(/\/$/, "");

export default rota(async (req, res) => {
  postSeguro(req);
  const d = await corpo(req);
  const admin = ehAdmin(req);
  let sala = conviteValido(req.headers["x-convite"]);
  if (admin && !sala && /^[A-Za-z0-9_-]{20}$/.test(d.sala || "")) sala = d.sala;
  if (!sala) throw new Erro(401, "Convite da sala inválido ou vencido. Leia o QR code da TV de novo.");
  if (d.canal !== "p" && d.canal !== "e") throw new Erro(400, "canal inválido");
  if (d.canal === "e" && !admin) throw new Erro(403, "só a TV publica o estado da sala");
  const texto = JSON.stringify(d.msg ?? null);
  if (!d.msg || typeof d.msg !== "object" || texto.length > 4000) throw new Erro(400, "mensagem inválida");
  const r = await fetch(`${NTFY}/nerdooke_${sala}_${d.canal}`, { method: "POST", body: texto, signal: AbortSignal.timeout(8000) })
    .catch(() => { throw new Erro(502, "o ntfy.sh não respondeu"); });
  if (r.status === 429) throw new Erro(429, "muitas mensagens: espere um pouco");
  if (!r.ok) throw new Erro(502, `o ntfy.sh recusou a mensagem (${r.status})`);
  const { id } = await r.json().catch(() => ({}));
  json(res, 200, { id });
});
