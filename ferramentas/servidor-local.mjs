// Servidor para testar no computador, sem a Vercel: serve public/, roda as funções de api/ e lê o .env.
// Uso: node ferramentas/servidor-local.mjs   → http://localhost:3000
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLICO = path.join(RAIZ, "public");
const PORTA = Number(process.env.PORT || 3000);

// .env (NOME=valor por linha)
const arqEnv = path.join(RAIZ, ".env");
if (fs.existsSync(arqEnv)) {
  for (const linha of fs.readFileSync(arqEnv, "utf8").split("\n")) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(linha);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const config = JSON.parse(fs.readFileSync(path.join(RAIZ, "vercel.json"), "utf8"));
const cabecalhos = config.headers.flatMap((h) => h.headers);
const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".txt": "text/plain; charset=utf-8" };

http.createServer(async (req, res) => {
  for (const { key, value } of cabecalhos) res.setHeader(key, value);
  const url = new URL(req.url, `http://${req.headers.host}`);
  const m = /^\/(?:api|static(?=\/sons\/))\/(.+)$/.exec(url.pathname);
  if (m) {
    let arq = path.join(RAIZ, "api", m[1] + ".js");
    if (!/^[a-z0-9-]+$/.test(m[1]) || !fs.existsSync(arq)) { // "rewrites" do vercel.json: o resto é da versão do desktop
      arq = path.join(RAIZ, "api", "desktop.js");
      url.searchParams.set("rota", m[1]);
      req.url = "/api/desktop?" + url.searchParams;
    }
    const mod = await import(pathToFileURL(arq).href + "?v=" + fs.statSync(arq).mtimeMs);
    return mod.default(req, res);
  }
  const desvio = (config.redirects || []).find((x) => x.source === url.pathname);
  if (desvio) { res.statusCode = 307; res.setHeader("Location", desvio.destination); return res.end(); }
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index";
  let arq = path.join(PUBLICO, rel);
  if (!arq.startsWith(PUBLICO)) { res.statusCode = 403; return res.end(); }
  if (!path.extname(arq) && fs.existsSync(arq + ".html")) arq += ".html"; // cleanUrls
  if (!fs.existsSync(arq) || !fs.statSync(arq).isFile()) { res.statusCode = 404; return res.end("não encontrado"); }
  res.setHeader("Content-Type", TIPOS[path.extname(arq)] || "application/octet-stream");
  fs.createReadStream(arq).pipe(res);
}).listen(PORTA, "127.0.0.1", () => console.log(`nerdookê em http://localhost:${PORTA}`));
