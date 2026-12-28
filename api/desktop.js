// A versão do desktop na internet: responde aos mesmos /api/... do servidor.py, lendo as músicas do Google Drive e
// guardando a fila, as configurações e o que está tocando no Upstash (chaves "nd:"). O vercel.json manda para cá todo
// /api/ que não é do compacto. Quem é quem:
//   admin     = sessão do /login (controle, palco e Admin)
//   convidado = convite do QR code (cabeçalho X-Convite): catálogo, prévias, fila e o controle da própria vez
// Baixar, tirar a voz, importar e editar músicas continuam só no computador (o drive.py traz o resultado para cá).
import crypto from "node:crypto";
import zlib from "node:zlib";
import { Erro, convite, conviteValido, cookieSessao, corpo, ehAdmin, json, postSeguro, rota } from "./_comum.js";
import { arquivo, dados, faixa, lerJSON, marca, pedaco, temDrive, texto } from "./_drive.js";
import { redis, temRegistro } from "./_registro.js";
import { buscarApi, buscarGratis } from "./busca.js";
import SUGESTOES from "./_sugestoes.js";

const MAX_POR_PESSOA = 3, MAX_FILA = 100, DIA = 864e5;
const PADRAO = { nota_ativa: true, tamanho_letra: 100, atraso_som: 0, voz_guia: false, volume_guia: 35, qr_canto: "inf-dir", qr_tamanho: 120,
  qr_mostrar: true, tema: "noite", mascote_estilo: true, mascote_desligados: [] };
const ler = (t, vazio) => { try { return JSON.parse(t) ?? vazio; } catch { return vazio; } };
const numero = (v, min, max) => { const n = Math.round(Number(v)); if (!Number.isFinite(n)) throw new Erro(400, "número inválido"); return Math.max(min, Math.min(max, n)); };
const limpo = (t, n) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, n) : "");
const ehVideo = (id) => /^[A-Za-z0-9_-]{11}$/.test(id || "");

// a sala da versão nova é uma só; o nome dela sai do SEGREDO (trocar o SEGREDO invalida os QR codes antigos)
const SALA = () => crypto.createHmac("sha256", process.env.SEGREDO || "").update("nerdooke|sala-do-desktop").digest("base64url").slice(0, 20);
const conviteDoDia = () => convite(SALA(), Math.ceil(Date.now() / DIA) * DIA + 5 * DIA).convite; // o mesmo o dia todo: o QR não pisca

async function lerConfig() {
  return { ...PADRAO, ...ler((await redis([["GET", "nd:config"]]))[0], {}) };
}
// Fila, o que toca, a vez e as configurações: todos os celulares perguntam isto a toda hora. Um mesmo servidor
// responde a todos com a leitura do último 1,5 s, para caber no plano gratuito do Upstash.
let estadoLido = null;
function lerEstado() {
  if (!estadoLido || estadoLido.ate < Date.now()) {
    const p = redis([["HVALS", "nd:fila"], ["MGET", "nd:agora", "nd:vez", "nd:config"]]).then(([vals, m]) => [vals, ...(m || [])]);
    estadoLido = { ate: Date.now() + 1500, p };
    p.catch(() => { estadoLido = null; });
  }
  return estadoLido.p;
}
const emOrdem = (vals) => (vals || []).map((x) => ler(x, null)).filter(Boolean).sort((a, b) => a.ordem - b.ordem);
const publico = ({ dono, ordem, ...x }) => x; // o código do celular não sai daqui
const donoDe = (req) => { const d = req.headers["x-dono"]; return /^[A-Za-z0-9_-]{16,64}$/.test(d || "") ? d : ""; };
const vivo = (a) => Date.now() / 1000 - (a.visto || 0) < 20;
const minhaVez = (dono, vez, agora) => Boolean(dono && vez.dono === dono && vivo(agora) && agora.tela === "palco" && agora.musica === vez.musica);

async function musica(id) {
  const c = await dados("catalogo.json", []);
  const m = (c.porId ??= new Map(c.map((x) => [x.id, x]))).get(id);
  if (!m) throw new Erro(404, "música não encontrada");
  return m;
}

// Ajustes feitos no palco do site (tom e sincronia). Valem enquanto o computador não mudar o mesmo valor.
const ajuste = (mapa, id, base) => { const a = ler(mapa?.[id], null); return a && a.base === base ? a.v : base; };
const emMapa = (r) => (Array.isArray(r) ? Object.fromEntries(Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]])) : r || {});

