// A versão do desktop na internet: responde aos mesmos /api/... do servidor.py, lendo as músicas do Google Drive e
// guardando a fila, as configurações e o que está tocando no Upstash (chaves "nd:"). O vercel.json manda para cá todo
// /api/ que não tem arquivo próprio. Quem é quem:
//   admin     = sessão do /login (controle, palco e Admin)
//   emprestado = link de palco criado pelo admin (cabeçalho X-Palco): controle e palco, só da sala dele, até vencer
//   convidado = convite do QR code (cabeçalho X-Convite): catálogo, prévias, fila e o controle da própria vez
// Cada sala tem a sua fila. A do admin usa as chaves "nd:fila", "nd:vez"…; a de um palco emprestado, "nd:p:<sala>:fila"…
// Baixar, tirar a voz, importar e editar músicas continuam só no computador (o drive.py traz o resultado para cá).
import crypto from "node:crypto";
import zlib from "node:zlib";
import { DIAS_PALCO, Erro, convite, conviteValido, cookieSessao, corpo, criarSessao, ehAdmin, json, lerCookie, linkPalco, novaSala, palcoValido, postSeguro, rota, sessao, tokenPalco } from "./_comum.js";
import { arquivo, dados, faixa, lerJSON, marca, pedaco, temDrive, texto, venceEm } from "./_drive.js";
import { apagarHistorico, detalhes, palcoVivo, redis, registrarMusica, registrarPalco, registrarPrazo, temRegistro } from "./_registro.js";
import { buscarApi, buscarGratis } from "./_busca.js";
import SUGESTOES from "./_sugestoes.js";

const MAX_POR_PESSOA = 3, MAX_FILA = 100, DIA = 864e5, MAX_PRAZO = 30 * DIA;
const PADRAO = { nota_ativa: true, tamanho_letra: 100, atraso_som: 0, voz_guia: false, volume_guia: 35, qr_canto: "inf-dir", qr_tamanho: 120,
  qr_mostrar: true, tema: "noite", mascote_estilo: true, mascote_desligados: [] };
const ler = (t, vazio) => { try { return JSON.parse(t) ?? vazio; } catch { return vazio; } };
const numero = (v, min, max) => { const n = Math.round(Number(v)); if (!Number.isFinite(n)) throw new Erro(400, "número inválido"); return Math.max(min, Math.min(max, n)); };
const limpo = (t, n) => (typeof t === "string" ? t.replace(/\s+/g, " ").trim().slice(0, n) : "");
const ehSala = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{20}$/.test(s);
const ehVideo = (id) => /^[A-Za-z0-9_-]{11}$/.test(id || "");

// ---------------------------------------------------------------- salas
// Cada vez que o admin abre o palco nasce uma sala dele, com link de 24 horas; todas dividem a mesma fila, para quem já
// leu o QR code não perder o lugar se o palco for fechado e aberto de novo. A mais nova é a "atual" (o QR do controle).
// o do admin vale as 24 h do palco; o de um emprestado (que dura até 7 dias) vale de 18 a 24 h e muda a cada 6 h
const conviteDaSala = (p) => convite(p.sala, p.meu || p.dono ? p.exp : Math.ceil(Date.now() / DIA * 4) * DIA / 4 + DIA * 3 / 4); // passa do fim do palco sem problema: o acharSala confere o prazo

