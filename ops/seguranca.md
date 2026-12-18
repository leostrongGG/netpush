# Operação segura do Netpush

## Proteção das credenciais

1. Use senhas exclusivas e geradas por um gerenciador de senhas. O instalador
   exige pelo menos 12 caracteres para o superadmin. Em instalações antigas,
   confira `SUPERADMIN_PASSWORD` em terminal privado. Após trocar o valor
   no `.env`, recrie o backend com `docker compose up -d --no-deps --force-recreate netpush`.
   O mínimo de seis caracteres para administradores de empresa foi mantido
   por compatibilidade. Recomenda-se uma senha longa também nessas contas.
2. Para integrar cada empresa, crie a [conta netpush no Ticketz](../README.md#conta-netpush-no-ticketz).
   As senhas dos administradores de empresa do painel são armazenadas com
   scrypt e salt aleatório. A integração precisa recuperar as credenciais para
   renovar a sessão. A conta inicial fica no `.env`. As contas adicionais,
   os tokens de publicação salvos pelo Netpush e os cookies de renovação
   ficam cifrados com AES-256-GCM no banco do Netpush.
3. Preserve a `NTFY_ENCRYPTION_KEY` da instalação. Trocar a chave sem uma
   migração torna esses registros ilegíveis. Guarde os backups e a chave em
   locais protegidos e separados. Mantenha `.env` com modo 600. Quem controla
   o host, a API Docker ou o processo do backend pode ter acesso aos segredos
   necessários ao serviço. A cifra protege contra a leitura isolada do banco.
4. O histórico guarda prévias em texto e o ntfy pode manter mensagens em
   cache. Controle o acesso aos bancos, dumps e arquivos antigos. Revogue
   senhas e tokens compartilhados em suporte, mesmo que o servidor seja
   descartado, caso as contas permaneçam válidas em outros sistemas.

### Migração automática no primeiro início

Guarde os bancos e o `.env` antes da atualização. Inicie backend e frontend
da mesma revisão. O backend converte cookies antigos em registros cifrados
com o prefixo `v1:` e guarda somente o SHA-256 dos tokens aleatórios de
histórico em `companies.token`. As integrações mantêm o token original.
Uma versão anterior do backend não entende esses formatos. Para reverter
ao código antigo, restaure o backup compatível ou faça uma migração
específica. Avalie os dados gravados após o backup antes de restaurá-lo.

A sessão do superadmin pode emitir um novo token de histórico por
`POST /api/admin/companies/:companyId/history-token` com `{"confirm":true}`.
O ID é o do cadastro no Netpush. A troca invalida o token anterior de
imediato e devolve o novo valor uma vez. Armazene-o em um cofre de segredos.
O acesso por token fica limitado à consulta e marcação de leitura de
notificações da empresa.

### Isolamento e entrada de dados

- Use uma única instância do backend. A lista de sessões do painel fica
  em memória. A API exige o cookie `__Host-netpush` com Secure, HttpOnly e
  SameSite Strict junto com o identificador de sessão em `X-Netpush-Session`.
  O navegador mantém somente o identificador e o papel em sessionStorage.
  O logout revoga a sessão e a manutenção associada. O login limita tentativas
  por e-mail e por instância. Rajadas podem limitar outros logins por um minuto.
- O provisionador executa o binário fixo do ntfy por `execFile` com
  `shell: false`. A senha gerada é passada no ambiente do processo filho.
  Aceite só argumentos previstos para a operação. Ao estender o projeto,
  nunca concatene entradas externas em comandos ou consultas. Use listas
  de argumentos, validação por formato e parâmetros SQL.
- Preserve a porta 3333 em loopback, as redes internas, a separação dos
  papéis PostgreSQL e os limites dos containers. Mantenha o socket Docker
  fora dos serviços do Netpush. No proxy externo, evite registrar parâmetros
  de consulta, cabeçalhos de autenticação, cookies e corpos das requisições.
- O Ticketz interno aceita o nome do serviço Docker via HTTP. Para tráfego
  externo use HTTPS. O cliente HTTP do Ticketz não segue redirecionamentos.
  O envio ao ntfy externo exige HTTPS e verifica os endereços no momento
  da conexão. Só aprove servidores administrados por pessoas de confiança.

### Verificação após alterações

Com Node 24, Docker Compose e as dependências instaladas, execute na raiz
do repositório os comandos abaixo. O último teste usa PostgreSQL temporário
e as imagens construídas, sem portas publicadas, sem dados de produção e
sem conexão ao Ticketz. Ele cria duas contas de leitura, verifica entrega,
isolamento, rotação e revogação e remove os containers ao terminar.

```sh
npm --prefix backend ci --ignore-scripts
npm --prefix backend test
node --test provisioner/guards.test.mjs
docker compose build netpush frontend provisioner
python3 ops/testar_seguranca.py
```

Consulte também as recomendações da OWASP para [argumentos de comandos](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)
e [sessões web](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

## ntfy por empresa

No modo externo, cada empresa informa a URL HTTPS do ntfy no painel. Várias empresas podem
apontar para o mesmo servidor ou usar servidores próprios. O backend aceita
domínios com DNS público e certificado válido. Endereços internos, inclusive
endereços privados do Tailscale, e redirecionamentos ficam bloqueados. O ntfy
recebe o título, a prévia de até 120 caracteres de texto e o link com UUID.
Quem administra o servidor de destino tem acesso a esses dados.

O Netpush sugere um tópico por destinatário com sufixo aleatório. A empresa
pode personalizá-lo. Em servidor compartilhado use nomes distintos para todos
os destinatários de todas as empresas. O nome exato vincula a assinatura e as
permissões. O ntfy aceita tópicos sob demanda. O administrador do servidor ntfy
controla as permissões com a lista de acesso (ACL).

### Servidor com acesso administrativo

1. Escolha uma conta de publicação por empresa e uma conta de leitura por
   destinatário. Use contas comuns. Anote o tópico que aparece ao selecionar o
   destinatário no painel. Se o nome antigo foi divulgado, prefira um novo tópico
   aleatório para a mudança. As mensagens antigas podem continuar no cache.
2. Em uma instalação nova dedicada, habilite o banco de usuários do ntfy em
   armazenamento persistente com permissão de escrita para o serviço. Exemplo
   de trecho do arquivo server.yml, considerando o caminho interno do servidor
   ou container:

   ```yaml
   auth-file: "/var/lib/ntfy/user.db"
   auth-default-access: "deny-all"
   enable-login: true
   ```

   Se o servidor já usa um banco de autenticação, preserve a configuração
   existente. Em servidor compartilhado com tópicos públicos, alterar a regra
   global para deny-all pode bloquear assinaturas existentes. Restrinja os
   tópicos individualmente e revise regras anteriores, inclusive curingas.
   Aplique alterações do server.yml reiniciando o serviço ntfy conforme a instalação.
3. No servidor ntfy, substitua os nomes e o tópico pelos valores reais. Se
   usa Docker, execute os comandos no container que usa a configuração acima,
   por exemplo `docker exec -it NOME_DO_CONTAINER ntfy user add empresa1_envio`.
   Crie as contas uma vez. O CLI solicita as senhas de forma interativa.

   ```sh
   ntfy user add empresa1_envio
   ntfy user add empresa1_ana
   ntfy access empresa1_envio TOPICO_DA_ANA write-only
   ntfy access empresa1_ana TOPICO_DA_ANA read-only
   ntfy access everyone TOPICO_DA_ANA deny
   ntfy access
   ntfy token add empresa1_envio
   ```

   Repita as permissões por tópico e destinatário. O token da conta de envio
   serve para todos os tópicos autorizados daquela empresa. Mantenha esse token
   apenas no campo **Token de publicação do ntfy** do painel. O telefone usa
   a conta pessoal de leitura. Para revogar um aparelho ou colaborador, remova
   seu acesso no ntfy e confira as regras aplicáveis a outros usuários.

### Servidor externo compartilhado

Para cadastrar uma empresa em um servidor externo compartilhado:

1. Crie uma conta comum de publicação por empresa e conceda `write-only`
   aos tópicos dela. A convenção proposta é
   `empresa-<empresa>-<destinatario>`. Use um prefixo exclusivo se
   aplicar uma regra com curinga. Para manter um tópico já cadastrado no
   Netpush, conceda as permissões ao nome existente de forma explícita.
2. Crie uma conta comum de leitura por destinatário, com `read-only`
   apenas no tópico exato. No telefone, cadastre o usuário e a senha
   dessa conta para o servidor da empresa e assine o tópico correspondente.
3. Gere o token da conta de publicação no ntfy e salve-o na configuração
   da empresa no Netpush. Verifique a leitura anônima de cada tópico.
   Confirme com uma mensagem fictícia que o Netpush publica, o destinatário
   lê e outra conta comum não consegue ler o mesmo tópico. A consulta
   `GET /<tópico>/auth` sem credenciais verifica o bloqueio de leitura
   anônima. Ela não comprova permissão de escrita ou entrega.

Em caso de HTTP 429, confira nos logs qual limite foi atingido e qual IP
de origem o ntfy identifica atrás do proxy. A lista opcional
`NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS` controla isenções de limite
de requisições. As permissões do tópico continuam sendo aplicadas.

#### Conta compartilhada de leitura por empresa

Quando a empresa permite que todos os seus assinantes tenham acesso às
mesmas prévias, provisionar apenas duas contas no ntfy. A conta de envio
recebe `write-only` e seu token fica no Netpush. A conta de leitura
recebe `read-only` sobre o mesmo prefixo exclusivo. Por exemplo, a ACL da Empresa A pode cobrir
`empresa-a-*`. O administrador
cria os tópicos individuais com esse prefixo no painel do Netpush, e cada
colaborador assina o tópico desejado no celular. Não é necessário
criar nova ACL a cada tópico dentro do prefixo.

O filtro do Netpush define para quais tópicos a mensagem é publicada.
Qualquer pessoa com a credencial compartilhada pode assinar qualquer
tópico do prefixo. Para revogar acesso individual nesse modelo, é preciso
trocar a senha compartilhada e configurar os aparelhos autorizados
novamente. Use contas individuais com ACL exata se os atendimentos
precisarem ficar isolados entre funcionários.

### Provedor administrado ou servidor público

Use as opções do provedor para reservar e restringir o tópico, se disponíveis.
Confirme o bloqueio de leitura e escrita para anônimos e o suporte a um token
Bearer do ntfy. Se o provedor permitir apenas tópicos públicos, o administrador
pode optar pelo envio sem credencial no painel. O tópico automático dificulta
adivinhação. Quem o descobrir poderá ler as prévias ou publicar alertas se o
servidor conceder essas permissões. O login do Ticketz protege a abertura do
ticket separadamente.

### Configuração no telefone

1. No app ntfy, abra Configurações e procure Usuários ou Gerenciar usuários.
   Adicione a URL HTTPS completa da empresa e o usuário e senha de leitura
   criados no ntfy. Os rótulos variam entre Android, iOS e versões.
2. Toque em **+**, escolha outro servidor quando necessário e selecione a
   mesma URL e conta. Cole o tópico exato exibido no painel. Se já assinava
   anonimamente, ajuste a conta da assinatura ou refaça a assinatura com login.
3. No Netpush, abra o destinatário e clique em **Verificar leitura anônima**.
   A consulta GET /<tópico>/auth verifica somente leitura anônima. Confira
   também a ACL de escrita, a identidade do destinatário e o recebimento
   de uma mensagem sem dados pessoais. Trocar um tópico exige atualizar
   permissões e assinatura.

### Comportamento do envio

A publicação com token exige resposta 401 ou 403 à consulta de leitura
anônima antes de cada envio. HTTP 200, indisponibilidade, timeout ou resposta
inesperada suspendem aquela publicação. Verifique falhas no log do backend.
O histórico do Netpush continua registrando a mensagem. Não há reenvio
automático. A verificação depende do servidor e do proxy responderem corretamente
ao endpoint de autorização. O envio sem credencial é uma opção explícita para
novos cadastros e permanece ativo nos cadastros antigos até a migração.

O backend cifra o token com AES-256-GCM e vincula o resultado à empresa e à URL.
Trocar o servidor exige um novo token ou a confirmação do envio público.
Para rotacionar o token, crie outro, atualize o painel, confirme o recebimento
e revogue o anterior no ntfy. A troca de NTFY_ENCRYPTION_KEY exige recadastrar
os tokens se não houver migração dos dados cifrados.

Referências oficiais do ntfy para [permissões e tokens](https://docs.ntfy.sh/config/#access-control),
[publicação autenticada](https://docs.ntfy.sh/publish/#authentication) e
[assinatura no celular](https://docs.ntfy.sh/subscribe/phone/).

### Notificações instantâneas no iOS

O app oficial do ntfy depende do caminho ntfy.sh, Firebase e APNs para
receber sinais de novas notificações em segundo plano. Ative esse caminho
no servidor ntfy responsável pelos tópicos da empresa. A publicação do
Netpush usa a prioridade alta (4) por padrão no campo JSON
`priority`. A entrega pelo iOS também depende da conexão e das preferências
do aparelho. Os alertas críticos que ignoram o modo silencioso ou o Foco
exigem autorização especial da Apple e comportamento compatível do app.
Se a versão instalada oferecer a opção **Critical alerts for max priority**,
o usuário pode ajustar esse comportamento nas configurações do ntfy ou
do tópico quando recebe mensagens de prioridade 5.
[Manual do ntfy](https://docs.ntfy.sh/config/#ios-instant-notifications) e
[documentação da Apple](https://developer.apple.com/documentation/usernotifications/unauthorizationoptions/criticalalert).

Para alterar a prioridade padrão das novas notificações, configure
`NTFY_PRIORITY` no `.env` do Netpush. Aceita números de 1 a 5 e os
nomes `min`, `low`, `default`, `high`, `max` e `urgent`.
O valor vazio ou inválido usa 4. Para alertas sonoros convencionais,
experimente 3. A prioridade 4 é alta e 5 é a máxima, que pode gerar
alertas críticos no iOS. O comportamento do som depende do app e
das configurações do aparelho. Depois da atualização do projeto, alterações
no `.env` exigem recriar apenas o backend com `docker compose up -d --no-deps netpush`.
O painel permite definir a **Prioridade do tópico** para cada usuário ou
restaurar o **Padrão da instalação**. A escolha individual tem precedência
sobre o ambiente e vale a partir da próxima publicação.
O ntfy continua enviando pedidos de consulta ao upstream para publicações
de qualquer prioridade. [Prioridades do ntfy](https://docs.ntfy.sh/publish/#message-priority).

#### Configuração do servidor

No ntfy gerenciado pelo Compose, o upstream oficial vem habilitado por
padrão. No `.env` do Netpush, use a URL pública do serviço em `URL_NTFY`.
O Compose a repassa ao ntfy como `NTFY_BASE_URL`. A URL deve usar HTTPS,
sem caminho ou barra final, e ser igual ao servidor cadastrado no telefone.
Se o serviço está rodando, aplique após atualizar o projeto com
`docker compose up -d --no-deps ntfy`.

No EasyPanel, abra o serviço ntfy da empresa e configure estas variáveis
no ambiente do serviço. Substitua o domínio ilustrativo pelo domínio real.

```dotenv
NTFY_BASE_URL=https://ntfy.example.com
NTFY_UPSTREAM_BASE_URL=https://ntfy.sh
NTFY_AUTH_DEFAULT_ACCESS=deny-all
NTFY_BEHIND_PROXY=true
```

O binário utiliza `NTFY_BASE_URL` ou a opção `base-url` do arquivo
`server.yml`. Uma variável genérica `BASE_URL` só tem efeito se a
plataforma a repassar para a configuração do ntfy. Preserve o banco,
as contas, tokens e ACLs existentes e reaplique o serviço no EasyPanel.

O upstream precisa de DNS e saída TCP 443 para `ntfy.sh`. Os clientes
iOS também precisam alcançar o HTTPS público do servidor da empresa.
`NTFY_VISITOR_REQUEST_LIMIT_EXEMPT_HOSTS` isenta visitantes de limites
de requisições recebidas pelo ntfy local e não controla o firewall de saída.
Evite ampliar essa lista para solucionar problemas de APNs.

O encaminhamento ocorre para as publicações elegíveis do servidor,
inclusive quando não há assinante iOS no tópico. Se ntfy.sh retornar
HTTP 429, confira os limites da conta upstream. Só configure
`NTFY_UPSTREAM_ACCESS_TOKEN` se for necessário autenticar no upstream, com
um token emitido pelo próprio upstream. Guarde-o como segredo do servidor.
Para desativar essa integração no Compose, defina explicitamente
`NTFY_UPSTREAM_BASE_URL=` no `.env` e reaplique ntfy.

#### Dados enviados ao upstream

O código da versão 2.38.4 cria um POST de corpo vazio cujo caminho contém
o SHA-256 de `base-url/tópico`. O cabeçalho `X-Poll-ID` identifica a
notificação armazenada localmente. O servidor upstream recebe também
informações usuais de rede, como o IP de origem, horário e versão do ntfy.
O hash permite correlacionar publicações do mesmo tópico e pode ser
calculado por quem souber ou adivinhar a URL completa. Preserve os tópicos
aleatórios e as ACLs.

O conteúdo das mensagens, títulos, anexos, links e credenciais locais de
leitura ou publicação permanece no fluxo entre Netpush, ntfy próprio e
cliente autorizado. Um token opcional emitido pelo upstream autentica
somente o encaminhamento. O cache local permite ao app consultar a
notificação quando receber o sinal. Evite desativar o cache.
[Código de encaminhamento na versão 2.38.4](https://github.com/binwiederhier/ntfy/blob/v2.38.4/server/server.go).

#### Validação e diagnóstico

1. No Compose, confira a conectividade de dentro do serviço.

   ```sh
   docker compose exec -T ntfy printenv NTFY_BASE_URL NTFY_UPSTREAM_BASE_URL
   docker compose exec -T ntfy wget -T 12 -q -O - https://ntfy.sh/v1/health
   docker compose logs -f --since 5m ntfy
   ```

   No EasyPanel, execute o comando `wget` no terminal do próprio serviço
   ntfy e acompanhe os logs desse serviço. A resposta de saúde deve indicar
   `healthy: true`. Em caso de falha, confira DNS, certificados, proxy de
   saída e regras de encaminhamento do Docker.

2. Selecione um tópico de teste privado e preserve a ACL. No iPhone,
   adicione o domínio HTTPS público e a conta de leitura com permissão
   para o tópico. Refaça a assinatura se ela já existia. Habilite
   notificações, banners e sons e deixe o app em segundo plano ou bloqueie
   a tela. Evite encerrá-lo à força durante o primeiro teste.

3. Em outro terminal, use uma conta de publicação autorizada no tópico.
   Este exemplo solicita a senha de forma interativa. Use um tópico de
   teste e uma mensagem fictícia.

   ```bash
   read -r -p "URL HTTPS do servidor ntfy: " NTFY_URL_TESTE
   read -r -p "Tópico de teste: " NTFY_TOPICO_TESTE
   read -r -p "Usuário publicador: " NTFY_USUARIO_TESTE
   curl --fail-with-body --user "$NTFY_USUARIO_TESTE" \
     -H 'Title: Teste iOS' -H 'Priority: 4' \
     --data 'Notificacao de teste Netpush' \
     -- "${NTFY_URL_TESTE%/}/${NTFY_TOPICO_TESTE}"
   ```

   Se a conta usa um token de publicação, forneça-o pelo cabeçalho
   Authorization Bearer em terminal privado ou envie uma mensagem de
   teste pelo fluxo Ticketz/Netpush. A resposta da publicação deve
   indicar um evento `message` com prioridade 4 nesse exemplo. Verifique também que
   o acesso anônimo ao endpoint de autorização do tópico retorna
   401 ou 403.

4. O iPhone deve receber um aviso em segundo plano e recuperar o texto
   do servidor próprio. Se houver apenas o aviso genérico, confira o
   HTTPS, a URL exata da assinatura, a conta de leitura e o cache.
   Se o aviso não aparecer, confira também o modo Foco, o estado do app
   e a conexão do telefone.

5. Caso o log padrão não seja suficiente, use temporariamente
   `NTFY_LOG_LEVEL=debug` e reaplique o ntfy. No Compose é possível executar
   `NTFY_LOG_LEVEL=debug docker compose up -d --no-deps ntfy`.
   Nos logs, procure `Publishing poll request` e
   `Unable to publish poll request`. O primeiro indica uma tentativa,
   e o segundo registra falha de encaminhamento, inclusive respostas
   HTTP 429 do upstream. Volte ao nível `info` após o diagnóstico.
   Proteja os logs detalhados, que podem conter identificadores de tópicos
   e mensagens.

O teste automatizado `python3 ops/testar_seguranca.py` usa um upstream
simulado na rede interna, com dados fictícios. Ele verifica as prioridades
por usuário em eventos simulados de tickets abertos e pendentes, retorno ao padrão,
cache acessível pelo leitor autorizado, corpo vazio do poll request, hash
do tópico, ID e ausência de credenciais locais no encaminhamento.

## Migração do PostgreSQL

Em uma instalação nova, o Compose inicializa `netpush_db` e `ntfy_db` no
mesmo volume PostgreSQL com usuários distintos. Para atualizar o volume
legado com banco `netpush`, faça backup do banco e do .env. Preserve os
segredos e `DB_NAME=netpush` antes da primeira execução do configurador.
Adicione URL_NTFY, ENV_TOPICO_PREFIXO e a lista opcional de IPs conforme
.env.example. O configurador preserva o nome existente em NETPUSH_DB.

```sh
python3 ops/configurar.py
docker compose build netpush frontend provisioner
docker compose up -d --no-deps --wait postgres
docker compose exec -T postgres sh -ec 'psql -X -U netpush -d "$POSTGRES_DB" -f /docker-entrypoint-initdb.d/netpush.sql'
docker compose up -d --no-build --wait
docker compose ps
curl -fsS http://127.0.0.1:3333/api/health
```

O PostgreSQL aceita TCP com SCRAM para cada conta apenas em seu banco.
O administrador local usa o socket Unix dentro do container. Preserve o
arquivo pg_hba.conf e a montagem da inicialização. Inclua ambos os bancos
e o .env no plano de backup. A conta ntfy_app é usada pelo serviço ntfy
e pelo provisionador privado com a mesma versão do CLI. A API recebe
somente a chave interna do provisionador e a credencial do próprio banco.

O backend roda como node, com raiz somente para leitura, limite de memória e
processos, e porta 3333 publicada em 127.0.0.1. O nginx do painel expõe a API
via HTTPS pelo proxy. A sessão de administrador é necessária para cadastros.
O token de integração continua disponível para o histórico de notificações.
