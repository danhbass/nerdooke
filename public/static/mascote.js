// O mascote (os óculos do nerdookê) vestido conforme o estilo da música.
// Cada visual: atras/frente (desenho), olhos e jeito de se mexer. Na mão é sempre o microfone.
const p = (d, cor, mais = "") => `<path d="${d}" fill="${cor}" ${mais}/>`;
const traco = (d, cor, larg, mais = "") => `<path d="${d}" fill="none" stroke="${cor}" stroke-width="${larg}" stroke-linecap="round" stroke-linejoin="round" ${mais}/>`;
const bola = (x, y, r, cor, mais = "") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${cor}" ${mais}/>`;
const estrela = (x, y, e, cor) => p("M0-10 2.8-3.4 10-3 4.4 1.6 6.3 8.7 0 4.7-6.3 8.7-4.4 1.6-10-3-2.8-3.4Z", cor, `transform="translate(${x} ${y}) scale(${e})"`);
const coracao = (x, y, e, cor) => p("M0 9C-14-1-10-12-4-11-1-10.5 0-8 0-7 0-8 1-10.5 4-11 10-12 14-1 0 9Z", cor, `transform="translate(${x} ${y}) scale(${e})"`);

const vaqueiro = (cor, faixa) => p("M34-6C38-42 52-46 62-38 69-33 76-33 83-38 93-46 107-42 111-6Z", cor) + p("M35-12Q72 0 110-12L111-4Q72 9 34-4Z", faixa)
  + p("M-8-16C6 6 36 2 72 4 109 2 139 6 153-16 150 12 112 16 72 16 33 16-5 12-8-16Z", cor, 'stroke="#0005" stroke-width="1.5"');
const bone = p("M22 6C22-42 123-42 123 6Z", "#1f6feb") + p("M22 6C22-42 60-37 72-31V6Z", "#1a5fcb") + bola(72, -31, 4, "#fff") + p("M22 0H123V8H22Z", "#0f3f8c")
  + p("M20 2C-4 0-22 8-24 18-8 12 8 12 30 10Z", "#0f3f8c") + `<text x="76" y="-6" font-size="22" font-weight="900" fill="#fff" text-anchor="middle" font-family="sans-serif">N</text>`;