async function letraDe(id) {
  const [l, [sinc, dueto]] = await Promise.all([arquivo(id, "letra").then(lerJSON), redis([["HGET", "nd:sinc", id], ["HGET", "nd:dueto", id]]).then((r) => (r.length ? r : [null, null]))]);
  const antes = Number(l.letra.offset || 0), agora = Number(ajuste({ [id]: sinc }, id, antes)), d = agora - antes;
  l.letra.offset = agora;
  if (dueto) l.letra.dueto = ler(dueto, l.letra.dueto);
  if (d) {
    const mover = (t) => (t == null ? t : Math.round((t + d) * 100) / 100);
    l.previa.linhas = l.previa.linhas.map((x) => ({ ...x, t: mover(x.t) }));
    l.previa.inicio = mover(l.previa.inicio);
    l.previa.refrao = mover(l.previa.refrao);
  }
  return l;
}

// ---------------------------------------------------------------- YouTube e LRCLIB
const KARAOKE = /karaok|instrumental|playback|sing ?along/i;
async function buscarYouTube(q) {
  // aqui não dá para tirar a voz de um vídeo novo: procura as versões de karaokê, com a letra na tela primeiro
  const termo = /karaok|playback/i.test(q) ? q : `${q} karaokê`, chave = process.env.YOUTUBE_API_KEY;
  const itens = (chave && await buscarApi(termo, chave).catch(() => null)) || await buscarGratis(termo);
  const catalogo = await dados("catalogo.json", []).catch(() => []);
  const baixados = (catalogo.porVideo ??= new Map(catalogo.map((m) => [/\[([A-Za-z0-9_-]{11})\]\.\w+$/.exec(m.arquivo || "")?.[1], m.id])));
  const nota = (t) => (/com letra|lyrics|letra na tela/i.test(t) ? 2 : 0) + (/karaok/i.test(t) ? 1 : 0) - (/instrumental|playback|sem letra/i.test(t) ? 3 : 0);
  return itens.map((v) => ({ id: v.id, titulo: v.titulo, canal: v.canal, miniatura: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, duracao: v.dur || null,
    karaoke: KARAOKE.test(v.titulo), no_catalogo: baixados.get(v.id) || null })).sort((a, b) => nota(b.titulo) - nota(a.titulo));
}
async function previaYouTube(titulo, canal, duracao) {
  const q = titulo.replace(/\(.*?\)|\[.*?\]/g, " ").split(/\s[|•]\s/)[0]
    .replace(/\b(karaok[eê]|instrumental|playback|vers[aã]o|version|lyrics?|letra|official|oficial|v[ií]deo|clipe|[aá]udio|hd|4k|ao vivo|live|com letra|sing ?along)\b/gi, " ")
    .replace(/[-–—:]+/g, " ").replace(/\s+/g, " ").trim();
  let achadas = [];
  if (q.length > 1) try {
    const r = await fetch(`https://lrclib.net/api/search?${new URLSearchParams({ q })}`, { headers: { "User-Agent": "nerdooke/1.0" }, signal: AbortSignal.timeout(7000) });
    achadas = r.ok ? await r.json() : [];
  } catch { /* sem letra: a prévia abre assim mesmo */ }
  const comTempo = achadas.filter((x) => x.syncedLyrics), lista = comTempo.length ? comTempo : achadas.filter((x) => x.plainLyrics);
  const m = lista.sort((a, b) => Math.abs((a.duration || 0) - duracao) - Math.abs((b.duration || 0) - duracao))[0];
  const linhas = [];
  for (const l of String(m?.syncedLyrics || "").split("\n")) {
    const x = /^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/.exec(l.trim());
    if (x?.[3]) linhas.push({ t: Number(x[1]) * 60 + Number(x[2]), texto: x[3] });
  }
  return { titulo: m?.trackName || titulo, artista: m?.artistName || canal, duracao, karaoke: KARAOKE.test(titulo), tom: 0, aproximada: true,
    sincronizada: linhas.length > 0, linhas, simples: linhas.length ? "" : m?.plainLyrics || "", inicio: linhas[0]?.t ?? null, refrao: null, refrao_idx: null,
    refroes: [], refrao_manual: false, trecho_possivel: false };
}

