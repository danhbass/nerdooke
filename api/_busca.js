// Busca de vídeos no YouTube, usada pelo desktop.js: pela API oficial (chave em YOUTUBE_API_KEY, só vídeos que podem
// tocar fora do YouTube) ou, sem chave ou sem cota, pela busca gratuita do próprio site do YouTube.
import { Erro } from "./_comum.js";

const API = "https://www.googleapis.com/youtube/v3";

const ENTIDADES = { "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" };
const texto = (t) => String(t || "").replace(/&(amp|quot|#39|lt|gt);/g, (m) => ENTIDADES[m]);

function segundos(iso) { // PT1H2M3S
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || "");
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

async function pegar(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const motivo = d?.error?.errors?.[0]?.reason || "";
    if (motivo === "quotaExceeded") throw new Erro(429, "cota diária da API do YouTube acabou");
    throw new Erro(502, "O YouTube não respondeu à busca.");
  }
  return d;
}

export async function buscarApi(q, chave) {
  const s = await pegar(`${API}/search?${new URLSearchParams({
    part: "snippet", type: "video", videoEmbeddable: "true", videoSyndicated: "true", maxResults: "15",
    regionCode: "BR", relevanceLanguage: "pt", safeSearch: "none", q, key: chave })}`);
  const ids = (s.items || []).map((i) => i.id?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const v = await pegar(`${API}/videos?${new URLSearchParams({ part: "contentDetails,status", id: ids.join(","), key: chave })}`);
  const info = Object.fromEntries((v.items || []).map((x) => [x.id, x]));
  return (s.items || []).filter((i) => info[i.id?.videoId]?.status?.embeddable !== false).map((i) => ({
    id: i.id.videoId,
    titulo: texto(i.snippet.title),
    canal: texto(i.snippet.channelTitle),
    dur: segundos(info[i.id.videoId]?.contentDetails?.duration),
  }));
}

// Busca gratuita (reserva): a mesma busca que o site do YouTube faz, sem chave e sem cota.
// Usada quando a cota da API acaba ou a chave não foi configurada. Não diz se o vídeo pode tocar fora
// do YouTube: o palco pula sozinho os que não podem.
const duracao = (t) => String(t || "").split(":").reduce((a, n) => a * 60 + (Number(n) || 0), 0);
export async function buscarGratis(q) {
  const r = await fetch("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept-Language": "pt-BR,pt;q=0.9" },
    body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion: "2.20250101.00.00", hl: "pt", gl: "BR" } },
      query: q, params: "EgIQAQ==" }), // EgIQAQ== = só vídeos
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!r?.ok) throw new Erro(502, "O YouTube não respondeu à busca. Tente de novo em instantes.");
  const achados = [];
  (function andar(o) {
    if (!o || typeof o !== "object" || achados.length >= 40) return;
    if (o.videoRenderer) achados.push(o.videoRenderer);
    for (const v of Object.values(o)) andar(v);
  })(await r.json().catch(() => ({})));
  return achados
    .filter((v) => /^[A-Za-z0-9_-]{11}$/.test(v.videoId || "") && v.lengthText) // sem duração = ao vivo
    .slice(0, 15)
    .map((v) => ({
      id: v.videoId,
      titulo: (v.title?.runs || []).map((x) => x.text).join("") || v.title?.simpleText || "",
      canal: v.ownerText?.runs?.[0]?.text || v.longBylineText?.runs?.[0]?.text || "",
      dur: duracao(v.lengthText.simpleText),
    }));
}
