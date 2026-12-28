# nerdookê compacto

Versão do nerdookê para a internet, **sem banco de dados e sem custo**:

- **Palco (TV):** toca os vídeos do YouTube no player oficial e guarda a fila no próprio navegador.
- **Celular:** cada um lê o QR code, procura no YouTube, vê a prévia (letra da música, um trecho de 30 s para ouvir e o vídeo), escolhe o tom e entra na fila. Na sua vez, o celular vira controle (tom e "terminar minha vez").
- **Tom:** muda sem instalar nada. O palco abre uma "janelinha do som" que toca o vídeo, captura essa janela (imagem e som), muda o tom e toca o resultado. O Chrome pede uma vez por sessão para "compartilhar" a janelinha.
- **Admin:** só o email `danielrenato@outlook.com` entra. A senha fica só como hash, numa variável da Vercel.

| Página | Quem usa |
|---|---|
| `/palco` | O computador ligado na TV (pede login de admin) |
| `/c` | Os celulares (abre pelo QR code) |
| `/login` | Entrada do admin |

## Como funciona (e por que não tem banco)

```
celular ──/api/publicar──► ntfy.sh (tópico de pedidos) ──► palco (guarda a fila)
celular ◄──────────────── ntfy.sh (tópico de estado)  ◄──/api/publicar── palco
celular / palco ──/api/busca──► API do YouTube (resposta guardada 7 dias no cache da Vercel)
                                └─ sem cota ou sem chave: busca gratuita do próprio site do YouTube
celular ──/api/previa──► LRCLIB (letra) + Deezer (trecho de 30 s)   (letra guardada 1 dia no cache da Vercel)
```

