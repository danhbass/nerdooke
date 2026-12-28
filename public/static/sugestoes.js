// Sugestões da tela Buscar, usado pelo computador (app.js) e pelo celular (celular.js):
// junta cada tag com o catálogo e ordena (A–Z ou mais cantadas).
const norm = (s) => (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const limpa = (s) => norm(s).replace(/\(.*?\)|\[.*?\]/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const chaveAZ = (x) => norm(x.titulo).trim();
const inicial = (k) => (/^[a-z]/.test(k) ? k[0].toUpperCase() : "#");

// Devolve a função que acha a sugestão no catálogo: pelo id (Todas, Mais cantadas) ou pelo título + artista
export function procurador(catalogo) {
  const porId = new Map(), porTitulo = new Map();
  for (const m of catalogo) {
    porId.set(m.id, m);
    const t = limpa(m.titulo);
    if (!porTitulo.has(t)) porTitulo.set(t, []);
    porTitulo.get(t).push({ m, artista: limpa(m.artista) });
  }
  return (x) => {
    if (x.id && porId.has(x.id)) return porId.get(x.id);
    const a = limpa(x.artista).split(" ")[0];
    return (porTitulo.get(limpa(x.titulo)) || []).find((c) => c.artista.includes(a))?.m || null;
  };
}

// As categorias da tela: as do ranking, 🎵 Todas (o catálogo inteiro) e as tags criadas no Admin que não estão no ranking
export function comTodas(d, catalogo) {
  const c = d.categorias.filter((x) => !x.todas && !x.criada);
  const nomes = new Set(c.map((x) => x.nome));
  const criadas = [...new Set(catalogo.flatMap((m) => m.tags))].filter((t) => !nomes.has(t) && !/^(🎤|🔎)/u.test(t));
  c.splice(1, 0, { nome: "🎵 Todas", todas: true, musicas: [] });
  c.push(...criadas.sort((a, b) => a.localeCompare(b, "pt-BR")).map((nome) => ({ nome, criada: true, musicas: [] })));
  return { ...d, categorias: c };
}

// Escolha de ordem, guardada no aparelho. "Todas" tem a sua (começa em A–Z); as outras tags começam nas mais cantadas.
const chaveOrdem = (cat) => (cat.todas ? "sugOrdemTodas" : "sugOrdem");
export function ordemDe(cat) {
  const v = localStorage.getItem(chaveOrdem(cat));
  return v === "az" || v === "mais" ? v : cat.todas ? "az" : "mais";
}
export const guardarOrdem = (cat, ordem) => localStorage.setItem(chaveOrdem(cat), ordem);

// {baixadas, novas} da tag, já em ordem. "mais": as mais cantadas aqui e, no empate, a posição no ranking do estilo.
export function montarLista(categorias, cat, catalogo, vezes, ordem) {
  const achar = procurador(catalogo);
  const baixadas = [], novas = [];
  if (cat.todas) {
    const posicao = new Map(); // melhor posição da música em qualquer ranking
    if (ordem === "mais") {
      for (const c of categorias) {
        if (c.todas || c.historico) continue;
        c.musicas.forEach((x, i) => { const m = achar(x); if (m) posicao.set(m.id, Math.min(i, posicao.get(m.id) ?? Infinity)); });
      }
    }
    for (const m of catalogo) baixadas.push({ titulo: m.titulo, artista: m.artista, id: m.id, pos: posicao.get(m.id) ?? 1e9 });
  } else {
    const ja = new Set();
    cat.musicas.forEach((x, pos) => {
      const m = achar(x);
      if (m) ja.add(m.id);
      if (m && !cat.historico && m.tag_fora === cat.nome) return; // o Admin tirou esta tag da música
      (m ? baixadas : novas).push({ ...x, id: m ? m.id : x.id, pos });
    });
    // baixadas deste estilo que não estão no ranking (vieram pela importação ou ganharam a tag no Admin)
    if (!cat.historico) {
      for (const m of catalogo) if (m.tags.includes(cat.nome) && !ja.has(m.id)) baixadas.push({ titulo: m.titulo, artista: m.artista, id: m.id, pos: 1e9 });
    }
  }
  for (const x of [...baixadas, ...novas]) { x.k = chaveAZ(x); x.inicial = inicial(x.k); x.n = vezes?.[x.id] || x.vezes || 0; }
  const az = (a, b) => (a.inicial === "#") - (b.inicial === "#") || a.k.localeCompare(b.k);
  const comparar = ordem === "az" ? az : (a, b) => b.n - a.n || a.pos - b.pos || az(a, b);
  return { baixadas: baixadas.sort(comparar), novas: novas.sort(comparar) };
}