export const VISUAIS = {
  padrao: { nome: "Clássicos e duetos", desc: "o mascote de sempre", estilos: ["Clássicos do karaokê", "Duetos"], jeito: "balanca" },
  sertanejo: { nome: "Sertanejo", desc: "chapéu de vaqueiro", frente: vaqueiro("#a9713c", "#4a2b14"), jeito: "balanca" },
  piseiro: { nome: "Piseiro", desc: "chapéu preto e óculos escuros, pisando forte", frente: vaqueiro("#2b2b36", "#e8b931"), olhos: "escuros", jeito: "pula" },
  forro: { nome: "Forró", desc: "chapéu de couro com estrelas",
    frente: p("M6 8C8-50 137-50 139 8 118-12 96-14 72-14 49-14 27-12 6 8Z", "#9a5a2a", 'stroke="#5d3214" stroke-width="2.5"') + traco("M16-2C34-20 110-20 129-2", "#f1d3a0", 2.5, 'stroke-dasharray="1 6"') + estrela(72, -25, 1, "#ffe08a") + estrela(42, -20, 0.65, "#ffe08a") + estrela(103, -20, 0.65, "#ffe08a"), jeito: "danca" },
  vanera: { nome: "Vanera", desc: "chapéu gaúcho e lenço vermelho",
    frente: p("M38-4C38-32 42-34 72-34 103-34 107-32 107-4Z", "#22222b") + p("M38-10H107V-3H38Z", "#c8202f") + p("M0 0C20-9 125-9 145 0 128 12 17 12 0 0Z", "#22222b", 'stroke="#555" stroke-width="1.5"'),
    atras: p("M40 98Q72 118 105 98L98 112Q72 124 47 112Z", "#d81e32") + p("M66 112 54 132 72 124 90 132 79 112Z", "#b3172a"), jeito: "danca" },
  samba: { nome: "Samba e pagode", desc: "chapéu de malandro",
    frente: `<g transform="rotate(-9 72 0)">${p("M36-4C36-36 46-40 72-33 99-40 109-36 109-4Z", "#f7f3e8")}${p("M36-13H109V-3H36Z", "#c8202f")}${p("M12 0C30-9 115-9 133 0 118 10 27 10 12 0Z", "#f7f3e8", 'stroke="#0004" stroke-width="1.5"')}</g>`, jeito: "danca" },
  axe: { nome: "Axé", desc: "faixa e fitinhas coloridas, pulando",
    frente: p("M10 12Q72-24 135 12L133 2Q72-36 12 2Z", "#ff8a00") + estrela(72, -13, 0.9, "#fff") + traco("M12 6Q-6 22 0 44", "#25b36a", 5, 'class="v-fita"') + traco("M12 6Q-14 14-14 34", "#ffd23f", 5, 'class="v-fita"') + traco("M133 6Q151 22 146 44", "#ff3d7f", 5, 'class="v-fita"') + traco("M133 6Q158 14 160 34", "#3aa0ff", 5, 'class="v-fita"'), jeito: "pula" },
  rock: { nome: "Rock", desc: "cabelo arrepiado e óculos escuros (também nos Mamonas)", estilos: ["Rock nacional", "Rock internacional", "Pop rock nacional", "Pop rock internacional", "Mamonas Assassinas"],
    atras: p("M8 30-6 6 10 8 2-20 24-8 26-40 46-18 58-50 72-24 90-50 98-18 120-40 121-8 144-20 135 8 152 6 137 30Z", "#5b2bb8", 'stroke="#8f5cff" stroke-width="3" stroke-linejoin="round"'), olhos: "escuros", jeito: "bate" },
  funk: { nome: "Funk", desc: "boné de lado, óculos espelhados e corrente", frente: bone, olhos: "espelho",
    atras: traco("M36 76Q40 124 72 126 105 124 109 76", "#ffce2e", 5, 'stroke-dasharray="1 7.5"') + bola(72, 125, 9, "#ffce2e", 'stroke="#a87b00" stroke-width="2"') + `<text x="72" y="130" font-size="13" font-weight="900" fill="#7a5600" text-anchor="middle" font-family="sans-serif">$</text>`, jeito: "danca" },
  reggae: { nome: "Reggae", desc: "touca colorida, tranças e olhar relaxado",
    atras: [2, 12, 133, 143].map((x, i) => traco(`M${x} 14Q${x + (i < 2 ? -9 : 9)} 50 ${x + (i < 2 ? -2 : 2)} 82`, "#3a2418", 8)).join(""),
    frente: p("M10 10C2-56 143-56 135 10Z", "#1f9d4d") + p("M7-10C12-22 133-22 138-10L137 0H8Z", "#ffd23f") + p("M8-1Q72-14 137-1L135 12Q72-1 10 12Z", "#d7263d"), olhos: "sono", jeito: "lento" },
  romantico: { nome: "Românticas e baladas", desc: "corações nos olhos", estilos: ["Baladas", "Romântico nacional", "Romântico internacional"],
    frente: `<g class="v-sobe">${coracao(8, -14, 0.8, "#ff5d73")}</g><g class="v-sobe" style="animation-delay:-1.1s">${coracao(140, -18, 1, "#ff8095")}</g><g class="v-sobe" style="animation-delay:-1.9s">${coracao(74, -26, 0.65, "#ff5d73")}</g>`, olhos: "coracao", jeito: "lento" },
  brega: { nome: "Brega e arrocha", desc: "topete, bigode e gravata brilhante",
    atras: p("M12 26C2-14 28-36 70-32 118-44 150-14 134 26 122 4 92-4 66 0 38 0 20 8 12 26Z", "#2a1a12"),
    frente: p("M46 80Q58 68 72 77 87 68 99 80 86 84 72 80 58 84 46 80Z", "#2a1a12") + p("M72 114 50 103V127ZM72 114 95 103V127Z", "#d9349a", 'stroke="#ffb3e0" stroke-width="2"') + bola(72, 115, 5.5, "#ffb3e0"), jeito: "lento", bocaBaixa: true },
  jovem: { nome: "Jovem guarda", desc: "topete e gola alta dos anos 60",
    atras: p("M12 30C0 0 10-24 34-30 60-54 122-50 126-22 146-16 146 12 134 30 130 8 118 0 100 0 60 4 26-4 12 30Z", "#14151f", 'stroke="#454866" stroke-width="2.5"') + traco("M44-22Q80-42 112-24", "#454866", 3), jeito: "danca",
    frente: p("M44 108 72 118 101 108 106 126 84 132 72 120 60 132 39 126Z", "#f4f4f4", 'stroke="#8a90ad" stroke-width="1.5"') },
  mpb: { nome: "MPB", desc: "boina e olhos fechados, sentindo a música",
    frente: `<g transform="rotate(-8 72 0)">${p("M10 2C2-28 50-42 84-34 128-32 146-14 134 4 96-8 48-8 10 2Z", "#345c7c", 'stroke="#1f3b52" stroke-width="2"')}${bola(80, -36, 4, "#1f3b52")}</g>`, olhos: "fechados", jeito: "lento" },
  bossa: { nome: "Bossa nova", desc: "chapéu de palha e óculos de sol à beira-mar",
    atras: `<g opacity=".95">${traco("M-14 110Q-4 101 6 110T26 110 46 110 66 110 86 110 106 110", "#38a9d8", 5)}${traco("M-10 121Q0 112 10 121T30 121 50 121 70 121 90 121 110 121", "#7fd3f0", 4)}</g>`,
    frente: p("M36-2C36-32 44-36 72-36 101-36 109-32 109-2Z", "#ecd9a0") + p("M36-12H109V-2H36Z", "#1b1b22") + p("M6 2C24-8 121-8 139 2 122 12 23 12 6 2Z", "#ecd9a0", 'stroke="#b99b52" stroke-width="1.5"'), olhos: "escuros", jeito: "lento" },
  gospel: { nome: "Gospel", desc: "olhos fechados e uma luz suave",
    atras: `<g class="v-luz">${Array.from({ length: 12 }, (_, i) => `<g transform="translate(72 40) rotate(${i * 30})">${traco("M0-76V-94", "#ffe9a8", 6)}</g>`).join("")}</g>`, olhos: "fechados", jeito: "lento" },
  pop: { nome: "Pop", desc: "estrelas nos olhos e muito brilho", estilos: ["Pop nacional", "Pop internacional", "Sandy e Junior", "Mar Aberto"],
    frente: [[-2, -8, 0.8, "#ff5ac8"], [72, -20, 1.1, "#fff"], [146, -10, 0.9, "#5ad1ff"], [152, 60, 0.6, "#ffe08a"], [-6, 70, 0.6, "#c58bff"]].map(([x, y, e, c], i) => `<g class="v-pisca" style="animation-delay:-${i * 0.3}s">${estrela(x, y, e, c)}</g>`).join(""), olhos: "estrela", jeito: "pula" },
  infantil: { nome: "Infantil", desc: "boné de hélice colorido",
    frente: p("M22 6C22-34 48-34 48-34L50 2Z", "#ff5d73") + p("M47-1C40-38 72-42 72-42V-3Z", "#ffd23f") + p("M72-3V-42S105-38 98-1Z", "#3aa0ff") + p("M95 2 97-34S123-34 123 6Z", "#25b36a") + p("M22 6C22-42 123-42 123 6Q72-10 22 6Z", "none") + traco("M72-40V-46", "#888", 4) + `<g class="v-helice"><ellipse cx="56" cy="-48" rx="16" ry="4.5" fill="#ff8a00"/><ellipse cx="88" cy="-48" rx="16" ry="4.5" fill="#ff8a00"/>${bola(72, -48, 4.5, "#fff")}</g>`, jeito: "pula" },
  espanhol: { nome: "Internacional", desc: "sombreiro", 
    frente: p("M42-4C46-48 60-54 72-54 85-54 99-48 103-4Z", "#e9b44c") + traco("M45-18Q72-8 100-18", "#d7263d", 6) + p("M-18-12C-6 8 40 2 72 2 105 2 151 8 163-12 166 14 118 20 72 20 27 20-21 14-18-12Z", "#e9b44c", 'stroke="#a8741f" stroke-width="2"') + traco("M-10 1C10 14 134 14 155 1", "#25935a", 3.5, 'stroke-dasharray="7 6"'), jeito: "danca" },
};
const POR_ESTILO = {};
for (const [k, v] of Object.entries(VISUAIS)) for (const e of v.estilos || [v.nome]) POR_ESTILO[e] = k;
// o estilo do catálogo vem com emoji na frente ("🤠 Sertanejo")
const semEmoji = (e) => String(e || "").replace(/^[^\p{L}]+/u, "").trim();
Object.assign(POR_ESTILO, { "Romântico nacional": "romantico", "Romântico internacional": "romantico", "Reggae nacional": "reggae", "Reggae internacional": "reggae", "Infantil e desenhos": "infantil" });
let apelidos = {}; // tag renomeada no Admin -> nome de origem
export const usarApelidos = (a) => { apelidos = a || {}; };
export const visualDo = (estilo) => POR_ESTILO[semEmoji(estilo)] || POR_ESTILO[semEmoji(apelidos[estilo])] || "padrao";

