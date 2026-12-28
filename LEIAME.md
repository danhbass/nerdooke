# nerdookê na internet

As telas do nerdooke_completo publicadas na Vercel (grátis), em <https://nerdooke.vercel.app>. As músicas vêm do Google Drive; a fila,
as configurações e o histórico ficam no Upstash. Esta pasta continua se chamando `nerdooke_compact`, mas a versão compacta foi
retirada em 28/12/2026. A última versão dela está na marca `compacto-final` do git.

| Página | Quem usa |
|---|---|
| `/` | O admin: controle, palco e Admin (pede login). Também abre os palcos emprestados, pelo link |
| `/celular` | Os convidados (abre pelo QR code) |
| `/login` | Entrada do admin |
| `/sobre` e `/privacidade` | Páginas abertas, exigidas pelo Google |

## No dia a dia

- **Músicas:** no nerdooke_completo, Admin → Catálogo → **☁ Enviar ao site** (ou `python3 drive.py sincronizar`).
- **Telas:** `public/static/`, `public/index.html`, `public/celular.html` e `api/_sugestoes.js` são copiados do nerdooke_completo pelo
  `python3 publicar-site.py` de lá. Não mude esses arquivos aqui: a próxima cópia apaga a mudança. Depois, commit e `git push github main`.
- **Conferir:** `/api/saude` responde se o Drive e o banco funcionam (`true` ou `false`) e quando a autorização do Drive vence (`0` = não vence).

## Partes

- `api/desktop.js` responde o que o `servidor.py` responde no computador. `_drive.js` lê o Drive, `_busca.js` procura no YouTube,
  `_registro.js` guarda o histórico e `_comum.js` cuida do login e dos convites.
- `api/login.js` e `api/estatisticas.js` são o login do admin e o histórico por palco.
- O plano gratuito aceita 12 funções em `api/` (sem contar as que começam com `_`). Hoje são 3.

## Variáveis na Vercel (Settings → Environment Variables)

| Variável | Valor |
|---|---|
| `ADMIN_SENHA_HASH` e `SEGREDO` | as duas linhas que o `gerar-hash.mjs` mostra (só o que vem depois do `=`) |
| `ADMIN_EMAIL` | *(opcional)* o email do admin, se não for o padrão |
| `DRIVE_CHAVES` | o conteúdo de `~/.config/nerdooke/drive.json` (veja o LEIAME do nerdooke_completo) |
| `KV_REST_API_URL` e `KV_REST_API_TOKEN` | criadas sozinhas ao ligar o Upstash (Storage → Create Database → Upstash for Redis, plano Free) |
| `YOUTUBE_API_KEY` | *(opcional)* sem ela, usa a busca gratuita do YouTube |

Depois de mudar uma variável, faça um Redeploy. Para trocar a senha, gere um hash novo:

```bash
cd "/mnt/de481cbc-cee2-46d2-bd19-e998187a4b38/acervo/nerdooke/nerdooke_compact" && node ferramentas/gerar-hash.mjs
```

Trocar o `SEGREDO` derruba todos de uma vez: o seu login, os QR codes e os palcos emprestados.

## Segurança

- A senha nunca é guardada: só o hash scrypt. O login vale 24 horas e se renova enquanto uma música toca, até 2 dias; depois pede a senha de novo.
- Cada endereço de internet tem 8 tentativas de login a cada 15 minutos. Trocar a senha derruba os logins abertos.
- Os convites (QR code) e os links de palco são assinados com o `SEGREDO`, vencem sozinhos e podem ser finalizados em Admin → Salas.
- As funções só aceitam POST em JSON vindo do próprio site, e nenhuma dependência externa é instalada (sem `node_modules`).

## Testar no próprio computador

```bash
cd "/mnt/de481cbc-cee2-46d2-bd19-e998187a4b38/acervo/nerdooke/nerdooke_compact" && node ferramentas/servidor-local.mjs
```

Antes, crie um arquivo `.env` nesta pasta com as mesmas variáveis. Abra `http://localhost:3000`.