- Cada sala tem um código longo e aleatório. O QR code leva um **convite assinado** que vale 7 dias. O palco renova o convite sozinho, e ⚙ → "Nova sala" troca o código (os links antigos param de funcionar).
- O [ntfy.sh](https://ntfy.sh) é um serviço gratuito de mensagens. Ele não aceita envios direto do navegador, então os envios passam pela função `/api/publicar`. Lá, quem tem o convite só pode mandar pedidos, e só o admin pode publicar o estado da sala. Cada envio sai assinado (veja “Segurança e privacidade”).
- Dois PCs com o palco aberto têm cada um a sua sala e a sua fila. O QR code de cada TV leva para a fila certa.

## Publicar na Vercel (grátis)

1. **Gere a senha do admin** neste computador (precisa do Node 20 ou mais novo; na Vercel roda o 24):
   ```bash
   cd "/mnt/de481cbc-cee2-46d2-bd19-e998187a4b38/acervo/nerdooke/nerdooke_compact" && node ferramentas/gerar-hash.mjs
   ```
   O programa pede a senha (ela não aparece na tela, mínimo 12 caracteres) e mostra duas linhas: `ADMIN_SENHA_HASH=…` e `SEGREDO=…`. Guarde as duas.
2. **Crie a chave do YouTube** (grátis):
   1. Abra o [Google Cloud Console](https://console.cloud.google.com/) e crie um projeto.
   2. Em "APIs e serviços" → "Biblioteca", ative a **YouTube Data API v3**.
   3. Em "Credenciais" → "Criar credenciais" → "Chave de API".
   4. Em "Restrições de API", restrinja a chave à YouTube Data API v3.
3. **Crie o projeto na Vercel** com uma conta Hobby (grátis):
   - Opção A: suba esta pasta para um repositório no GitHub e importe o repositório na Vercel.
   - Opção B: rode `npx vercel` dentro desta pasta.
   - Em "Framework Preset", escolha **Other**. Não precisa de comando de build.
4. **Variáveis de ambiente** (Project → Settings → Environment Variables):

   | Variável | Valor |
   |---|---|
   | `ADMIN_SENHA_HASH` | a linha gerada no passo 1 (só o que vem depois do `=`) |
   | `SEGREDO` | a outra linha do passo 1 |
   | `YOUTUBE_API_KEY` | a chave do passo 2 |
   | `ADMIN_EMAIL` | *(opcional)* outro email de admin; o padrão é danielrenato@outlook.com |

   Depois de salvar as variáveis, faça um novo deploy ("Redeploy").
5. Abra `https://<seu-projeto>.vercel.app/palco` no **Chrome ou Edge** do computador ligado na TV e entre. Arraste a janela para a TV.
6. Ligue o palco com mudança de tom (veja abaixo).

## Ligar o palco com mudança de tom

A tela do palco mostra este passo a passo, com os passos numerados no alto:

1. **Começar.** Clique em **▶ Começar**. Abre uma janelinha chamada **"nerdookê · som do palco"**. Se o Chrome bloquear, clique no ícone de janela bloqueada no fim da barra de endereço, escolha "Sempre permitir" e clique em Começar de novo.
2. **Ligar o som.** Na janelinha, clique no botão amarelo **🎚 Ligar o som do palco** e, na pergunta do Chrome, em **Compartilhar** (deixe marcado "compartilhar o áudio"). O palco volta para a frente e **começa sozinho**.
3. **Pôr músicas na fila.** Os convidados leem o QR code. Um clique em qualquer lugar do palco deixa a tela cheia.

São 3 cliques porque o Chrome, por segurança, exige que a própria pessoa autorize a janelinha e o compartilhamento. Nenhum site consegue pular isso.

Deixe a janelinha aberta atrás do palco: ela pode ficar coberta, mas não minimize nem feche. Se o palco for **recarregado**, a janelinha devolve o som sozinha: basta clicar em Começar para continuar a música de onde parou.

Se a janelinha for fechada ou o compartilhamento parar, a música continua direto no palco, no tom original. Para religar, use ⚙ → Tom. Quem não quiser mudar o tom clica em **Começar sem mudar o tom**.

**Navegadores:** o tom só muda no **Chrome** ou no **Edge** do computador (e em outros baseados no Chromium, como Brave e Opera), porque só eles compartilham o som de uma aba. No Firefox, no Safari e em navegadores de TV ou de celular, a tela avisa e o palco toca no tom original.

## Tema de cores e mascote

No palco, **⚙ → 🎨 Tema** escolhe entre **Noite amarela**, **Tropical** e **Laranja âmbar**. A troca é suave, fica
guardada no computador do palco e chega sozinha aos celulares da sala. O logo segue a cor do tema e, na tela de
espera, os olhos olham em volta e piscam, com um fundo que "respira" devagar.

Durante a música, se o QR code estiver num canto, o mascote (os óculos do nerdookê com um microfone) aparece junto:
acima do QR quando ele está embaixo e abaixo quando está em cima. Ele só se mexe com a música tocando.

## Palco para outra pessoa

Alguém pediu um palco? No seu palco, em ⚙ → **🎁 Palco para outra pessoa**:

1. Dê um nome (ex.: "Aniversário da Ana") e escolha por quanto tempo ele vale: 1, 3 ou 7 dias.
2. Clique em **✨ Criar link** e mande pelo **💬 WhatsApp** (a mensagem já vai pronta) ou copie o link.
3. A pessoa abre o link no computador ligado à TV. O palco já vem pronto, **sem login**, com o passo a passo acima e o QR code dos convidados.

O que a pessoa pode fazer: tocar, mexer na fila, pedir pela TV, mudar o tom e o volume, posicionar o QR. Ela **não** pode criar outros palcos nem entrar como admin. Cada palco tem sala própria, então duas festas no mesmo dia não se misturam. A fila fica no navegador dela.

- **Um palco por vez:** se o mesmo link (ou o seu login de admin) for aberto em outro computador e alguém clicar em Começar lá, **o último que começou fica com o palco**. O anterior para na hora e mostra "Este palco foi aberto em outro computador", com o botão **Usar aqui de novo** para pegar de volta. Só abrir o link não rouba nada: vale o Começar. Ao trocar de TV, o computador novo **herda a fila** do anterior (a música que estava tocando lá não vem junto).
- **O link vence sozinho** e não dá para cancelar antes (não há banco de dados onde marcar o cancelamento). Por isso o padrão é 1 dia. Em último caso, trocar o `SEGREDO` na Vercel derruba todos os palcos de uma vez, inclusive a sua sessão.
- Quem tiver o link controla aquele palco: mande só para quem vai fazer a festa.
- A cota grátis de buscas do YouTube é dividida entre todos os palcos (quando acaba, entra a busca gratuita).
- A lista "Links criados neste navegador" fica só no seu navegador, para você consultar e mandar de novo.

Para trocar a senha, gere um hash novo e troque `ADMIN_SENHA_HASH` na Vercel. Se trocar o `SEGREDO`, todo mundo sai, incluindo o admin, e os QR codes e os palcos emprestados param de valer.

## A versão do computador na internet

O endereço principal do site (`/`) abre as mesmas telas do nerdooke_completo; os convidados entram pelo QR code (`/celular`).
As músicas vêm do Google Drive, e a fila e as configurações ficam no Upstash (chaves `nd:`). O compacto continua em `/palco` e `/c`.

- **Chaves na Vercel:** as do compacto (`SEGREDO`, `ADMIN_SENHA_HASH`, Upstash, `YOUTUBE_API_KEY`) e `DRIVE_CHAVES`, com o conteúdo
  de `~/.config/nerdooke/drive.json`. Ao autorizar o Drive de novo, troque a `DRIVE_CHAVES` e refaça o deploy.
- **Conferir:** `/api/saude` responde se o Drive e o banco estão funcionando (`true`) ou não (`false`).
- **Músicas:** no nerdooke_completo, Admin → Catálogo → **☁ Enviar ao site** (ou `python3 drive.py sincronizar`).
- **Telas:** `public/static/`, `public/index.html`, `public/celular.html` e `api/_sugestoes.js` são copiados do nerdooke_completo pelo
  `python3 publicar-site.py` de lá. Não mude esses arquivos aqui: a próxima cópia apaga a mudança.
- **Servidor:** `api/desktop.js` responde o que o `servidor.py` responde no computador; `api/_drive.js` lê o Drive.
- O plano gratuito aceita 12 funções em `api/` (sem contar as que começam com `_`), e as 12 estão em uso.

## Histórico e estatísticas (Upstash, opcional)

No palco do admin, ⚙ → **📊 Histórico e estatísticas** mostra:
- os palcos criados (os seus e os emprestados), quando cada um foi criado, até quando vale e se está **🟢 ligado agora** (o palco avisa a cada minuto enquanto está aberto);
- quantas músicas cada palco tocou, as mais tocadas dele e a lista completa (as últimas 500), com dia e hora;
- as mais tocadas em todos os palcos.

Para isso o nerdookê precisa de um lugar para guardar os dados: o **Upstash Redis**, grátis (até 500 mil comandos por mês, bem mais que uma festa usa). Sem ele, o resto funciona igual e a tela só explica como ligar.

1. Na Vercel, abra o projeto **nerdooke** → **Storage** → **Create Database** → **Upstash for Redis** (plano Free).
2. Escolha a região mais perto (ex.: São Paulo, se houver) e ligue ao projeto **nerdooke**. A Vercel cria sozinha as variáveis `KV_REST_API_URL` e `KV_REST_API_TOKEN` (ou `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`; as duas formas servem).
3. Faça um novo deploy (Deployments → ⋯ → Redeploy).

O que fica guardado: nome e datas de cada palco, e o ID e o título de cada vídeo tocado. Não guarda nomes de quem cantou nem nada dos celulares. Tudo some sozinho depois de 400 dias sem uso. Palcos emprestados criados antes de ligar o Upstash aparecem quando forem abertos.

## Testar no próprio computador

```bash
cd "/mnt/de481cbc-cee2-46d2-bd19-e998187a4b38/acervo/nerdooke/nerdooke_compact" && node ferramentas/servidor-local.mjs
```

Antes, crie um arquivo `.env` nesta pasta com as mesmas variáveis do passo 4 (a chave do YouTube é opcional: sem ela, a busca gratuita é usada). Abra `http://localhost:3000/palco`.

## Palco: atalhos

| Tecla | O que faz |
|---|---|
| Espaço | tocar / pausar |
| N | próximo cantor |
| − e + | baixar / subir o tom (com o palco ligado com mudança de tom) |
| ↓ e ↑ | volume |
| C | fila: começar, subir, descer, tirar, e pedir pela TV |
| Q | QR code num canto durante a música (ou escondido) |
| F | tela cheia |
| ? | mostra os atalhos |

Quando chega a vez de alguém, a TV mostra **"Próximo cantor"** com contagem de 8 segundos. Os botões são "Começar agora" e "Agora não", que manda a pessoa para o fim da fila. Vídeos que o dono bloqueou fora do YouTube são pulados sozinhos.

## Limites (plano grátis)

- **Busca no YouTube:** a cota grátis da API é de 10.000 unidades por dia. Cada busca nova gasta cerca de 101, ou seja, umas **95 buscas novas por dia**. A mesma busca repetida em até 7 dias sai do cache e não gasta cota. Passar da cota **não gera cobrança**.
- **Quando a cota acaba** (ou se a chave não foi configurada), a busca passa sozinha para a **busca gratuita**: a mesma que o site do YouTube faz, sem chave e sem limite fixo. Depois de esgotar a cota, a API só é tentada de novo uma hora depois. A cota zera à meia-noite do Pacífico (5h em Brasília). Essa busca gratuita não é um serviço oficial: o YouTube pode mudá-la ou limitar os servidores da Vercel sem aviso. Ela também não informa se o vídeo pode tocar fora do YouTube (o palco pula os que não podem).
- **Prévia no celular:** a letra vem do [LRCLIB](https://lrclib.net) e o trecho de 30 s do Deezer, ambos grátis e sem chave. O título do YouTube é limpo ("(Clipe Oficial) [HD]", "Karaokê"…) e a letra escolhida é a de nome parecido e duração mais próxima; às vezes vem a letra de outra versão, ou nenhuma ("Não achei a letra desta música"). O endereço do trecho do Deezer vence em uns 15 minutos, por isso é pedido só quando a pessoa toca em "Ouvir" (`/api/previa?som=…`, cache de 5 min). Se um dos dois serviços sair do ar, a prévia aparece sem letra ou sem o botão de ouvir; a fila continua normal.
- **ntfy.sh:** mensagens de até 4 KB, guardadas por 12 horas, com limite de envios por endereço de internet. Todos os envios saem dos servidores da Vercel. Se o ntfy.sh limitar ou bloquear esses endereços, a fila para de sincronizar. Isso **não pôde ser testado antes do deploy**. Se acontecer, dá para apontar para outro servidor ntfy: `NTFY_URL` na Vercel e `NTFY` em `public/js/comum.js`, mais o `connect-src` em `vercel.json`.
- **Vídeos:** tocam com os anúncios do YouTube. Alguns canais não deixam o vídeo tocar fora do YouTube; o palco pula esses.
- **Tom:** só no Chrome ou Edge do computador; em outros navegadores, o vídeo toca no tom original. O som sai uns 45 milésimos de segundo depois da imagem por causa do processamento (feito num AudioWorklet, separado da tela, para não falhar quando o palco está ocupado). A pergunta de compartilhar volta toda vez que o palco é recarregado. A imagem passa pela captura, então pode ficar um pouco menos nítida que o vídeo direto.
- **Regras do YouTube:** os termos para desenvolvedores não permitem que um site modifique o som dos vídeos. Mudar o tom é para uso em casa e por sua conta; para uso público ou comercial, não use.
- **Upstash (histórico):** plano grátis com 500 mil comandos por mês e 256 MB. Cada palco aberto gasta uns 3 comandos por minuto e cada música uns 13; uma festa de 5 horas com 80 músicas fica perto de 2 mil.
- **Fila:** até 100 músicas, e até 3 esperando por celular. A fila fica no navegador do palco: se ele for limpo ou trocado, a fila recomeça.

## Segurança e privacidade

- A senha nunca é guardada: só o hash scrypt, numa variável da Vercel. Um login errado leva cerca de 1 segundo e a mensagem não diz se o erro foi no email ou na senha.
- A sessão do admin é um cookie `HttpOnly`, `Secure` e `SameSite=Strict`, assinado com o `SEGREDO`, que vale 30 dias. As funções só aceitam POST em JSON vindo do próprio site.
- O site não pode ser embutido em outros sites e tem uma política de conteúdo restrita (sem scripts de fora, só os do YouTube). O único som de fora permitido é o trecho de 30 s do Deezer (`media-src https://*.dzcdn.net` em `vercel.json`); `/api/previa` só devolve endereços `https://…dzcdn.net`.
- **O que passa pelo ntfy.sh:** os nomes que as pessoas digitam e os títulos das músicas da sala, guardados lá por até 12 horas. Quem tem o QR code consegue ler a fila. Para uma festa entre amigos isso é aceitável, mas não use nomes completos ou dados sensíveis.
- **Mensagens assinadas:** qualquer um que saiba o nome da sala consegue mandar mensagens direto ao ntfy, fora do site. Por isso toda mensagem que passa por `/api/publicar` sai assinada (ECDSA P-256, com uma chave derivada do `SEGREDO`; a chave pública está em `/api/chave`). O palco e os celulares ignoram o que não tem assinatura válida, e o palco não aceita a mesma mensagem duas vezes.
- **Cada celular só mexe no que é dele** (tirar o próprio pedido, controlar a própria vez). O celular guarda um código secreto; no ntfy aparece só uma versão embaralhada dele, que não serve para se passar pelo celular.
- O que um convidado com o QR code ainda consegue: ler a fila e pedir músicas (até 3 por celular, mas pode abrir vários navegadores). Para uma festa entre amigos isso é aceitável; se alguém abusar, use ⚙ → **Nova sala**.
- **Node da Vercel fixado na versão 24.x** (`package.json`), que recebe as correções de segurança. Em dezembro de 2026 foram verificadas as CVEs do Node (alteração de 9/12, nenhuma afeta as funções usadas aqui; a falha do `JSON.parse` de 17/12 é só do Node 26). O gerador de QR code e o SoundTouch JS não têm CVEs registradas.
- Nenhuma dependência externa é instalada (sem `node_modules`). As únicas bibliotecas são o gerador de QR code (MIT) e o SoundTouch (LGPL), que muda o tom, ambas copiadas na pasta.