// os palcos que valem, do admin e emprestados (lidos no máximo a cada 5 s por servidor)
let salasLidas = null;
function lerSalas(jaLidas) {
  if (!salasLidas || salasLidas.ate < Date.now() || salasLidas.p === jaLidas) {
    const p = redis([["HVALS", "nd:palcos"]]).then(([v]) => {
      const todas = (v || []).map((x) => ler(x, null)).filter((x) => x && x.exp > Date.now()).sort((a, b) => b.criado - a.criado);
      return { por: new Map(todas.map((x) => [x.sala, x])), atual: todas.find((x) => x.meu) || null };
    });
    salasLidas = { ate: Date.now() + 5000, p };
    p.catch(() => { salasLidas = null; });
  }
  return salasLidas.p;
}
// não achou: outro servidor pode ter acabado de criar esta sala, então lê de novo antes de recusar. Uma sala que acabou não
// volta: fica anotada, para um celular esquecido com o link antigo não gastar o banco a cada pergunta
const acabadas = new Set();
async function acharSala(id) {
  if (!id || acabadas.has(id)) return null;
  const lidas = lerSalas(), p = (await lidas).por.get(id) || (await lerSalas(lidas)).por.get(id);
  if (p) return p.exp > Date.now() ? p : null;
  if (acabadas.size > 500) acabadas.clear();
  acabadas.add(id);
  return null;
}
const POR_SALA = ["fila", "vez", "agora", "cmd", "seq", "config", "tons", "sinc", "dueto"];
const chaveDe = (sala, n) => `nd:p:${sala}:${n}`;
// quem está pedindo → { dono: é o admin, opera: controla o palco (admin ou emprestado), sala, k: nome da chave no banco }
async function quemPede(req, r) {
  const doAdmin = (p, x) => ({ ...x, sala: p?.sala || null, exp: p?.exp, k: (n) => `nd:${n}` });
  const daSala = (p, x) => ({ ...x, sala: p.sala, exp: p.exp, nome: p.nome, emprestado: true, k: (n) => chaveDe(p.sala, n) });
  const emprestado = async (t) => { const p = await acharSala(palcoValido(t)?.sala); return p && !p.meu ? daSala(p, { opera: true }) : null; };
  if (req.headers["x-palco"]) {
    const c = await emprestado(req.headers["x-palco"]);
    if (!c) throw new Erro(401, "Este palco venceu ou foi finalizado. Peça um link novo a quem criou.");
    return c;
  }
  const p = await acharSala(conviteValido(req.headers["x-convite"]));
  if (p && !p.meu) return daSala(p, {}); // antes do admin: ele também pode ser convidado na festa de outra pessoa
  if (ehAdmin(req)) {
    const x = req.headers["x-sala"], minha = /^[A-Za-z0-9_-]{20}$/.test(x || "") ? await acharSala(x) : null; // a janela do palco diz qual é a dela
    return doAdmin(minha?.meu ? minha : (await lerSalas()).atual, { dono: true, opera: true });
  }
  if (p) return doAdmin(p, {});
  if (req.method === "GET" && /^(video|sons)\//.test(r)) return emprestado(lerCookie(req, "palco")); // <video> não manda cabeçalho
  return null;
}
async function guardarSala(p) {
  const velhas = ((await redis([["HVALS", "nd:palcos"]]))[0] || []).map((x) => ler(x, null)).filter((x) => x && x.exp < Date.now());
  await redis([["HSET", "nd:palcos", p.sala, JSON.stringify(p)], ...velhas.map((x) => ["HDEL", "nd:palcos", x.sala])]);
  await registrarPalco(p.sala, { nome: p.nome, tipo: p.meu ? "admin" : "emprestado", exp: p.exp });
  salasLidas = null;
}
// grava; o que é de um palco emprestado some do banco um dia depois de ele vencer. A fila do admin (com os nomes de quem
// pediu) some 2 dias depois do último pedido, mesmo que ninguém finalize o palco
function gravar(cx, cmds) {
  if (!cx.emprestado) return redis([...cmds, ...(cmds.some((c) => c[1] === "nd:fila") ? [["EXPIRE", "nd:fila", "172800"]] : [])]);
  const seg = String(Math.ceil((cx.exp - Date.now() + DIA) / 1000)), pre = chaveDe(cx.sala, "");
  const ks = new Set(cmds.filter((c) => /^(SET|HSET|RPUSH|INCR)$/.test(c[0]) && !c.includes("EX") && c[1].startsWith(pre)).map((c) => c[1]));
  return redis([...cmds, ...[...ks].map((k) => ["EXPIRE", k, seg])]);
}

// as configurações e os ajustes de um palco emprestado partem dos do admin, mas o que muda lá fica só lá
async function lerConfig(cx) {
  const [a, b] = await redis([["GET", "nd:config"], ...(cx.emprestado ? [["GET", cx.k("config")]] : [])]);
  return { ...PADRAO, ...ler(a, {}), ...ler(b, {}) };
}
async function lerAjuste(cx, nome, id) {
  const [a, b] = await redis([["HGET", `nd:${nome}`, id], ...(cx.emprestado ? [["HGET", cx.k(nome), id]] : [])]);
  return b ?? a ?? null;
}
// Fila, o que toca, a vez e as configurações: todos os celulares perguntam isto a toda hora. Um mesmo servidor
// responde a todos com a leitura do último 1,5 s, para caber no plano gratuito do Upstash.
const estadoLido = new Map(); // sala → { ate, p }
function lerEstado(cx) {
  const id = cx.k("fila"); // as salas do admin dividem a fila
  let e = estadoLido.get(id);
  if (!e || e.ate < Date.now()) {
    if (estadoLido.size > 50) estadoLido.clear();
    const p = redis([["HVALS", cx.k("fila")], ["MGET", cx.k("agora"), cx.k("vez"), cx.k("config"), "nd:config"]]).then(([vals, m]) => [vals, ...(m || [])]);
    e = { ate: Date.now() + 1500, p };
    estadoLido.set(id, e);
    p.catch(() => estadoLido.delete(id));
  }
  return e.p;
}
const emOrdem = (vals) => (vals || []).map((x) => ler(x, null)).filter(Boolean).sort((a, b) => a.ordem - b.ordem);
const publico = ({ dono, ordem, ...x }) => x; // o código do celular não sai daqui
const donoDe = (req) => { const d = req.headers["x-dono"]; return /^[A-Za-z0-9_-]{16,64}$/.test(d || "") ? d : ""; };
const vivo = (a) => Date.now() / 1000 - (a.visto || 0) < 20;
const minhaVez = (dono, vez, agora) => Boolean(dono && vez.dono === dono && vivo(agora) && (vez.yt ? agora.tela === "youtube" && agora.yt === vez.yt : agora.tela === "palco" && agora.musica === vez.musica));

async function musica(id) {
  const c = await dados("catalogo.json", []);
  const m = (c.porId ??= new Map(c.map((x) => [x.id, x]))).get(id);
  if (!m) throw new Erro(404, "música não encontrada");
  return m;
}

// Ajustes feitos no palco do site (tom e sincronia). Valem enquanto o computador não mudar o mesmo valor.
const ajuste = (mapa, id, base) => { const a = ler(mapa?.[id], null); return a && a.base === base ? a.v : base; };
const emMapa = (r) => (Array.isArray(r) ? Object.fromEntries(Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]])) : r || {});

