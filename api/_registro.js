// Histórico de palcos e estatísticas das músicas, guardados no Upstash Redis (grátis, ligado pela Vercel).
// Sem as variáveis do Upstash, nada é guardado e o resto do nerdookê funciona igual.
// Chaves (todas vencem em 400 dias sem uso):
//   nk:palcos        ZSET  sala → quando foi criado (ms)
//   nk:p:<sala>      HASH  nome, tipo (admin | emprestado), criado, exp, aberto, visto, musicas
//   nk:t:<sala>      LIST  últimas 500 músicas tocadas: {i: vídeo, t: título, q: quando}
//   nk:m:<sala>      ZSET  vídeo → vezes tocado naquele palco
//   nk:musicas       ZSET  vídeo → vezes tocado em todos os palcos
//   nk:titulos       HASH  vídeo → título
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
  return (await r.json()).map((x) => x.result);
}
// o registro nunca derruba o palco: se o Upstash falhar, só fica sem guardar
export const semFalhar = (p) => p.catch((e) => console.error("registro:", e.message));

export function registrarPalco(sala, { nome, tipo, exp }) {
  const k = `nk:p:${sala}`, agora = Date.now();
  return semFalhar(redis([
    ["HSETNX", k, "criado", agora], ["HSETNX", k, "nome", nome || ""], ["HSETNX", k, "tipo", tipo],
    ["HSET", k, "exp", exp ?? ""], ["ZADD", "nk:palcos", "NX", agora, sala], ["EXPIRE", k, VIDA], ["EXPIRE", "nk:palcos", VIDA],
  ]));
}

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
    ["ZINCRBY", `nk:m:${sala}`, 1, id], ["ZINCRBY", "nk:musicas", 1, id], ["HSET", "nk:titulos", id, t],
    ["HINCRBY", `nk:p:${sala}`, "musicas", 1], ["HSET", `nk:p:${sala}`, "visto", agora, "ultima", t],
    ...[`nk:t:${sala}`, `nk:m:${sala}`, "nk:musicas", "nk:titulos", `nk:p:${sala}`].map((k) => ["EXPIRE", k, VIDA]),
  ]));
}

// "Finalizar" num palco do compacto: o link dele é só assinado (não dá para apagar), então fica anotado aqui que não vale mais
export const finalizarCompacto = (sala) => redis([["SET", `nk:fim:${sala}`, "1", "EX", VIDA]]);
export async function finalizada(sala) {
  return Boolean(sala && ((await semFalhar(redis([["GET", `nk:fim:${sala}`]]))) || [])[0]);
}

// apaga o histórico de um palco, ou de todos (com as mais tocadas). Não mexe em palcos abertos: eles voltam a aparecer sozinhos.
export async function apagarHistorico(sala) {
  const deles = (s) => ["DEL", `nk:p:${s}`, `nk:t:${s}`, `nk:m:${s}`];
  if (sala) return redis([deles(sala), ["ZREM", "nk:palcos", sala]]);
  const salas = (await redis([["ZREVRANGE", "nk:palcos", 0, -1]]))[0] || [];
  return redis([...salas.map(deles), ["DEL", "nk:palcos", "nk:musicas", "nk:titulos"]]);
}

const pares = (lista) => { const o = []; for (let i = 0; i < (lista || []).length; i += 2) o.push([lista[i], Number(lista[i + 1])]); return o; };
const hash = (lista) => { const o = {}; for (let i = 0; i < (lista || []).length; i += 2) o[lista[i]] = lista[i + 1]; return o; };

// visão geral para o admin: últimos palcos (com o top 5 de cada) e as mais tocadas de todos
export async function resumo() {
  const [salas, top, total] = await redis([["ZREVRANGE", "nk:palcos", 0, 59], ["ZREVRANGE", "nk:musicas", 0, 19, "WITHSCORES"],
    ["ZCARD", "nk:musicas"]]);
  const lista = salas || [];
  const res = await redis(lista.flatMap((s) => [["HGETALL", `nk:p:${s}`], ["ZREVRANGE", `nk:m:${s}`, 0, 4, "WITHSCORES"]]));
  const tops = pares(top);
  const ids = [...new Set([...tops.map(([i]) => i), ...lista.flatMap((_, n) => pares(res[n * 2 + 1]).map(([i]) => i))])];
  const titulos = ids.length ? (await redis([["HMGET", "nk:titulos", ...ids]]))[0] : [];
  const tit = Object.fromEntries(ids.map((i, n) => [i, titulos[n] || i]));
  const agora = Date.now();
  return {
    palcos: lista.map((s, n) => {
      const h = hash(res[n * 2]);
      const visto = Number(h.visto || 0);
      return { sala: s, nome: h.nome || "", tipo: h.tipo || "?", criado: Number(h.criado || 0), exp: Number(h.exp || 0) || null,
        aberto: Number(h.aberto || 0) || null, visto: visto || null, aoVivo: agora - visto < 3 * 60e3,
        vencido: Boolean(Number(h.exp) && Number(h.exp) < agora), musicas: Number(h.musicas || 0), ultima: h.ultima || "",
        top: pares(res[n * 2 + 1]).map(([i, v]) => ({ id: i, t: tit[i], n: v })) };
    }),
    top: tops.map(([i, v]) => ({ id: i, t: tit[i], n: v })), diferentes: Number(total || 0),
  };
}

export async function tocadas(sala) {
  const [l] = await redis([["LRANGE", `nk:t:${sala}`, 0, 499]]);
  return (l || []).map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
}
