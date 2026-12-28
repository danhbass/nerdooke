// Leitura do Google Drive do nerdookê: a pasta privada que o nerdookê do computador enche (drive.py sincronizar).
// DRIVE_CHAVES = conteúdo de ~/.config/nerdooke/drive.json (client_id, client_secret, refresh_token). 
import { Erro } from "./_comum.js";

const API = "https://www.googleapis.com/drive/v3/files";
const PEDACO = 3 * 1024 * 1024; // a Vercel não deixa uma resposta passar de 4,5 MB: o áudio vai em pedaços
const VALE = 5 * 60e3; // músicas novas aparecem em até 5 minutos

export const temDrive = () => Boolean(process.env.DRIVE_CHAVES);
// até quando a autorização vale: 0 = não vence, número = vence nesta hora (s), null = chave antiga, sem essa informação
export const venceEm = () => { try { return JSON.parse(process.env.DRIVE_CHAVES).vence ?? null; } catch { return null; } };
let acesso = null, indice = null; // ficam na memória enquanto a função está quente

async function token() {
  if (acesso && acesso.ate > Date.now()) return acesso.token;
  let c;
  try { c = JSON.parse(process.env.DRIVE_CHAVES); } catch { throw new Erro(500, "DRIVE_CHAVES não é um JSON válido na Vercel."); }
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: "refresh_token" }) })
    .catch(() => { throw new Erro(502, "O Google não respondeu."); });
  const d = await r.json().catch(() => ({}));
  if (d.error === "invalid_grant") throw new Erro(503, "A autorização do Google Drive venceu. Autorize de novo no computador e troque DRIVE_CHAVES na Vercel.");
  if (!r.ok) throw new Erro(502, "O Google recusou o acesso ao Drive.");
  acesso = { token: d.access_token, ate: Date.now() + (d.expires_in - 120) * 1000 };
  return acesso.token;
}

async function pegar(url, cab = {}) {
  for (let n = 0; ; n++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${await token()}`, ...cab }, signal: AbortSignal.timeout(25000) }).catch(() => null);
    if (r?.ok) return r;
    if (r?.status === 401) acesso = null;
    if (r?.status === 404) { indice = null; throw new Erro(404, "Esta música não está mais no Drive."); }
    if (n >= 2) throw new Erro(502, "O Google Drive não respondeu. Tente de novo.");
    await new Promise((ok) => setTimeout(ok, 400 * 2 ** n));
  }
}

// Os índices (catalogo.json, arquivos.json, historico.json): só baixa de novo o que mudou.
const guardados = new Map(); // nome → { md5, texto }
async function indices() {
  if (indice && indice.ate > Date.now()) return indice.ids;
  const q = new URLSearchParams({ q: "(name = 'catalogo.json' or name = 'arquivos.json' or name = 'historico.json') and trashed = false",
    fields: "files(id,name,md5Checksum)", orderBy: "modifiedTime", pageSize: "20" });
  const { files } = await (await pegar(`${API}?${q}`)).json();
  indice = { ate: Date.now() + VALE, ids: Object.fromEntries((files || []).map((f) => [f.name, f])) };
  return indice.ids;
}
export async function marca(nome) { return (await indices())[nome]?.md5Checksum || ""; }
export async function texto(nome) {
  const f = (await indices())[nome];
  if (!f) return null;
  const g = guardados.get(nome);
  if (g?.md5 === f.md5Checksum) return g;
  const novo = { md5: f.md5Checksum, texto: await (await pegar(`${API}/${f.id}?alt=media`)).text() };
  guardados.set(nome, novo);
  return novo;
}
export async function dados(nome, vazio) { // o JSON já lido (guardado junto do texto)
  const g = await texto(nome);
  if (!g) return vazio;
  return (g.json ??= JSON.parse(g.texto));
}
export async function arquivo(id, papel) { // id do arquivo no Drive
  const f = Object.hasOwn(await dados("arquivos.json", {}), id) ? (await dados("arquivos.json", {}))[id][papel] : null;
  if (!f) throw new Erro(404, "arquivo não encontrado no Drive");
  return f;
}
export const lerJSON = async (fid) => (await pegar(`${API}/${fid}?alt=media`)).json();

export async function pedaco(arquivo, n) {
  const de = n * PEDACO;
  const r = await pegar(`${API}/${arquivo}?alt=media`, { Range: `bytes=${de}-${de + PEDACO - 1}` });
  const dados = Buffer.from(await r.arrayBuffer());
  const total = Number(/\/(\d+)$/.exec(r.headers.get("content-range") || "")?.[1]) || dados.length;
  return { dados, total, pedacos: Math.ceil(total / PEDACO) };
}
export async function faixa(fid, de, ate) { // um pedaço qualquer (vídeo): até 3 MB por resposta
  const r = await pegar(`${API}/${fid}?alt=media`, { Range: `bytes=${de}-${Math.min(ate ?? Infinity, de + PEDACO - 1)}` });
  return { dados: Buffer.from(await r.arrayBuffer()), faixa: r.headers.get("content-range"), tipo: r.headers.get("content-type") };
}