const LENTES = {
  escuros: (x) => bola(x, 42, 23.3, "#15161f") + traco(`M${x - 13} 34Q${x - 8} 27 ${x} 26`, "#ffffff90", 4),
  espelho: (x) => bola(x, 42, 23.3, "url(#v-espelho)") + traco(`M${x - 13} 36 ${x + 2} 24M${x - 9} 46 ${x + 12} 29`, "#ffffffa0", 3.5),
  coracao: (x) => `<g class="v-bate">${coracao(x, 44, 1.5, "#f0294b")}</g>`,
  estrela: (x) => `<g class="v-bate">${estrela(x, 43, 1.7, "#ff4fa3")}</g>`,
  fechados: (x) => traco(`M${x - 13} 40Q${x} 53 ${x + 13} 40`, "#14152a", 5.5),
  sono: (x) => `<g class="m-pupila">${bola(x + 2, 48, 9.8, "#14152a")}${bola(x + 5, 45, 2.7, "#fff")}</g>${p(`M${x - 23} 40A23.3 23.3 0 0 1 ${x + 23} 40Z`, "#c79a2c")}`,
};
const normal = (x) => `<g class="m-pupila">${bola(x + 6.5, 39.2, 9.8, "#14152a")}${bola(x + 9.9, 35.5, 2.7, "#fff")}</g>`;
export const BOCA_BAIXA = 'transform="translate(20.3 29) scale(.72)"'; // abaixo do bigode
const MIC = `<rect x="113" y="86" width="9" height="30" rx="4" fill="#2b2e47" stroke="#8a90ad" stroke-width="1.5"/>${bola(117.5, 80, 11, "#cfd3e6", 'stroke="#8a90ad" stroke-width="2"')}${traco("M109 77H126M108 82H127M111 72.500H124M111 87H124", "#8a90ad", 1.4)}`;