// ---------------------------------------------------------------- respostas
function bytes(res, buf, tipo, extra = {}) {
  res.statusCode = extra.status || 200;
  res.setHeader("Content-Type", tipo);
  res.setHeader("Cache-Control", "private, max-age=86400"); // só no navegador de quem pediu, nunca no cache público
  for (const [k, v] of Object.entries(extra)) if (k !== "status" && v != null) res.setHeader(k, v);
  res.end(buf);
}
function compactado(res, texto_, etag) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Encoding", "gzip");
  res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("Cache-Control", "private, no-cache");
  res.setHeader("ETag", etag);
  res.end(zlib.gzipSync(texto_, { level: 6 }));
}

async function get(req, res, r, q, admin) {
  let m;
  if (r === "admin/eu") return json(res, 200, { local: false, admin, senha: true, web: true });
  if (r === "status") {
    const c = await lerConfig();
    return json(res, 200, { ...c, web: true, demucs: false, nota: true, ytdlp: false, youtube_api_key: false, permitir_download_youtube: false,
      pasta_musicas: "Google Drive", endereco_celular: `https://${req.headers.host}/celular`, fundos: 0 });
  }
  if (r === "fila") {
    const [vals, a, v, c] = await lerEstado();
    const agora = ler(a, {}), esquema = /^(localhost|127\.)/.test(req.headers.host) ? "http" : "https";
    const { contada, ...mostrar } = agora;
    return json(res, 200, { fila: emOrdem(vals).map(publico), tema: ler(c, {}).tema || "noite", agora: vivo(agora) ? mostrar : {},
      minha_vez: minhaVez(donoDe(req), ler(v, {}), agora), pode_baixar: false,
      endereco: admin ? `${esquema}://${req.headers.host}/celular#${conviteDoDia()}` : "" });
  }
  if (r === "catalogo") {
    const t = emMapa((await redis([["HGETALL", "nd:tons"]]))[0]);
    const etag = `"${(await marca("catalogo.json")).slice(0, 16)}-${crypto.createHash("md5").update(JSON.stringify(t)).digest("hex").slice(0, 10)}"`;
    if ((req.headers["if-none-match"] || "").replace(/^W\//, "") === etag) { res.statusCode = 304; res.setHeader("ETag", etag); res.setHeader("Cache-Control", "private, no-cache"); return res.end(); }
    if (!Object.keys(t).length) return compactado(res, (await texto("catalogo.json"))?.texto || "[]", etag);
    return compactado(res, JSON.stringify((await dados("catalogo.json", [])).map((x) => ({ ...x, tom: ajuste(t, x.id, x.tom) }))), etag);
  }
  if (r === "sugestoes") {
    const [antigo, [n, c]] = await Promise.all([dados("historico.json", {}), redis([["HGETALL", "nd:vezes"], ["HGETALL", "nd:cantadas"]]).then((x) => x.map(emMapa))]);
    const h = {};
    for (const [id, x] of Object.entries(antigo)) h[id] = { ...x };
    for (const [id, v] of Object.entries(n || {})) h[id] = { ...h[id], ...ler(c[id], {}), vezes: (h[id]?.vezes || 0) + Number(v) };
    const top = Object.entries(h).sort((a, b) => b[1].vezes - a[1].vezes || (b[1].ultima || 0) - (a[1].ultima || 0)).slice(0, 50);
    const mais = { nome: "🔥 Mais cantadas", historico: true, musicas: top.map(([id, x]) => ({ titulo: x.titulo || "", artista: x.artista || "", vezes: x.vezes, id })) };
    return json(res, 200, { categorias: [mais, ...SUGESTOES.categorias], vezes: Object.fromEntries(Object.entries(h).map(([id, x]) => [id, x.vezes])) });
  }
  if ((m = /^previa\/([0-9a-f]{12})$/.exec(r))) {
    const [x, l, [t]] = await Promise.all([musica(m[1]), letraDe(m[1]), redis([["HGET", "nd:tons", m[1]]]).then((v) => (v.length ? v : [null]))]);
    return json(res, 200, { ...l.previa, tom: ajuste({ [x.id]: t }, x.id, x.tom) });
  }
  if ((m = /^letra\/([0-9a-f]{12})$/.exec(r))) return json(res, 200, (await letraDe(m[1])).letra);
  if ((m = /^tom\/([0-9a-f]{12})$/.exec(r))) {
    const [x, [t]] = await Promise.all([musica(m[1]), redis([["HGET", "nd:tons", m[1]]]).then((v) => (v.length ? v : [null]))]);
    return json(res, 200, { tom: ajuste({ [x.id]: t }, x.id, x.tom) });
  }
  if ((m = /^trecho\/([0-9a-f]{12})$/.exec(r))) {
    const { dados: b } = await pedaco(await arquivo(m[1], q.get("parte") === "refrao" ? "trecho-refrao" : "trecho-inicio"), 0);
    return bytes(res, b, "audio/ogg");
  }
  if (r === "previa-yt") {
    if (!ehVideo(q.get("id"))) throw new Erro(400, "id de vídeo inválido");
    return json(res, 200, await previaYouTube(limpo(q.get("titulo"), 200), limpo(q.get("canal"), 100), Number(q.get("duracao")) || 0));
  }
  if (r === "youtube/busca") {
    const t = limpo(q.get("q"), 100);
    return json(res, 200, t ? await buscarYouTube(t) : []);
  }

  // daqui para baixo, só o palco e o controle
  if (!admin) throw new Erro(403, "só o palco pode pedir isto");
  if ((m = /^audio\/([0-9a-f]{12})$/.exec(r))) {
    const v = q.get("versao"), p = numero(q.get("p") || 0, 0, 99);
    const papeis = (await dados("arquivos.json", {}))[m[1]] || {};
    const fid = v === "voz" ? papeis.voz : papeis.instrumental || papeis.original;
    if (!fid) throw new Erro(404, v === "voz" ? "sem voz separada" : "música não encontrada");
    const { dados: b, pedacos } = await pedaco(fid, p);
    return bytes(res, b, "audio/ogg", { "X-Pedacos": String(pedacos) });
  }
  if ((m = /^melodia\/([0-9a-f]{12})$/.exec(r))) return bytes(res, (await pedaco(await arquivo(m[1], "melodia"), 0)).dados, "application/json");
  if ((m = /^video\/([0-9a-f]{12})$/.exec(r))) {
    const x = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || "bytes=0-");
    const f = await faixa(await arquivo(m[1], "video"), Number(x?.[1] || 0), x?.[2] ? Number(x[2]) : undefined);
    return bytes(res, f.dados, f.tipo || "video/mp4", { status: 206, "Content-Range": f.faixa, "Accept-Ranges": "bytes" });
  }
  if ((m = /^sons\/([a-z-]{3,30}\.(?:mp3|ogg|wav))$/.exec(r))) return bytes(res, (await pedaco(await arquivo("sons", m[1]), 0)).dados, m[1].endsWith("mp3") ? "audio/mpeg" : "audio/ogg");
  if (r === "comandos") {
    const desde = Number(q.get("desde") ?? -1), [n] = await redis([["GET", "nd:seq"]]), ultimo = Number(n) || 0;
    const lista = desde >= 0 && ultimo > desde ? (await redis([["LRANGE", "nd:cmd", "-50", "-1"]]))[0].map((x) => ler(x, null)).filter((c) => c && c.seq > desde).sort((a, b) => a.seq - b.seq) : [];
    return json(res, 200, { ultimo, lista });
  }
  if (r === "config") return json(res, 200, { ...(await lerConfig()), youtube_api_key: "", permitir_download_youtube: false, senha_admin: true });
  if (r === "fundos" || r === "gravacoes") return json(res, 200, []);
  if (r === "tarefas") return json(res, 200, {});
  if (r === "nota/fila") return json(res, 200, { pausada: false, seg_voz: null, seg_melodia: null, seg_cantar: null });
  throw new Erro(404, "isto só existe no computador do nerdookê");
}

async function post(req, res, r, admin) {
  postSeguro(req);
  estadoLido = null; // quem mudou algo vê a mudança logo
  if (r === "admin/sair") return json(res, 200, { ok: true }, { "Set-Cookie": cookieSessao(req, "", 0) });
  const d = await corpo(req), dono = donoDe(req);
  let m;
  if (r === "fila/adicionar") {
    const fila = emOrdem((await redis([["HVALS", "nd:fila"]]))[0]);
    const alvo = d.musica || d.youtube?.id;
    const igual = dono && fila.find((x) => x.dono === dono && alvo && alvo === (x.musica || x.yt?.id) && Date.now() / 1000 - x.pedido < 10);
    if (igual) return json(res, 200, { ok: true, item: publico(igual), posicao: fila.indexOf(igual) + 1 }); // dois toques seguidos valem um
    if (!admin) {
      if (!dono) throw new Erro(400, "celular inválido");
      if (fila.filter((x) => x.dono === dono).length >= MAX_POR_PESSOA) throw new Erro(429, `Você já tem ${MAX_POR_PESSOA} músicas na fila. Espere cantar uma delas.`);
    }
    if (fila.length >= MAX_FILA) throw new Erro(429, "A fila está cheia.");
    const tom = d.tom == null ? null : numero(d.tom, -12, 12);
    const it = { uid: crypto.randomBytes(5).toString("hex"), nome: limpo(d.nome, 40) || "Alguém", pedido: Date.now() / 1000, estado: "pronta", tom,
      ordem: Math.max(Date.now(), (fila.at(-1)?.ordem || 0) + 1), ...(dono ? { dono } : {}) };
    if (typeof d.musica === "string") {
      const x = await musica(d.musica);
      Object.assign(it, { musica: x.id, titulo: x.titulo, artista: x.artista });
    } else if (ehVideo(d.youtube?.id)) {
      const yt = { id: d.youtube.id, titulo: limpo(d.youtube.titulo, 200) || "Vídeo do YouTube", canal: limpo(d.youtube.canal, 100) };
      Object.assign(it, { yt, titulo: yt.titulo, artista: yt.canal });
    } else throw new Erro(400, "escolha uma música");
    await redis([["HSET", "nd:fila", it.uid, JSON.stringify(it)]]);
    return json(res, 200, { ok: true, item: publico(it), posicao: fila.length + 1 });
  }
  if (r === "fila/remover") {
    const uid = String(d.uid || ""), it = ler((await redis([["HGET", "nd:fila", uid]]))[0], null);
    if (it && !admin && (!dono || it.dono !== dono)) throw new Erro(403, "só quem pediu (ou o palco) tira da fila");
    if (it) await redis([["HDEL", "nd:fila", uid]]);
    return json(res, 200, { ok: true });
  }
  if (r === "vez/comando") {
    const [a, v] = await redis([["GET", "nd:agora"], ["GET", "nd:vez"]]);
    if (!minhaVez(dono, ler(v, {}), ler(a, {}))) throw new Erro(403, "Só o celular de quem está cantando controla a música.");
    if (!["tom+", "tom-", "letra+", "letra-", "guia", "guia-vol", "terminar"].includes(d.acao)) throw new Erro(400, "comando desconhecido");
    const seq = Number((await redis([["INCR", "nd:seq"]]))[0]);
    await redis([["RPUSH", "nd:cmd", JSON.stringify({ seq, acao: d.acao, valor: typeof d.valor === "number" ? numero(d.valor, 0, 100) : null })],
      ["LTRIM", "nd:cmd", "-50", "-1"], ...(d.acao === "terminar" ? [["DEL", "nd:vez"]] : [])]);
    return json(res, 200, { ok: true });
  }

  if (!admin) throw new Erro(403, "isto só pode ser feito pelo admin");
  if (r === "fila/mover") {
    const fila = emOrdem((await redis([["HVALS", "nd:fila"]]))[0]), i = fila.findIndex((x) => x.uid === d.uid);
    if (i < 0) throw new Erro(404, "item não está na fila");
    const [it] = fila.splice(i, 1);
    const j = Number.isInteger(d.posicao) ? Math.max(0, Math.min(fila.length, d.posicao))
      : d.para === "topo" ? 0 : d.para === "cima" ? Math.max(0, i - 1) : d.para === "fim" ? fila.length : Math.min(fila.length, i + 1);
    const antes = fila[j - 1]?.ordem, depois = fila[j]?.ordem;
    it.ordem = antes == null ? (depois ?? Date.now()) - 1000 : depois == null ? antes + 1000 : (antes + depois) / 2;
    await redis([["HSET", "nd:fila", it.uid, JSON.stringify(it)]]);
    return json(res, 200, { ok: true });
  }
  if (r === "fila/iniciar") {
    const uid = String(d.uid || ""), it = ler((await redis([["HGET", "nd:fila", uid]]))[0], null);
    await redis([["HDEL", "nd:fila", uid], it ? ["SET", "nd:vez", JSON.stringify({ uid, nome: it.nome, dono: it.dono, musica: it.musica }), "EX", "21600"] : ["DEL", "nd:vez"]]);
    return json(res, 200, { ok: true, item: it && publico(it) });
  }
  if (r === "agora") {
    const antes = ler((await redis([["GET", "nd:agora"]]))[0], {});
    if (!["palco", "youtube"].includes(d.tela) && ["palco", "youtube"].includes(antes.tela) && d.janela !== antes.janela && Date.now() / 1000 - antes.visto < 15) return json(res, 200, { ok: true });
    const a = Object.fromEntries(["musica", "titulo", "artista", "cantor", "tempo", "duracao", "rodando", "tom", "sinc", "nota", "tela", "guia", "guia_vol", "guia_ok", "volume", "janela", "tamanho_letra"].map((k) => [k, d[k] ?? null]));
    a.visto = Date.now() / 1000;
    const cmds = [], cantou = a.tela === "palco" && /^[0-9a-f]{12}$/.test(a.musica || "") && a.tempo >= 30; // conta uma vez a cada vez que alguém canta
    if (cantou && antes.contada !== a.musica) cmds.push(["HINCRBY", "nd:vezes", a.musica, "1"],
      ["HSET", "nd:cantadas", a.musica, JSON.stringify({ titulo: limpo(a.titulo, 200), artista: limpo(a.artista, 200), ultima: a.visto })]);
    a.contada = cantou ? a.musica : null;
    await redis([["SET", "nd:agora", JSON.stringify(a), "EX", "120"], ...cmds]);
    return json(res, 200, { ok: true });
  }
  if ((m = /^tom\/([0-9a-f]{12})$/.exec(r))) {
    const x = await musica(m[1]), v = numero(d.tom, -12, 12);
    await redis([v === x.tom ? ["HDEL", "nd:tons", x.id] : ["HSET", "nd:tons", x.id, JSON.stringify({ v, base: x.tom })]]);
    return json(res, 200, { ok: true, tom: v });
  }
  if ((m = /^letra\/([0-9a-f]{12})$/.exec(r))) {
    if ("offset" in d) {
      const base = Number((await arquivo(m[1], "letra").then(lerJSON)).letra.offset || 0), v = Math.max(-600, Math.min(600, Number(d.offset) || 0));
      await redis([v === base ? ["HDEL", "nd:sinc", m[1]] : ["HSET", "nd:sinc", m[1], JSON.stringify({ v, base })]]);
    } else if (d.dueto && typeof d.dueto === "object") {
      await redis([["HSET", "nd:dueto", (await musica(m[1])).id, JSON.stringify(Object.fromEntries(Object.entries(d.dueto).filter(([k, v]) => /^\d{1,4}$/.test(k) && [1, 2, 3].includes(v))))]]);
    } else throw new Erro(403, "A letra é corrigida no computador do nerdookê.");
    return json(res, 200, (await letraDe(m[1])).letra);
  }
  if (r === "config") {
    const c = await lerConfig();
    for (const k of ["nota_ativa", "voz_guia", "qr_mostrar", "mascote_estilo"]) if (k in d) c[k] = Boolean(d[k]);
    for (const [k, a, b] of [["volume_guia", 0, 100], ["qr_tamanho", 60, 320], ["atraso_som", -1000, 1500], ["tamanho_letra", 60, 200]]) if (k in d) c[k] = numero(d[k], a, b);
    if (["sup-esq", "sup-dir", "inf-esq", "inf-dir"].includes(d.qr_canto)) c.qr_canto = d.qr_canto;
    if (["noite", "tropical", "ambar"].includes(d.tema)) c.tema = d.tema;
    if (Array.isArray(d.mascote_desligados)) c.mascote_desligados = d.mascote_desligados.slice(0, 50).map((x) => String(x).slice(0, 30));
    await redis([["SET", "nd:config", JSON.stringify(c)]]);
    return json(res, 200, { ok: true });
  }
  throw new Erro(404, "isto só pode ser feito no computador do nerdookê");
}

export default rota(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const r = (u.searchParams.get("rota") || u.pathname.replace(/^\/(api|static)\//, "")).replace(/^\/+|\/+$/g, "");
  const admin = ehAdmin(req);
  if (r === "admin/eu") return get(req, res, r, u.searchParams, admin);
  if (r === "saude") { // aberto a todos: só diz se as ligações funcionam (para conferir depois de trocar uma chave)
    const ok = (p) => p.then(Boolean, (e) => { console.error("saude:", e.message); return false; });
    return json(res, 200, { drive: temDrive() && await ok(marca("catalogo.json")), banco: temRegistro() && await ok(lerEstado()) });
  }
  if (!admin && conviteValido(req.headers["x-convite"]) !== SALA()) throw new Erro(401, "Leia o QR code da TV de novo: este convite não vale mais.");
  if (!temDrive()) throw new Erro(503, "Falta a chave DRIVE_CHAVES nas variáveis da Vercel.");
  if (!temRegistro()) throw new Erro(503, "Falta ligar o Upstash ao projeto na Vercel.");
  if (req.method === "GET") return get(req, res, r, u.searchParams, admin);
  try { return await post(req, res, r, admin); } finally { estadoLido = null; }
});
