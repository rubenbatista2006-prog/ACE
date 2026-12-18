# Prumo Chat

App de chat estilo Discord, no tema Prumo (preto e vermelho).
Servidores, canais, mensagens em tempo real, convites, tags com permissões como no Discord (dono + tags personalizadas, apagar mensagens, expulsar, banir, denúncias).

## Correr no teu computador
Precisa de Node.js 22 ou mais recente. Não precisa de instalar nada (zero dependências).

    node server.js

Abre http://localhost:3000

## Variáveis (opcional)
- PORT: porta (por defeito 3000)
- DB_FILE: ficheiro da base de dados SQLite (por defeito prumo.db)
- COOKIE_SECURE=1: pôr quando estiver atrás de HTTPS (obrigatório em produção)

## Publicar para o público
Precisa de um servidor que corra Node 24/7 (não funciona no Netlify, que só aloja ficheiros).
Opções simples: um VPS pequeno, ou Railway / Render / Fly.io (com volume persistente para o ficheiro prumo.db).
Ponham HTTPS à frente (o próprio serviço costuma dar) e COOKIE_SECURE=1.

## Antes de abrir ao público
- Texto legal: política de privacidade e termos (RGPD). O registo guarda nome, palavra-passe (cifrada com scrypt), mensagens.
- Alguém tem de moderar: as denúncias aparecem no botão "Denúncias" de quem tem a permissão Gerir mensagens.
- Faz cópias de segurança de prumo.db.

## Limitações desta versão
- Sem mensagens privadas, sem envio de imagens/ficheiros, sem recuperação de palavra-passe por email.
- Um só processo (aguenta centenas de utilizadores em simultâneo; para milhares é preciso evoluir a arquitetura).
- Contas novas não entram em nenhum servidor. O servidor "Prumo" (convite PRUMO) existe, mas só se entra nele com o código.
- Amigos: pedidos por nome de utilizador, que a outra pessoa tem de aceitar.

- Criar servidor segue o fluxo do Discord: modelo, para quem é, nome e cor. O dono pode mudar nome, cor, código de convite e canais em "Definições do servidor".

## Voz
- Canais de voz com chamada em tempo real (WebRTC, máx. 8 pessoas por canal). O servidor só faz a sinalização; o áudio vai direto entre os utilizadores.
- O microfone só funciona em `http://localhost` ou em `https://`. Ao publicar, usa HTTPS.
- Só usa um servidor STUN público. Em algumas redes (empresas, 4G) a chamada pode falhar sem um servidor TURN. Para isso, troca `ICE` em `public/voice.js` por um servidor TURN teu.

## Tags e permissões (como no Discord)
- **Tags** são cargos personalizados: nome, cor e opção de mostrar os membros em grupo na lista. A tag mais alta da lista decide a cor do nome. Cada pessoa pode ter várias.
- **Permissões** são interruptores por tag: Administrador, Gerir servidor, Gerir tags, Gerir canais, Expulsar, Banir, Gerir mensagens, Criar convite, Enviar mensagens e Ligar à voz.
- **@everyone** define o que todos os membros podem fazer por defeito. Cada tag soma as suas permissões a isso. "Administrador" dá tudo.
- **Hierarquia:** a ordem das tags (▲▼) é a hierarquia. Só podes editar, atribuir, subir ou apagar tags abaixo da tua mais alta, só podes ligar permissões que tu próprio tens, e só expulsas ou banes quem está abaixo de ti. O dono está sempre acima de todos.
- Novos servidores trazem as tags **Administrador** e **Moderador**. Servidores antigos: os antigos moderadores passam para a tag Moderador.
- Definições do servidor: carrega no nome do servidor (canto superior esquerdo).

## Instalar como app (PWA)
A app já é instalável: tem manifesto, ícones e service worker. Precisa de estar online em **HTTPS** (o microfone e a instalação não funcionam de outra forma, exceto em localhost).
- **Android (Chrome):** abre o endereço da app e carrega em "Instalar a app" (⤓, ao lado de Sair) ou em ⋮ > "Instalar aplicação".
- **iPhone (Safari):** botão Partilhar > "Adicionar ao ecrã principal".
- **Computador (Chrome/Edge):** ícone de instalar na barra de endereço.
O service worker só guarda o esqueleto da app para abrir depressa. Nunca guarda mensagens, sessões nem nada de /api.

## Pôr online no Render
1. Cria uma conta no GitHub e um repositório com o conteúdo desta pasta (o `.gitignore` já impede que a base de dados vá junto).
2. No Render: **New > Web Service**, liga o repositório. Runtime **Node**, Build Command vazio (ou `npm install`), Start Command `npm start`.
3. Variáveis de ambiente: `COOKIE_SECURE=1` e `DB_FILE=/var/data/prumo.db`.
4. **Disco persistente:** em Disks, cria um disco montado em `/var/data`. Sem isto, a base de dados (contas, servidores, mensagens) apaga-se sempre que o serviço reinicia ou adormece. Discos só existem em instâncias pagas; as grátis têm o sistema de ficheiros temporário e adormecem ao fim de 15 minutos sem pedidos.
5. O endereço `https://o-teu-nome.onrender.com` aparece no topo do serviço.

## Google Play (resumo)
1. Alojar o servidor num sítio com HTTPS (Railway, Render, Fly.io ou um VPS) e usar `COOKIE_SECURE=1`.
2. Gerar o pacote Android a partir do endereço da app com o PWABuilder (pwabuilder.com) ou com o Bubblewrap (Trusted Web Activity).
3. Conta de programador na Google Play Console. Contas pessoais novas têm de fazer um teste fechado com pelo menos 12 testadores durante 14 dias seguidos antes de pedir a publicação.
4. Antes de submeter, a app ainda precisa de: política de privacidade pública, opção de **apagar conta** dentro da app e uma página web para o pedido de eliminação, e o formulário "Segurança dos dados" preenchido.
