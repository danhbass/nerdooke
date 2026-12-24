// GET /api/previa?id=<vídeo>&titulo=...&canal=...&dur=<segundos>   (cabeçalho X-Convite ou X-Palco, ou a sessão do admin)
//   → { letra, fonte, artista, musica, deezer }   letra do LRCLIB (grátis, sem chave); deezer = id da faixa para ouvir
// GET /api/previa?som=<id da faixa no Deezer>
//   → { previa }   endereço do trecho de 30 s (mp3 do Deezer)
// O endereço do trecho vence em uns 15 minutos, por isso sai num pedido separado com cache curto;
// a letra fica guardada no cache da Vercel por um dia. Se o LRCLIB ou o Deezer falharem, a resposta vem com null.
import { Erro, conviteValido, ehAdmin, json, palcoValido, rota } from "./_comum.js";

const AGENTE = { "User-Agent": "nerdooke-compacto/1.0", Accept: "application/json" };

async function pegar(url) { // nunca lança: serviço fora do ar = null
  try {
    const r = await fetch(url, { headers: AGENTE, signal: AbortSignal.timeout(6000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// ---------------------------------------------------------------- título do YouTube → artista e música
const LIXO = /oficial|official|clipe|clip|v[ií]deo|video|lyric|letra|legenda|ao vivo|live|[aá]udio|audio|\bhd\b|\bhq\b|4k|1080|720|karaok|playback|vers[aã]o|version|cover|remaster|visualizer|completo|full/i;
function limpar(t) {
  return String(t || "")
    .replace(/[([【「{][^)\]】」}]*[)\]】」}]/g, (m) => (LIXO.test(m) ? " " : m)) // (Clipe Oficial) [HD] …
    .replace(/\s(ft\.?|feat\.?|part\.?|participa[cç][aã]o)\s.*$/i, "") // participações
    .replace(/#\S+/g, " ")
    .replace(/\b(karaok[eê]|playback|com letra|clipe oficial|v[ií]deo oficial|official (music )?video|lyrics?( video)?|ao vivo|hd|4k)\b/gi, " ")
    .replace(/\s+/g, " ").trim();
}
function separar(titulo, canal) {
  const partes = limpar(titulo).split(/\s+[-–—|:]\s+/).map((p) => p.trim()).filter((p) => p && !/^(karaok|playback)/i.test(p));
  if (partes.length >= 2) return { artista: partes[0], musica: partes[1], dupla: true };
  const c = String(canal || "").replace(/\s*-\s*topic$/i, "").replace(/vevo$/i, "").trim();
  return { artista: LIXO.test(c) ? "" : c, musica: partes[0] || limpar(titulo), dupla: false };
}

const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/&/g, " e ").replace(/[^a-z0-9]+/g, " ").trim();
const palavras = (s) => norm(s).split(" ").filter((p) => p.length > 1 || /\d/.test(p));
function cobre(nome, alvo) { // que parte das palavras de "nome" aparece em "alvo"
  const p = palavras(nome);
  return p.length ? p.filter((x) => alvo.has(x)).length / p.length : 0;
}
// nota de um resultado: o nome da música tem de bater; artista e duração desempatam
function nota(musica, artista, dur, alvo, durVideo) {
  const m = cobre(musica, alvo);
  if (m < 0.6) return -Infinity;
  const dif = durVideo && dur ? Math.abs(dur - durVideo) : 30;
  return m * 3 + cobre(artista, alvo) * 2 - Math.min(dif, 90) / (dif <= 15 ? 60 : 30);
}

// ---------------------------------------------------------------- letra (LRCLIB)
const semTempo = (lrc) => String(lrc).split("\n").map((l) => l.replace(/^(\s*\[\d+:\d+(?:[.:]\d+)?\])+\s*/, "")).join("\n");
async function letra(buscas, alvo, dur) {
  const listas = await Promise.all(buscas.map((q) => pegar(`https://lrclib.net/api/search?${new URLSearchParams({ q })}`)));
  let melhor = null, nMelhor = -Infinity;
  for (const x of listas.flat()) {
    if (!x || x.instrumental || !(x.plainLyrics || x.syncedLyrics)) continue;
    const n = nota(x.trackName, x.artistName, Number(x.duration) || 0, alvo, dur) + (x.plainLyrics ? 0.05 : 0);
    if (n > nMelhor) { nMelhor = n; melhor = x; }
  }
  if (!melhor) return null;
  const texto = (melhor.plainLyrics || semTempo(melhor.syncedLyrics)).replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return texto ? { texto: texto.slice(0, 20000), artista: melhor.artistName, musica: melhor.trackName } : null;
}

// ---------------------------------------------------------------- trecho de 30 s (Deezer)
async function faixaDeezer(buscas, alvo, dur) {
  const listas = await Promise.all(buscas.map((q) => pegar(`https://api.deezer.com/search/track?${new URLSearchParams({ q, limit: "5" })}`)));
  let melhor = null, nMelhor = -Infinity;
  for (const x of listas.flatMap((d) => (Array.isArray(d?.data) ? d.data : []))) {
    if (!x?.preview || !Number.isSafeInteger(x.id)) continue;
    const n = nota(x.title_short || x.title, x.artist?.name, Number(x.duration) || 0, alvo, dur);
    if (n > nMelhor) { nMelhor = n; melhor = x; }
  }
  return melhor ? String(melhor.id) : null;
}
function previaSegura(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(".dzcdn.net") ? u.href : null;
  } catch { return null; }
}

export default rota(async (req, res) => {
  if (req.method !== "GET") throw new Erro(405, "use GET");
  if (!ehAdmin(req) && !conviteValido(req.headers["x-convite"]) && !palcoValido(req.headers["x-palco"])) throw new Erro(401, "Convite da sala inválido ou vencido. Leia o QR code da TV de novo.");
  const u = new URL(req.url, "http://x");

  const som = u.searchParams.get("som");
  if (som !== null) {
    if (!/^\d{1,15}$/.test(som)) throw new Erro(400, "faixa inválida");
    const d = await pegar(`https://api.deezer.com/track/${som}`);
    const previa = d?.preview ? previaSegura(d.preview) : null;
    // o endereço do Deezer vence em ~15 min: cache curto
    return json(res, 200, { previa }, { "Cache-Control": previa ? "public, max-age=60, s-maxage=300" : "public, max-age=60, s-maxage=60" });
  }

  const id = u.searchParams.get("id") || "";
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw new Erro(400, "vídeo inválido");
  const titulo = (u.searchParams.get("titulo") || "").replace(/\s+/g, " ").trim().slice(0, 150);
  const canal = (u.searchParams.get("canal") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const dur = Math.min(7200, Math.max(0, Math.round(Number(u.searchParams.get("dur")) || 0)));
  if (titulo.length < 2) throw new Erro(400, "falta o título");

  const { artista, musica, dupla } = separar(titulo, canal);
  const alvo = new Set(palavras(`${artista} ${musica}`));
  // Busca "artista música" e só "música"; em "A - B" não dá para saber a ordem, então a nota decide.
  const buscas = [...new Set([`${artista} ${musica}`.trim(), dupla ? "" : musica].filter((q) => q.length >= 2))];
  const [l, deezer] = await Promise.all([letra(buscas, alvo, dur), faixaDeezer(buscas, alvo, dur)]);
  json(res, 200, {
    letra: l?.texto || null, fonte: l ? "lrclib" : null,
    artista: l?.artista || artista || null, musica: l?.musica || musica || null, deezer,
  }, { "Cache-Control": l || deezer ? "public, max-age=3600, s-maxage=86400" : "public, max-age=300, s-maxage=1800" });
});
