// POST /api/publicar  {canal: "p" | "e", sala?, msg}
// O ntfy.sh recusa mensagens enviadas direto do navegador; então elas passam por aqui, e saem assinadas.
//  - canal "p" (pedidos para a TV): precisa do convite da sala (cabeçalho X-Convite) ou da sessão do admin.
//  - canal "e" (estado da sala, que os celulares leem): só a TV (admin, ou o palco emprestado daquela sala).
import { Erro, conviteValido, corpo, ehAdmin, envelope, idDono, json, palcoValido, postSeguro, rota } from "./_comum.js";
import { finalizada } from "./_registro.js";

const NTFY = (process.env.NTFY_URL || "https://ntfy.sh").replace(/\/$/, "");

export default rota(async (req, res) => {
  postSeguro(req);
  const d = await corpo(req);
  const admin = ehAdmin(req);
  const palco = palcoValido(req.headers["x-palco"]);
  let sala = conviteValido(req.headers["x-convite"]) || palco?.sala || null;
  if (admin && !sala && /^[A-Za-z0-9_-]{20}$/.test(d.sala || "")) sala = d.sala;
  if (!sala) throw new Erro(401, "Convite da sala inválido ou vencido. Leia o QR code da TV de novo.");
  if (await finalizada(sala)) throw new Erro(401, "Este palco foi finalizado.");
  if (d.canal !== "p" && d.canal !== "e") throw new Erro(400, "canal inválido");
  if (d.canal === "e" && !admin && palco?.sala !== sala) throw new Erro(403, "só a TV publica o estado da sala");
  if (!d.msg || typeof d.msg !== "object" || Array.isArray(d.msg)) throw new Erro(400, "mensagem inválida");
  let msg = d.msg;
  if (d.canal === "p" && msg.dono !== undefined) { // o dono secreto do celular não vai para o ntfy
    if (typeof msg.dono !== "string" || !/^[a-z0-9]{16,40}$/.test(msg.dono)) throw new Erro(400, "celular inválido");
    msg = { ...msg, dono: idDono(sala, msg.dono) };
  }
  const corpoNtfy = envelope(sala, d.canal, JSON.stringify(msg));
  if (corpoNtfy.length > 4000) throw new Erro(413, "mensagem grande demais"); // o ntfy aceita até 4 KB
  const r = await fetch(`${NTFY}/nerdooke_${sala}_${d.canal}`, { method: "POST", body: corpoNtfy, signal: AbortSignal.timeout(8000) })
    .catch(() => { throw new Erro(502, "o ntfy.sh não respondeu"); });
  if (r.status === 429) throw new Erro(429, "muitas mensagens: espere um pouco");
  if (!r.ok) throw new Erro(502, `o ntfy.sh recusou a mensagem (${r.status})`);
  const { id } = await r.json().catch(() => ({}));
  json(res, 200, { id });
});
