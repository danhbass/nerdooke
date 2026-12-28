// O mesmo app na internet (Vercel). O publicar-site.py põe <meta name="nerdooke-web"> nas páginas do site; sem ela
// (no computador), nada daqui muda o app. No site: as músicas vêm do Google Drive em pedaços, o convite do QR code
// identifica os celulares, e o que só existe no computador (baixar, tirar a voz, editar) fica escondido.
import { SimpleFilter, SoundTouch, WebAudioBufferSource } from "/static/vendor/soundtouch.js";
export const WEB = !!document.querySelector('meta[name="nerdooke-web"]');
if (WEB) document.documentElement.classList.add("web");

// convite: vem no endereço do QR code (depois do #) e fica guardado neste celular
if (WEB && location.pathname.startsWith("/celular") && location.hash.length > 20) {
  try { localStorage.setItem("convite", location.hash.slice(1)); } catch { /* sem localStorage */ }
}
// palco emprestado: o link que o admin criou é /#p=<código>. Ele fica no endereço (recarregar não perde) e vai também num
// cookie, porque o <video> não manda cabeçalho.
const NO_CELULAR = location.pathname.startsWith("/celular");
export const PALCO = (WEB && !NO_CELULAR && /^#p=([\w.-]{40,700})$/.exec(location.hash)?.[1]) || "";
if (PALCO) document.cookie = `palco=${PALCO}; path=/; SameSite=Strict${location.protocol === "https:" ? "; Secure" : ""}`;
if (WEB && NO_CELULAR) addEventListener("hashchange", () => { if (location.hash.length > 20) location.reload(); }); // leu outro QR code nesta mesma aba
if (WEB && !NO_CELULAR) addEventListener("hashchange", () => { if (location.hash.startsWith("#p=")) location.reload(); });

// a janela do palco do admin guarda qual sala é a dela: recarregar não gera outro link
export const minhaSala = () => (WEB && !NO_CELULAR && sessionStorage.getItem("sala")) || "";
export const guardarSala = (s) => (s ? sessionStorage.setItem("sala", s) : sessionStorage.removeItem("sala"));

export const cabecalhos = () => {
  if (!WEB) return {};
  if (!NO_CELULAR) return PALCO ? { "X-Palco": PALCO } : minhaSala() ? { "X-Sala": minhaSala() } : {};
  const c = localStorage.getItem("convite") || location.hash.slice(1);
  return c && /^[\x21-\x7e]+$/.test(c) ? { "X-Convite": c } : {};
};

// a música inteira: o Vercel manda no máximo 4,5 MB por resposta, então ela vem em pedaços de 3 MB
async function parte(url, p) {
  for (let vez = 0; ; vez++) {
    try {
      const r = await fetch(`${url}&p=${p}`, { headers: cabecalhos() });
      if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).erro || "não achei o áudio"), { fim: r.status < 500 });
      return { pedacos: Number(r.headers.get("X-Pedacos")) || 1, dados: await r.arrayBuffer() };
    } catch (e) { if (e.fim || vez >= 2) throw e; await new Promise((ok) => setTimeout(ok, 600 * (vez + 1))); }
  }
}
export async function baixarMusica(url) {
  const um = await parte(url, 0);
  if (um.pedacos === 1) return um.dados;
  const resto = await Promise.all(Array.from({ length: um.pedacos - 1 }, (_, i) => parte(url, i + 1)));
  return new Blob([um.dados, ...resto.map((x) => x.dados)]).arrayBuffer();
}

// a voz original de volta: instrumental + voz separada
export function misturar(ctx, a, b, ganho) {
  const out = ctx.createBuffer(a.numberOfChannels, a.length, a.sampleRate);
  for (let c = 0; c < a.numberOfChannels; c++) {
    const x = a.getChannelData(c), y = b.getChannelData(Math.min(c, b.numberOfChannels - 1)), o = out.getChannelData(c), n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) o[i] = x[i] + y[i] * ganho;
    if (x.length > n) o.set(x.subarray(n), n);
  }
  return out;
}

// o trecho da prévia no tom escolhido (no computador quem muda o tom é o ffmpeg; aqui, o navegador)
function wav(canais, taxa) {
  const n = canais[0].length, v = new DataView(new ArrayBuffer(44 + n * 4));
  const txt = (p, s) => [...s].forEach((c, i) => v.setUint8(p + i, c.charCodeAt(0)));
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 4, true); txt(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, taxa, true); v.setUint32(28, taxa * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); txt(36, "data"); v.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) v.setInt16(44 + i * 4 + c * 2, Math.max(-1, Math.min(1, canais[c][i])) * 32767, true);
  return new Blob([v], { type: "audio/wav" });
}
const MUDO = WEB ? URL.createObjectURL(wav([new Float32Array(4410), new Float32Array(4410)], 44100)) : "";
let trechoAtual = "";
export async function tocarTrecho(audio, id, qual, tom, aindaVale) {
  // o som é liberado já dentro do toque: depois da espera pela rede, o iPhone não deixaria mais
  audio.loop = true; audio.src = MUDO; audio.play().catch(() => {});
  const r = await fetch(`/api/trecho/${id}?parte=${qual}`, { headers: cabecalhos() });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || "sem trecho");
  const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await r.arrayBuffer());
  const canais = [b.getChannelData(0), b.getChannelData(b.numberOfChannels > 1 ? 1 : 0)];
  let blob;
  if (tom) {
    const st = new SoundTouch();
    st.pitchSemitones = tom;
    const filtro = new SimpleFilter(new WebAudioBufferSource(b), st), passo = 4096, amostras = new Float32Array(passo * 2);
    const L = new Float32Array(b.length), R = new Float32Array(b.length);
    let pos = 0, n;
    while (pos < b.length && (n = filtro.extract(amostras, passo)) > 0) {
      for (let i = 0; i < n && pos < b.length; i++, pos++) { L[pos] = amostras[i * 2]; R[pos] = amostras[i * 2 + 1]; }
    }
    blob = wav([L, R], b.sampleRate);
  } else blob = wav(canais, b.sampleRate);
  if (!aindaVale()) return;
  if (trechoAtual) URL.revokeObjectURL(trechoAtual);
  trechoAtual = URL.createObjectURL(blob);
  audio.loop = false;
  audio.src = trechoAtual;
  await audio.play();
}
