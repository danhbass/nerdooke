// Histórico de palcos e estatísticas das músicas, guardados no Upstash Redis (grátis, ligado pela Vercel).
// Sem as variáveis do Upstash, nada é guardado e o resto do nerdookê funciona igual.
// Chaves (todas vencem em 400 dias sem uso):
//   nk:palcos        ZSET  sala → quando foi criado (ms)
//   nk:p:<sala>      HASH  nome, tipo (admin | emprestado), criado, exp, ate (validade ao criar), fim (finalizado pelo admin), estendido (vezes), aberto, visto, musicas
//   nk:t:<sala>      LIST  últimas 500 músicas tocadas: {i: vídeo, t: título, q: quando}
const URL_ = () => (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/$/, "");
const TOKEN = () => process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
export const temRegistro = () => Boolean(URL_() && TOKEN());
const VIDA = String(400 * 86400);

// vários comandos numa ida só: [["HSET", ...], ["ZADD", ...]] → [resultado, ...]
export async function redis(cmds) {
  if (!temRegistro() || !cmds.length) return [];
  const r = await fetch(URL_() + "/pipeline", {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN()}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmds.map((c) => c.map(String))), signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`Upstash respondeu ${r.status}`);
  const d = await r.json(), erro = d.find((x) => x.error);
  if (erro) throw new Error("Upstash: " + erro.error);
  return d.map((x) => x.result);
}
// o registro nunca derruba o palco: se o Upstash falhar, só fica sem guardar
export const semFalhar = (p) => p.catch((e) => console.error("registro:", e.message));

export function registrarPalco(sala, { nome, tipo, exp, fim }) {
  const k = `nk:p:${sala}`, agora = Date.now();
  return semFalhar(redis([
    ["HSETNX", k, "criado", agora], ["HSETNX", k, "nome", nome || ""], ["HSETNX", k, "tipo", tipo],
    ["HSET", k, "exp", exp ?? ""], fim ? ["HSET", k, "fim", fim] : ["HSETNX", k, "ate", exp ?? ""], ["ZADD", "nk:palcos", "NX", agora, sala], ["EXPIRE", k, VIDA], ["EXPIRE", "nk:palcos", VIDA],
  ]));
}

export const registrarPrazo = (sala, exp) => semFalhar(redis([["HSET", `nk:p:${sala}`, "exp", exp, "ate", exp], ["HINCRBY", `nk:p:${sala}`, "estendido", 1]]));

export function palcoVivo(sala, primeiraVez = false) {
  const k = `nk:p:${sala}`, agora = Date.now();
  const cmds = [["HSET", k, "visto", agora], ["EXPIRE", k, VIDA]];
  if (primeiraVez) cmds.push(["HSETNX", k, "aberto", agora]);
  return semFalhar(redis(cmds));
}

export function registrarMusica(sala, id, titulo) {
  const t = String(titulo || "").slice(0, 120), agora = Date.now();
  return semFalhar(redis([
    ["LPUSH", `nk:t:${sala}`, JSON.stringify({ i: id, t, q: agora })], ["LTRIM", `nk:t:${sala}`, 0, 499],
    ["HINCRBY", `nk:p:${sala}`, "musicas", 1], ["HSET", `nk:p:${sala}`, "visto", agora],
    ...[`nk:t:${sala}`, `nk:p:${sala}`].map((k) => ["EXPIRE", k, VIDA]),
  ]));
}

// apaga o histórico de um palco, ou de todos (nk:m, nk:musicas e nk:titulos são da versão antiga). Não mexe em palcos abertos: eles voltam a aparecer sozinhos.
export async function apagarHistorico(sala) {
  const deles = (s) => ["DEL", `nk:p:${s}`, `nk:t:${s}`, `nk:m:${s}`];
  if (sala) return redis([deles(sala), ["ZREM", "nk:palcos", sala]]);
  const salas = (await redis([["ZREVRANGE", "nk:palcos", 0, -1]]))[0] || [];
  return redis([...salas.map(deles), ["DEL", "nk:palcos", "nk:musicas", "nk:titulos"]]);
}

const hash = (lista) => { const o = {}; for (let i = 0; i < (lista || []).length; i += 2) o[lista[i]] = lista[i + 1]; return o; };

const doPalco = (sala, lista, agora = Date.now()) => {
  const h = hash(lista), n = (k) => Number(h[k] || 0) || null, visto = n("visto"), exp = n("exp");
  return { sala, nome: h.nome || "", tipo: h.tipo || "?", criado: n("criado") || 0, exp, ate: n("ate"), fim: n("fim"), estendido: n("estendido") || 0, aberto: n("aberto"), visto,
    aoVivo: agora - (visto || 0) < 3 * 60e3, vencido: Boolean(exp && exp < agora), musicas: n("musicas") || 0 };
};

// os últimos 60 palcos, para o admin
export async function resumo() {
  const salas = (await redis([["ZREVRANGE", "nk:palcos", 0, 59]]))[0] || [];
  const res = await redis(salas.map((s) => ["HGETALL", `nk:p:${s}`]));
  return { palcos: salas.map((s, n) => doPalco(s, res[n])) };
}

// um palco só: os dados dele e o que tocou, da última para a primeira
export async function detalhes(sala) {
  const [h, l] = await redis([["HGETALL", `nk:p:${sala}`], ["LRANGE", `nk:t:${sala}`, 0, 499]]);
  return { palco: doPalco(sala, h), tocadas: (l || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean) };
}