// chapéu cobre as sobrancelhas; enfeites soltos, cabelo e bigode, não
export const cobreSobrancelha = (chave) => !!VISUAIS[chave]?.frente && !["romantico", "pop", "brega", "jovem"].includes(chave);

export function desenharMascote(chave) {
  const v = VISUAIS[chave] || VISUAIS.padrao, coberto = cobreSobrancelha(chave);
  const olho = (x) => `<g${v.olhos ? "" : ' class="m-olho"'}>${bola(x, 42, 23.3, "#fff")}${(LENTES[v.olhos] || normal)(x)}</g><circle cx="${x}" cy="42" r="23.3" fill="none" class="m-aro" stroke-width="11.5"/>`;
  return `<svg viewBox="${v === VISUAIS.padrao ? "0 -14 150 134" : "-26 -60 204 194"}" class="mascote-svg" data-jeito="${v.jeito}"><defs><linearGradient id="v-espelho" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ff7a18"/><stop offset=".5" stop-color="#c42bff"/><stop offset="1" stop-color="#1ec8ff"/></linearGradient></defs>
  <g class="m-corpo">${v.atras || ""}${coberto ? "" : traco("M21 3Q38-8 55 1", "", 5.5, 'class="m-sobr m-sobr-e"').replace('stroke=""', "") + traco("M90 1Q107-8 124 3", "", 5.5, 'class="m-sobr m-sobr-d"').replace('stroke=""', "")}
  ${olho(40)}${olho(105)}<path d="M65.6 36.8Q72.5 24 79.5 36.8" fill="none" class="m-aro" stroke-width="9.2" stroke-linecap="round"/>
  <g class="m-boca" ${v.bocaBaixa ? BOCA_BAIXA : ""} stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"><path class="m-sorriso" d="M55 82Q72.5 99 90 82" fill="none"/>
  <g class="m-canta"><path d="M54 80H91Q90 106 72.5 106T54 80Z" fill="#c2334b"/><path d="M63 100Q72.5 92 82 100" stroke="none" fill="#ff8a9a"/></g></g>${v.frente || ""}</g>
  <g class="m-mic">${MIC}</g></svg>`;
}
