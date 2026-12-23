// Gera o ADMIN_SENHA_HASH a partir da sua senha (a senha não sai do seu computador).
// Uso: node ferramentas/gerar-hash.mjs   → digite a senha (não aparece na tela) → copie a linha para a Vercel.
import crypto from "node:crypto";
import readline from "node:readline";

const N = 32768, r = 8, p = 1;
function perguntar(texto) {
  return new Promise((ok) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(texto)) process.stdout.write(s); }; // esconde o que se digita
    rl.question(texto, (v) => { rl.close(); process.stdout.write("\n"); ok(v); });
  });
}
const senha = await perguntar("Senha do admin (12 caracteres ou mais): ");
if (senha.length < 12) { console.error("Use pelo menos 12 caracteres."); process.exit(1); }
if (senha !== await perguntar("Repita a senha: ")) { console.error("As senhas não batem."); process.exit(1); }
const sal = crypto.randomBytes(16);
const h = crypto.scryptSync(senha, sal, 32, { N, r, p, maxmem: 256 * N * r });
console.log(`\nADMIN_SENHA_HASH=scrypt:${N}:${r}:${p}:${sal.toString("base64url")}:${h.toString("base64url")}`);
console.log(`SEGREDO=${crypto.randomBytes(32).toString("base64url")}`);
console.log("\nColoque as duas linhas em Vercel → Settings → Environment Variables (e no arquivo .env para testar no computador).");
