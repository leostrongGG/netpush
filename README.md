# 🚀 Netpush — Notificações prioritárias para Ticketz

Micro-SaaS de notificações prioritárias para o [Ticketz](https://github.com/ticketz-oss/ticketz). Roda **separado** do Ticketz, na mesma rede Docker, sem alterar o backend/frontend do Ticketz.

---

## 📋 Sobre

- Conecta-se ao Ticketz via **Socket.IO** (mesma rede Docker).
- Filtra notificações por permissão de fila/usuário:
  - **pending** → todos os usuários com permissão nas filas do ticket
  - **open (admin)** → admins recebem de todas as filas cadastradas
  - **open (user)** → apenas o responsável (userId) recebe
- Envia notificações via **ntfy** (app nativo Android/iOS) e endpoint REST próprio.
- Clique na notificação redireciona para o frontend do Ticketz.
- Painel web para configuração por empresa.

---

## 🏗️ Arquitetura

```
Ticketz (backend)  --Socket.IO-->  Netpush (Node)  --ntfy REST-->  ntfy da empresa
                                          |                                    |
                                          +---> REST API (Bearer token) <-------+
                                          |
                                          +---> Painel web (React/Vite)
```

---

## 📦 Estrutura de Pastas

```
netpush/
├── backend/          # Node/Express + Socket.IO client
│   ├── src/
│   │   ├── index.ts
│   │   ├── socket.ts
│   │   ├── ntfy.ts
│   │   ├── api.ts
│   │   └── db.ts
│   ├── Dockerfile
│   └── package.json
├── frontend/         # Painel web (React/Vite)
├── docker-compose.yml
├── .env              # Configuração local (NÃO commitar)
└── .env.example
```

---

## 🚀 Instalação

### Pré-requisitos

- Docker, Docker Compose v2 e Python 3
- Ticketz PRO e proxy Docker compatível com nginx-proxy e ACME Companion
- Uma vaga no plano de cada empresa do Ticketz PRO para o administrador dedicado `netpush`

### Conta `netpush` no Ticketz

Crie um usuário com **nome de exibição `netpush`** e perfil **Administrador**
na conta de cada empresa no Ticketz. Use e-mail próprio e uma senha exclusiva.
Essa conta mantém a sessão do Socket.IO. Se um atendente usar o mesmo login,
o limite de uma sessão por usuário pode interromper a integração.

Informe essa conta no instalador para a empresa inicial. Para as outras
empresas, o superadmin pode configurar a conexão no cadastro da empresa ou
em **Editar → Conexão Ticketz**. O acesso ao painel do Netpush é separado.
A aplicação valida o perfil e a empresa das integrações cadastradas pelo painel.
O nome de exibição é uma convenção de instalação.

### Segurança e atualização

- **Credenciais.** Use HTTPS no painel e no ntfy. Reserve uma senha exclusiva
  de pelo menos 12 caracteres para o superadmin e use senhas distintas para
  o painel e a conta de integração no Ticketz. O arquivo `.env` contém
  segredos e deve ficar com permissão `600`. Guarde a chave de criptografia
  e os backups em locais protegidos.
- **Armazenamento e sessões.** O Netpush usa scrypt para as senhas dos
  administradores de empresa. A credencial inicial do Ticketz fica no
  `.env`. As credenciais adicionais, os cookies de renovação e os tokens
  de publicação do ntfy ficam cifrados no banco com AES-256-GCM. O painel
  usa cookie Secure, HttpOnly e SameSite Strict. O backend limita tentativas
  de login e revoga a sessão ao sair.
- **Prevenção de injeção.** O provisionador chama o executável do ntfy
  sem shell, com argumentos separados e validados. As consultas SQL usam
  parâmetros para os valores. Ao alterar esses fluxos, mantenha entradas
  externas fora do texto de comandos e consultas.
- **Isolamento.** A porta 3333 fica acessível apenas no próprio host.
  PostgreSQL e provisionador ficam em redes internas sem portas publicadas.
  O ntfy gerenciado bloqueia acesso anônimo por padrão. Cada leitor
  recebe acesso ao tópico individual, e o publicador pode apenas escrever
  nos tópicos autorizados. As prévias ficam no histórico do Netpush e
  podem ficar no cache do ntfy.
- **Atualização.** Faça backup privado dos bancos e do `.env` antes de
  atualizar. No primeiro início, o backend cifra os cookies de renovação
  antigos e passa a guardar só o hash dos tokens de histórico. A reversão
  para uma versão anterior exige um backup compatível ou migração
  específica. [Guia de segurança e migração](ops/seguranca.md#proteção-das-credenciais).

O acesso administrativo à VPS ou à API Docker permite acessar segredos
usados pelos serviços. Revogue ou troque qualquer credencial divulgada
em logs, backups compartilhados ou mensagens de suporte.

### Instalação guiada

Na VPS, aponte dois domínios para o proxy, um para o painel e outro para
o ntfy. Clone o projeto e execute o instalador em um terminal:

```bash
git clone https://github.com/leostrongGG/netpush.git
cd netpush
python3 instalar.py
```

O instalador identifica as redes Docker disponíveis e solicita os
domínios e as contas do superadmin do Netpush e de integração do Ticketz.
As senhas digitadas ficam ocultas. Ele prepara o `.env` com permissão
600, gera as senhas internas, constrói e sobe os serviços e verifica
a API. Guarde o `.env` em backup privado. Em caso de nova execução, o
instalador reaproveita a configuração e os segredos existentes.

Para gerar e validar o `.env` antes de subir os containers, execute
`python3 instalar.py --apenas-configurar`. A instalação guiada é para
volumes novos ou já migrados. Para volumes legados, siga a
[migração do PostgreSQL](ops/seguranca.md#migração-do-postgresql).

### Instalação manual

1. Clone o repositório:
   ```bash
   git clone https://github.com/leostrongGG/netpush.git
   cd netpush
   ```

2. Configure:
   ```bash
   cp .env.example .env
   chmod 600 .env
   nano .env
   python3 ops/configurar.py
   ```

   Aponte dois domínios para a VPS, um para o painel e outro para o ntfy.
   Preencha `NETPUSH_HOST` com o domínio do painel e `URL_NTFY` com a URL
   HTTPS completa do ntfy sem barra final. Use aspas simples para senhas
   com caracteres especiais do Compose. A lista de IPs isentos de limite
   é opcional. Se preenchida, separe os endereços por vírgula sem espaços.
   O script gera as credenciais internas na primeira execução e deriva
   o host do proxy de `URL_NTFY`. Repita após editar e guarde o arquivo
   completo em backup privado.

3. Para uma instalação nova, suba os serviços. Em volumes existentes,
   siga primeiro a [migração do PostgreSQL](ops/seguranca.md#migração-do-postgresql).

   ```bash
   docker compose up -d --build --wait
   docker compose ps
   ```

4. Acesse o domínio do painel por HTTPS com as credenciais do superadmin.

## 🔧 Configuração

O Compose usa por padrão o backend Ticketz em `http://backend:3000`,
a porta local 3333, o seed desativado e os nomes de rede do Ticketz
Docker ACME. Em outra topologia, defina `TICKETZ_URL`,
`NETPUSH_TICKETZ_NETWORK` e `NETPUSH_PROXY_NETWORK` no .env conforme
necessário. Configure no .env
`TICKETZ_FRONTEND_URL` para os links e `TICKETZ_EMAIL` e `TICKETZ_PASSWORD`
para o login de integração.

O Netpush deve compartilhar a rede Docker do Ticketz PRO. O Socket.IO usa JWT no
query do handshake e o cookie `jrt` no header `Cookie`; o Ticketz PRO encerra a
conexão quando esse cookie falta. O health check `/api/health` informa estado do
socket e horário do último evento `ready`.

---

## 📡 Endpoint REST

Autenticação via header `Authorization: Bearer <token>` (token por empresa).

| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/notifications` | Listar notificações |
| POST | `/api/notifications/read` | Marcar como lidas |
| GET | `/api/health` | Health check |

---

## 🤝 Contribuindo

Contribuições são bem-vindas! Veja [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 📄 Licença

MIT License — veja [LICENSE](LICENSE) para detalhes.

## Login e cadastro

O superadmin usa `SUPERADMIN_EMAIL` e `SUPERADMIN_PASSWORD` do `.env`.
O superadmin pode entrar com o banco vazio.

1. Em `/login`, entre como superadmin e cadastre a empresa com seu ID no
   Ticketz e o e-mail e senha do administrador. Para uma empresa já cadastrada,
   selecione a empresa na lista e cadastre seu administrador.
2. O administrador usa o próprio e-mail e senha para acessar seu painel.
   Cadastre os destinatários pelo nome e ID de usuário no Ticketz.
3. Copie os dados da conta de leitura para o celular e configure filas e
   estados de cada destinatário.

A sessão do painel dura até oito horas. Sair ou reiniciar o backend encerra
a sessão. A manutenção por **Acessar como** exige a sessão de superadmin que
a iniciou e dura no máximo uma hora. Integrações de histórico continuam
usando o token Bearer da empresa. O token de histórico é independente do
token de publicação do ntfy e da conta de integração no Ticketz.

## Servidor ntfy por empresa e tópico por usuário

### Gerenciado pelo Netpush

Empresas novas usam o ntfy do Compose. O cadastro da empresa prepara o
token de publicação e o de cada usuário cria uma conta individual de leitura.
O serviço interno `provisioner` usa o CLI ntfy com PostgreSQL. A publicação e
a consulta de autorização seguem pela rede Docker para `http://ntfy:80`.

O nome tem a forma `prefixo-empresa-usuario-xxxxxxxxxxxx`. Defina
`ENV_TOPICO_PREFIXO` com 1 a 16 letras sem acentos, dígitos ou sublinhados.
O Netpush normaliza os nomes, encurta quando necessário para caber em 64
caracteres e gera 12 letras ou dígitos aleatórios. Cada permissão cobre o
tópico exato. Renomear a empresa preserva as assinaturas existentes.

No painel, copie servidor, usuário, senha e tópico. A senha só aparece
quando gerada. No app ntfy, cadastre a conta e assine o tópico. **Redefinir
senha de leitura** exige atualizar a senha no celular. **Gerar novo tópico**
revoga o acesso ao anterior e exige nova assinatura. Em caso de falha,
repita a operação pendente pelo painel.

Para migrar uma empresa existente, selecione cada destinatário, clique em
**Criar acesso individual** e configure o celular. Quando todas as contas
estiverem prontas, clique em **Ativar ntfy local**. Para voltar, use
**Usar servidor externo** e confira as assinaturas externas.

### Notificações no iOS

O ntfy gerenciado usa `NTFY_UPSTREAM_BASE_URL=https://ntfy.sh` por padrão
para ativar as notificações em segundo plano no app oficial do iPhone.
`URL_NTFY` determina a URL pública usada como `NTFY_BASE_URL`, que deve
coincidir com a URL de assinatura do dispositivo.

O serviço upstream recebe um pedido de consulta com o ID da notificação
e o hash do endereço do tópico. O iPhone consulta o servidor da empresa
para obter a prévia com suas credenciais de leitura. A prioridade máxima (5)
pode disparar alertas críticos no iOS. Consulte a documentação oficial do ntfy sobre
[notificações instantâneas no iOS](https://docs.ntfy.sh/config/#ios-instant-notifications).

Se a empresa usa um ntfy externo, configure o upstream no próprio servidor
ntfy (inclusive em instalações pelo EasyPanel). No Netpush gerenciado,
deixe explicitamente `NTFY_UPSTREAM_BASE_URL=` no `.env` para desativar
esse encaminhamento quando desejado. Veja as instruções de atualização,
segurança e teste no [guia de operação segura](ops/seguranca.md#notificações-instantâneas-no-ios).

### Servidor externo

Entre no Netpush com e-mail e senha e salve a URL base HTTPS do servidor
ntfy da empresa. O servidor deve ser acessível pelo Netpush e pelo celular,
com permissão para o Netpush publicar nos tópicos escolhidos. Sem uma URL
cadastrada, o Netpush registra a mensagem no histórico e aguarda a configuração
da empresa para publicar os próximos eventos.

Selecione um usuário e salve seu tópico. Cada usuário assina seu tópico no
mesmo servidor da empresa. Use um tópico privado ou difícil de adivinhar, pois
a notificação inclui uma prévia da mensagem. O tópico automático continua
disponível para usuários sem tópico personalizado.

[Como proteger os tópicos no servidor e no celular](ops/seguranca.md#ntfy-por-empresa).

A URL fica em `companies.ntfy_server_url` e é configurada por
`GET /api/company/ntfy` e `PUT /api/company/ntfy` com a sessão do administrador da empresa. Envie `serverUrl` e `publisherToken`.
Ao manter a URL, omitir o token conserva a credencial salva. Para ativar envio
sem credencial, envie explicitamente `allowAnonymous: true`. A API indica se há token salvo em `hasToken` e informa o modo de envio.
O tópico fica em `users.ntfy_topic` e é configurado por
`GET /api/users/:userId/ntfy` e `PUT /api/users/:userId/ntfy` com
`{"topic":"meu-topico"}`. Envie `{"topic":null}` para restaurar o tópico
automático. As rotas de cadastro usam a sessão do administrador.

### Filas e estados por usuário

No mesmo painel, preencha os IDs das filas do Ticketz separados por vírgula e
escolha **Aguardando** e **Em atendimento** de forma independente. A lista vazia
inclui todas as filas. Uma lista preenchida inclui somente
os IDs indicados. Com as duas opções desligadas, o usuário não recebe push
desses estados.

Ao editar um destinatário, marque **Administrador no Ticketz** para
aplicar as regras de envio de administradores. A opção **Receber mensagens
de tickets sem fila** inclui esses tickets além das filas selecionadas
e respeita as escolhas **Aguardando** e **Em atendimento**.

Em tickets aguardando, vale a fila do evento mesmo quando o ticket ainda não
tem responsável. Em atendimento, a fila também é aplicada, e o destinatário
precisa ser administrador ou responsável pelo ticket. A lista é cadastrada
manualmente por empresa no Netpush.

### Prioridade do tópico por usuário

No painel da empresa, selecione o usuário e abra **Preferências de notificação**.
Escolha **Prioridade do tópico** e clique em **Salvar preferências**.
O Netpush passa a enviar essa [prioridade](https://docs.ntfy.sh/publish/#message-priority)
nas próximas mensagens de tickets em espera e em atendimento, tanto no ntfy local
quanto no externo. A preferência acompanha o usuário ao trocar de tópico.
Não é preciso refazer a assinatura no celular.

**Padrão da instalação** segue `NTFY_PRIORITY` no `.env` (4 se ausente ou
inválido). Usuários novos e existentes começam com essa opção. Os níveis
são 1 (mínima), 2 (baixa), 3 (normal), 4 (alta) e 5 (máxima).
Para mudar apenas o padrão após a atualização, edite o `.env` e execute
`docker compose up -d --no-deps netpush`. Escolhas individuais permanecem fixas.

O endpoint `PUT /api/users/:userId/notification-preferences` recebe
`{"queues":[2,5],"notifyPending":true,"notifyOpen":false,"ntfyPriority":3}`.
Use `ntfyPriority: null` para restaurar o padrão ou omita o campo para manter
a preferência salva em `users.ntfy_priority`. A API usa uma lista
JSON e o PostgreSQL armazena os IDs na coluna existente `users.queues`
(`INT[]`) e os estados em `notify_pending` e `notify_open`.

### Link do ticket na notificação

O link usa `/tickets/<uuid>` no frontend do Ticketz. O Netpush procura
`ticket.uuid` e `message.ticket.uuid` no evento e consulta a API do Ticketz
quando o evento não traz um UUID. Se não encontrar um UUID válido, publica a
notificação sem link. O campo `uuidFonte` no log informa `socket`, `api` ou
`ausente`.

## Webhook da empresa

No painel da empresa, clique em **Configurar webhook**. Cadastre um endereço
HTTPS público e escolha os status **Em atendimento (open)** e **Aguardando
(pending)**. Informe os IDs das filas do Ticketz separados por vírgula ou
deixe a lista vazia para incluir todas as filas. A opção **Incluir tickets
sem fila** é independente dessa lista. O webhook considera mensagens de
qualquer atendente, como um administrador do Ticketz.

O Netpush envia um POST JSON por nova mensagem elegível, mesmo que o ntfy
esteja desativado. No n8n, leia o texto em `$json.body.content` e o link
do anexo em `$json.body.mediaUrl`. O corpo do POST inclui:

- `type` e `content` com o tipo e o texto completo ou a legenda recebida do Ticketz.
- `mediaUrl` com o link HTTPS informado pelo Ticketz, ou `null` quando indisponível.
  Links relativos são resolvidos com a URL pública do Ticketz, usando `/backend/`
  como base. O Netpush encaminha o link sem acessar o arquivo.
- `event` (`ticket.message.created`), `companyId` (ID no Ticketz),
  `ticketId`, `ticketUuid`, `ticketUrl`, `status`, `queueId`,
  `userId` (responsável), `contactId`, `whatsappId` (conexão do Ticketz),
  `messageId`, `preview` e `contactName`.
- `metadata` com `channel` e os dados disponíveis do ticket, da mensagem,
  da conexão, da fila, do responsável e do contato. Esses objetos incluem
  campos selecionados, como nomes, número, e-mail, datas e ID da mensagem
  citada. Campos indisponíveis aparecem como `null`.

No n8n, use `$json.body.whatsappId` para identificar a conexão e
`$json.body.metadata.from?.number` para localizar o contato no ERP.
Use os IDs da empresa e da mensagem para identificar a mensagem na
integração. Dados de sessão, credenciais e objetos brutos do Ticketz
ficam fora do payload.

Arquivos e mídia em base64 ficam fora do JSON. O Netpush descarta envios
cujo JSON exceda 1 MiB. Use um destino autorizado a receber essas informações.

A URL fica cifrada no banco. O envio bloqueia destinos privados e
redirecionamentos, tem prazo de cinco segundos e ocorre sem reenvio
automático. A troca do vínculo com a empresa no Ticketz pausa o webhook
até que o administrador revise os filtros e o reative.