async function letraDe(cx, id) {
  const [l, [sinc, dueto]] = await Promise.all([arquivo(id, "letra").then(lerJSON), Promise.all([lerAjuste(cx, "sinc", id), lerAjuste(cx, "dueto", id)])]);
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
  // só o que se diz karaokê no título: a gravação com a voz do cantor não entra
  return itens.filter((v) => /karaok|sing ?along/i.test(v.titulo)).map((v) => ({ id: v.id, titulo: v.titulo, canal: v.canal, miniatura: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, duracao: v.dur || null,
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

async function get(req, res, r, q, cx) {
  const admin = cx.opera;
  let m;
  if (r === "status") {
    const c = await lerConfig(cx);
    return json(res, 200, { ...c, web: true, demucs: false, nota: true, ytdlp: false, youtube_api_key: false, permitir_download_youtube: false,
      pasta_musicas: "Google Drive", endereco_celular: `https://${req.headers.host}/celular`, fundos: 0 });
  }
  if (r === "fila") {
    const [vals, a, v, c, ca] = await lerEstado(cx);
    const agora = ler(a, {}), esquema = /^(localhost|127\.)/.test(req.headers.host) ? "http" : "https";
    const { contada, chave, desde, registrado, yt, ...mostrar } = agora;
    return json(res, 200, { fila: emOrdem(vals).map(publico), tema: ler(c, {}).tema || ler(ca, {}).tema || "noite", agora: vivo(agora) ? mostrar : {},
      minha_vez: minhaVez(donoDe(req), ler(v, {}), agora), pode_baixar: false,
      endereco: admin && cx.sala ? `${esquema}://${req.headers.host}/celular#${conviteDaSala(cx)}` : "", ...(cx.dono ? { sala: cx.sala } : {}) });
  }
  if (r === "catalogo") {
    const t = Object.assign({}, ...(await redis([["HGETALL", "nd:tons"], ...(cx.emprestado ? [["HGETALL", cx.k("tons")]] : [])])).map(emMapa));
    const etag = `"${(await marca("catalogo.json")).slice(0, 16)}-${crypto.createHash("md5").update(JSON.stringify(t)).digest("hex").slice(0, 10)}"`;
    if ((req.headers["if-none-match"] || "").replace(/^W\//, "") === etag) { res.statusCode = 304; res.setHeader("ETag", etag); res.setHeader("Cache-Control", "private, no-cache"); return res.end(); }
    if (!Object.keys(t).length) return compactado(res, (await texto("catalogo.json"))?.texto || "[]", etag);
    return compactado(res, JSON.stringify((await dados("catalogo.json", [])).map((x) => ({ ...x, tom: ajuste(t, x.id, x.tom) }))), etag);
  }
  if (r === "sugestoes") {
    const [antigo, { mapa = {} }, [n, c]] = await Promise.all([dados("historico.json", {}), dados("tags-nomes.json", {}), redis([["HGETALL", "nd:vezes"], ["HGETALL", "nd:cantadas"]]).then((x) => x.map(emMapa))]);
    const h = {};
    for (const [id, x] of Object.entries(antigo)) h[id] = { ...x };
    for (const [id, v] of Object.entries(n || {})) h[id] = { ...h[id], ...ler(c[id], {}), vezes: (h[id]?.vezes || 0) + Number(v) };
    const top = Object.entries(h).sort((a, b) => b[1].vezes - a[1].vezes || (b[1].ultima || 0) - (a[1].ultima || 0)).slice(0, 50);
    const mais = { nome: "🔥 Mais cantadas", historico: true, musicas: top.map(([id, x]) => ({ titulo: x.titulo || "", artista: x.artista || "", vezes: x.vezes, id })) };
    const cats = new Map(); // tags renomeadas, juntadas ou excluídas no computador (Admin → Tags)
    for (const x of SUGESTOES.categorias) {
      const nome = Object.hasOwn(mapa, x.nome) ? mapa[x.nome] : x.nome;
      if (nome) cats.set(nome, { ...x, nome, musicas: [...(cats.get(nome)?.musicas || []), ...x.musicas] });
    }
    return json(res, 200, { categorias: [mais, ...cats.values()], vezes: Object.fromEntries(Object.entries(h).map(([id, x]) => [id, x.vezes])),
      apelidos: Object.fromEntries(Object.entries(mapa).filter(([, v]) => v).map(([k, v]) => [v, k])) });
  }
  if ((m = /^previa\/([0-9a-f]{12})$/.exec(r))) {
    const [x, l, t] = await Promise.all([musica(m[1]), letraDe(cx, m[1]), lerAjuste(cx, "tons", m[1])]);
    return json(res, 200, { ...l.previa, tom: ajuste({ [x.id]: t }, x.id, x.tom) });
  }
  if ((m = /^letra\/([0-9a-f]{12})$/.exec(r))) return json(res, 200, (await letraDe(cx, m[1])).letra);
  if ((m = /^tom\/([0-9a-f]{12})$/.exec(r))) {
    const [x, t] = await Promise.all([musica(m[1]), lerAjuste(cx, "tons", m[1])]);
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
    const desde = Number(q.get("desde") ?? -1), [n] = await redis([["GET", cx.k("seq")]]), ultimo = Number(n) || 0;
    const lista = desde >= 0 && ultimo > desde ? (await redis([["LRANGE", cx.k("cmd"), "-50", "-1"]]))[0].map((x) => ler(x, null)).filter((c) => c && c.seq > desde).sort((a, b) => a.seq - b.seq) : [];
    // o número sai antes do comando: se a lista ainda não o tem, o palco pergunta de novo a partir do último que recebeu
    return json(res, 200, { ultimo: ultimo > desde && desde >= 0 ? lista.at(-1)?.seq ?? desde : ultimo, lista });
  }
  if (r === "palcos" && cx.dono) { // do admin: o link é o convite do QR code; emprestado: o link abre o palco
    const { por, atual } = await lerSalas();
    return json(res, 200, [...por.values()].map((p) => (p.meu ? { ...p, atual: p === atual, convite: conviteDaSala(p) } : { ...p, token: tokenPalco(p.sala, p.exp, p.nome) })));
  }
  if (r === "palcos/detalhes" && cx.dono) { // um palco valendo ou do histórico; a fila e o que toca, só enquanto vale
    const sala = q.get("sala");
    if (!ehSala(sala)) throw new Erro(400, "palco inválido");
    const [d, p] = await Promise.all([detalhes(sala), acharSala(sala)]);
    if (!p) return json(res, 200, { ...d, fila: null, agora: null });
    const k = p.meu ? (n) => `nd:${n}` : (n) => chaveDe(sala, n);
    const [vals, a] = await redis([["HVALS", k("fila")], ["GET", k("agora")]]), agora = ler(a, {});
    return json(res, 200, { ...d, fila: emOrdem(vals).map(({ nome, titulo, artista, tom, pedido }) => ({ nome, titulo, artista, tom, pedido })),
      agora: d.palco.aoVivo && vivo(agora) && ["palco", "youtube"].includes(agora.tela) // os palcos do admin dividem o "agora": só o que está ligado o mostra
        ? { titulo: agora.titulo, artista: agora.artista, cantor: agora.cantor, tempo: agora.tempo, duracao: agora.duracao, rodando: agora.rodando, tom: agora.tom } : null });
  }
  if (r === "config") return json(res, 200, { ...(await lerConfig(cx)), youtube_api_key: "", permitir_download_youtube: false, senha_admin: true });
  if (r === "fundos" || r === "gravacoes") return json(res, 200, []);
  if (r === "tarefas") return json(res, 200, {});
  if (r === "nota/fila") return json(res, 200, { pausada: false, seg_voz: null, seg_melodia: null, seg_cantar: null });
  throw new Erro(404, "isto só existe no computador do nerdookê");
}

async function post(req, res, r, cx) {
  const admin = cx.opera;
  postSeguro(req);
  estadoLido.delete(cx.k("fila")); // quem mudou algo vê a mudança logo
  if (r === "admin/sair") return json(res, 200, { ok: true }, { "Set-Cookie": cookieSessao(req, "", 0) });
  const d = await corpo(req), dono = donoDe(req);
  let m;
  if (r === "fila/adicionar") {
    const fila = emOrdem((await redis([["HVALS", cx.k("fila")]]))[0]);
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
    await gravar(cx, [["HSET", cx.k("fila"), it.uid, JSON.stringify(it)]]);
    return json(res, 200, { ok: true, item: publico(it), posicao: fila.length + 1 });
  }
  if (r === "fila/remover") {
    const uid = String(d.uid || ""), it = ler((await redis([["HGET", cx.k("fila"), uid]]))[0], null);
    if (it && !admin && (!dono || it.dono !== dono)) throw new Erro(403, "só quem pediu (ou o palco) tira da fila");
    if (it) await redis([["HDEL", cx.k("fila"), uid]]);
    return json(res, 200, { ok: true });
  }
  if (r === "vez/comando") {
    const [a, v] = await redis([["GET", cx.k("agora")], ["GET", cx.k("vez")]]);
    const daVez = ler(v, {});
    if (!minhaVez(dono, daVez, ler(a, {}))) throw new Erro(403, "Só o celular de quem está cantando controla a música.");
    if (!["tom+", "tom-", "letra+", "letra-", "guia", "guia-vol", "terminar"].includes(d.acao)) throw new Erro(400, "comando desconhecido");
    const seq = Number((await gravar(cx, [["INCR", cx.k("seq")]]))[0]);
    await gravar(cx, [["RPUSH", cx.k("cmd"), JSON.stringify({ seq, uid: daVez.uid, acao: d.acao, valor: typeof d.valor === "number" ? numero(d.valor, 0, 100) : null })],
      ["LTRIM", cx.k("cmd"), "-50", "-1"], ...(d.acao === "terminar" ? [["DEL", cx.k("vez")]] : [])]);
    return json(res, 200, { ok: true });
  }

  if (!admin) throw new Erro(403, "isto só pode ser feito pelo admin");
  if (r === "fila/mover") {
    const fila = emOrdem((await redis([["HVALS", cx.k("fila")]]))[0]), i = fila.findIndex((x) => x.uid === d.uid);
    if (i < 0) throw new Erro(404, "item não está na fila");
    const [it] = fila.splice(i, 1);
    const j = Number.isInteger(d.posicao) ? Math.max(0, Math.min(fila.length, d.posicao))
      : d.para === "topo" ? 0 : d.para === "cima" ? Math.max(0, i - 1) : d.para === "fim" ? fila.length : Math.min(fila.length, i + 1);
    const antes = fila[j - 1]?.ordem, depois = fila[j]?.ordem;
    it.ordem = antes == null ? (depois ?? Date.now()) - 1000 : depois == null ? antes + 1000 : (antes + depois) / 2;
    await gravar(cx, [["HSET", cx.k("fila"), it.uid, JSON.stringify(it)]]);
    return json(res, 200, { ok: true });
  }
  if (r === "fila/iniciar") {
    const uid = String(d.uid || ""), it = ler((await redis([["HGET", cx.k("fila"), uid]]))[0], null);
    await redis([["HDEL", cx.k("fila"), uid], it ? ["SET", cx.k("vez"), JSON.stringify({ uid, nome: it.nome, dono: it.dono, musica: it.musica, yt: it.yt?.id }), "EX", "21600"] : ["DEL", cx.k("vez")]]);
    return json(res, 200, { ok: true, item: it && publico(it) });
  }
  if (r === "agora") {
    const antes = ler((await redis([["GET", cx.k("agora")]]))[0], {});
    if (!["palco", "youtube"].includes(d.tela) && ["palco", "youtube"].includes(antes.tela) && d.janela !== antes.janela && Date.now() / 1000 - antes.visto < 15) return json(res, 200, { ok: true });
    const a = Object.fromEntries(["musica", "titulo", "artista", "cantor", "tempo", "duracao", "rodando", "tom", "sinc", "nota", "tela", "guia", "guia_vol", "guia_ok", "volume", "janela", "tamanho_letra", "yt"]
      .map((k) => [k, typeof d[k] === "string" ? limpo(d[k], 200) : ["number", "boolean"].includes(typeof d[k]) ? d[k] : null]));
    a.visto = Date.now() / 1000;
    // conta uma vez a cada vez que alguém canta, depois de 30 s (no vídeo do YouTube, 30 s com ele aberto)
    const doCatalogo = a.tela === "palco" && /^[0-9a-f]{12}$/.test(a.musica || "");
    a.chave = doCatalogo ? a.musica : a.tela === "youtube" && ehVideo(a.yt) ? a.yt : null;
    a.desde = a.chave && antes.chave === a.chave ? antes.desde : a.visto;
    const cmds = [], cantou = Boolean(a.chave) && (doCatalogo ? a.tempo >= 30 : a.visto - a.desde >= 30), nova = cantou && antes.contada !== a.chave;
    const x = nova && doCatalogo && await musica(a.musica).catch(() => null); // o nome vem do catálogo, não de quem pede
    if (x) cmds.push(["HINCRBY", "nd:vezes", x.id, "1"], ["HSET", "nd:cantadas", x.id, JSON.stringify({ titulo: x.titulo, artista: x.artista, ultima: a.visto })]);
    a.contada = cantou ? a.chave : null;
    // histórico do Admin → Palcos: o palco dá sinal uma vez por minuto, e cada música entra com o título, sem o nome de quem cantou
    const sinal = a.visto - (antes.registrado || 0) >= 60;
    a.registrado = sinal ? a.visto : antes.registrado;
    const hist = cx.sala; // sem sala (palco finalizado com uma música ainda tocando), não há histórico
    await Promise.all([redis([["SET", cx.k("agora"), JSON.stringify(a), "EX", "120"], ...cmds]),
      hist && sinal && registrarPalco(cx.sala, { nome: cx.nome || "Palco do admin", tipo: cx.emprestado ? "emprestado" : "admin", exp: cx.exp }),
      hist && sinal && palcoVivo(cx.sala, true),
      hist && nova && registrarMusica(cx.sala, a.chave, [limpo(a.titulo, 80), limpo(a.artista, 40)].filter(Boolean).join(" · "))]);
    // o login vale 24 h e se renova enquanto uma música toca, para a festa não parar no meio (até 2 dias depois da senha).
    // Uma música pausada ou um vídeo esquecido aberto não renovam
    const s = cx.dono && (a.tela === "palco" ? a.rodando === true : a.tela === "youtube" && a.visto - a.desde < 900) && sessao(req);
    return json(res, 200, { ok: true }, s && s.x - Date.now() < DIA / 2 && s.i + 2 * DIA > s.x + 6e4 ? { "Set-Cookie": cookieSessao(req, criarSessao(s.i)) } : {});
  }
  if ((m = /^tom\/([0-9a-f]{12})$/.exec(r))) {
    const x = await musica(m[1]), v = numero(d.tom, -12, 12);
    await gravar(cx, [v === x.tom && cx.dono ? ["HDEL", cx.k("tons"), x.id] : ["HSET", cx.k("tons"), x.id, JSON.stringify({ v, base: x.tom })]]);
    return json(res, 200, { ok: true, tom: v });
  }
  if ((m = /^letra\/([0-9a-f]{12})$/.exec(r))) {
    if ("offset" in d) {
      const base = Number((await arquivo(m[1], "letra").then(lerJSON)).letra.offset || 0), v = Math.max(-600, Math.min(600, Number(d.offset) || 0));
      await gravar(cx, [v === base && cx.dono ? ["HDEL", cx.k("sinc"), m[1]] : ["HSET", cx.k("sinc"), m[1], JSON.stringify({ v, base })]]);
    } else if (d.dueto && typeof d.dueto === "object") {
      await gravar(cx, [["HSET", cx.k("dueto"), (await musica(m[1])).id, JSON.stringify(Object.fromEntries(Object.entries(d.dueto).filter(([k, v]) => /^\d{1,4}$/.test(k) && [1, 2, 3].includes(v))))]]);
    } else throw new Erro(403, "A letra é corrigida no computador do nerdookê.");
    return json(res, 200, (await letraDe(cx, m[1])).letra);
  }
  if (r === "config") {
    const c = cx.emprestado ? ler((await redis([["GET", cx.k("config")]]))[0], {}) : await lerConfig(cx);
    for (const k of ["nota_ativa", "voz_guia", "qr_mostrar", "mascote_estilo"]) if (k in d) c[k] = Boolean(d[k]);
    for (const [k, a, b] of [["volume_guia", 0, 100], ["qr_tamanho", 60, 320], ["atraso_som", -1000, 1500], ["tamanho_letra", 60, 200]]) if (k in d) c[k] = numero(d[k], a, b);
    if (["sup-esq", "sup-dir", "inf-esq", "inf-dir"].includes(d.qr_canto)) c.qr_canto = d.qr_canto;
    if (["noite", "tropical", "ambar"].includes(d.tema)) c.tema = d.tema;
    if (Array.isArray(d.mascote_desligados)) c.mascote_desligados = d.mascote_desligados.slice(0, 50).map((x) => String(x).slice(0, 30));
    await gravar(cx, [["SET", cx.k("config"), JSON.stringify(c)]]);
    return json(res, 200, { ok: true });
  }
  if (cx.dono && r === "palcos/abrir") { // o admin abriu o palco: link novo, de 24 horas
    const p = { sala: novaSala(), nome: "Palco do admin", exp: Date.now() + DIA, criado: Date.now(), meu: true };
    await guardarSala(p);
    return json(res, 200, { sala: p.sala, exp: p.exp });
  }
  if (cx.dono && r === "palcos/finalizar") { // um palco (sala) ou todos os do admin (todos)
    salasLidas = null;
    const { por } = await lerSalas(), meus = [...por.values()].filter((x) => x.meu);
    const fim = d.todos === true ? meus : [por.get(String(d.sala || ""))].filter(Boolean);
    if (!fim.length && ehSala(d.sala)) { // está só no histórico (é do antigo compacto, que já não abre): fica como encerrado
      await registrarPalco(d.sala, { nome: "", tipo: "admin", exp: Date.now() - 1, fim: Date.now() }); // nome e tipo guardados antes não mudam
      return json(res, 200, { ok: true });
    }
    if (!fim.length) throw new Erro(404, "Este palco já venceu ou foi finalizado.");
    const zera = meus.length && meus.every((x) => fim.includes(x)); // acabou o último do admin: a fila dele também
    await redis([...fim.flatMap((p) => [["HDEL", "nd:palcos", p.sala], ...(p.meu ? [] : POR_SALA.map((n) => ["DEL", chaveDe(p.sala, n)]))]),
      ...(zera ? [["DEL", "nd:fila"], ["DEL", "nd:vez"]] : [])]);
    await Promise.all(fim.map((p) => registrarPalco(p.sala, { nome: p.nome, tipo: p.meu ? "admin" : "emprestado", exp: Date.now() - 1, fim: Date.now() })));
    salasLidas = null;
    return json(res, 200, { ok: true });
  }
  if (cx.dono && r === "palcos/estender") { // mais prazo para um palco temporário: o link, o QR code e a fila continuam os mesmos
    if (!DIAS_PALCO.includes(d.dias)) throw new Erro(400, "prazo inválido");
    salasLidas = null;
    const p = (await lerSalas()).por.get(String(d.sala || ""));
    if (!p) throw new Erro(404, "Este palco já venceu ou foi finalizado. Crie um novo.");
    if (p.meu) throw new Erro(400, "Só dá para estender um palco temporário.");
    const exp = p.exp + d.dias * DIA;
    if (exp > Date.now() + MAX_PRAZO) throw new Erro(400, "Um palco temporário pode valer no máximo 30 dias a partir de hoje.");
    const seg = String(Math.ceil((exp - Date.now() + DIA) / 1000)); // a fila e os ajustes guardados duram junto
    await redis([["HSET", "nd:palcos", p.sala, JSON.stringify({ ...p, exp })], ...POR_SALA.filter((n) => n !== "agora" && n !== "vez").map((n) => ["EXPIRE", chaveDe(p.sala, n), seg])]);
    await registrarPrazo(p.sala, exp);
    salasLidas = null;
    return json(res, 200, { ok: true, exp });
  }
  if (cx.dono && r === "historico/apagar") {
    if (d.todos !== true && !ehSala(d.sala)) throw new Erro(400, "palco inválido");
    await apagarHistorico(d.todos === true ? null : d.sala);
    return json(res, 200, { ok: true });
  }
  if (cx.dono && r === "emprestados") {
    const nome = limpo(d.nome, 60);
    if (!nome) throw new Erro(400, "Dê um nome ao palco (ex.: Aniversário da Ana).");
    if (!DIAS_PALCO.includes(d.dias)) throw new Erro(400, "validade inválida");
    salasLidas = null;
    if ([...(await lerSalas()).por.values()].filter((x) => !x.meu).length >= 20) throw new Erro(429, "Já há 20 palcos emprestados valendo. Finalize um deles antes.");
    const p = linkPalco(nome, d.dias);
    await guardarSala({ sala: p.sala, nome: p.nome, exp: p.exp, criado: Date.now() });
    return json(res, 200, p);
  }
  throw new Erro(404, "isto só pode ser feito no computador do nerdookê");
}

export default rota(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const r = (u.searchParams.get("rota") || u.pathname.replace(/^\/(api|static)\//, "")).replace(/^\/+|\/+$/g, "");
  if (r === "admin/eu") {
    const c = temRegistro() ? await quemPede(req, r).catch((e) => { if (e.status === 401) return null; throw e; }) : null;
    return json(res, 200, { local: false, admin: req.headers["x-palco"] ? false : ehAdmin(req), senha: true, web: true, palco: c?.emprestado && c.opera ? { nome: c.nome, exp: c.exp, resta: c.exp - Date.now() } : null });
  }
  if (r === "saude") { // aberto a todos: só diz se as ligações funcionam (para conferir depois de trocar uma chave)
    const ok = (p) => p.then(Boolean, (e) => { console.error("saude:", e.message); return false; });
    return json(res, 200, { drive: temDrive() && await ok(marca("catalogo.json")), banco: temRegistro() && await ok(lerSalas()), drive_vence: venceEm() });
  }
  if (!temRegistro()) throw new Erro(503, "Falta ligar o Upstash ao projeto na Vercel.");
  const cx = await quemPede(req, r);
  if (!cx) throw new Erro(401, "Leia o QR code da TV de novo: este convite não vale mais.");
  if (!temDrive()) throw new Erro(503, "Falta a chave DRIVE_CHAVES nas variáveis da Vercel.");
  if (req.method === "GET") return get(req, res, r, u.searchParams, cx);
  try { return await post(req, res, r, cx); } finally { estadoLido.delete(cx.k("fila")); }
});
