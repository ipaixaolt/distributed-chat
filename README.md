# Chat Distribuído

Sistema de chat em tempo real com arquitetura distribuída, desenvolvido para o Trabalho Final de
Sistemas Distribuídos (CEFET-MG, 2026/1).

Usuários se cadastram, conversam em tempo real (1:1) e em grupos (1:N), e o histórico fica
persistido. O sistema roda com **várias réplicas** atrás de um **balanceador de carga** e continua
funcionando quando uma réplica cai.

- Mensagens 1:1 e em grupos, entregues por WebSocket
- Grupos com criação, adição de pessoas (sem acesso ao histórico anterior), saída e exclusão
- Avisos no grupo ("fulano foi adicionado", "fulano saiu")
- Histórico persistido e recuperado automaticamente após queda de conexão
- Busca de pessoas cadastradas com sugestões enquanto se digita
- Interface responsiva, inspirada no WhatsApp Web

## Visão geral

O sistema é formado por:

- **gateway** (Nginx): entrada única em `localhost:8080`. Serve a tela e distribui as requisições entre as réplicas.
- **auth-service** (2 réplicas): cadastro e login.
- **chat-service** (3 réplicas): mensagens, grupos e tempo real por WebSocket. As réplicas trocam eventos pelo Redis.
- **frontend**: a tela, feita em Vue 3.
- **Bancos:** PostgreSQL (usuários), MongoDB (mensagens e grupos) e Redis (comunicação entre as réplicas do chat).

Tecnologias: TypeScript (Node 22 e Fastify), Vue 3 com Vite e Docker Compose.
## Estrutura do repositório

```
.
├── backend/
│   ├── auth-service/        cadastro, login, busca de usuários
│   │   └── src/             app.ts (rotas), service.ts (regras), db.ts (PostgreSQL), index.ts
│   └── chat-service/        mensagens, grupos, WebSocket
│       └── src/             app.ts (rotas e WS), core.ts (regras), hub.ts (conexões),
│                            infra.ts (MongoDB, Redis, auth), index.ts
├── frontend/                interface Vue 3 + Vite
│   └── src/                 LoginView, ChatView, PersonList, Avatar, useChat (estado e WebSocket)
├── gateway/                 Dockerfile e nginx.conf
├── tests/                   integração, carga, queda de réplica e contas de demonstração
└── docker-compose.yml       orquestra tudo
```

## Como executar

**Requisitos:** Docker com Docker Compose, e Node 22 ou superior (para os testes). A porta **8080** precisa estar livre.

### 1. Subir os containers

Na raiz do repositório (a primeira vez demora alguns minutos por causa do build):

```bash
docker compose up -d --build
docker compose ps
```

O `ps` deve listar 9 containers: 2 `auth`, 3 `chat`, `gateway`, `postgres`, `mongo` e `redis`.

### 2. Criar contas de demonstração

```bash
cd tests
npm install
npm run seed
```

O `seed` cria `pessoa1@chat.com` até `pessoa10@chat.com`, todas com a senha `123`. Também é possível
se cadastrar pela própria tela.



### 3. Usar o chat no navegador

Com os containers no ar, abra **http://localhost:8080**. Quem serve a tela é o gateway (Nginx), então
não é preciso rodar nada além do passo 1.

**Entrar.** A primeira tela é o login. Use `pessoa1@chat.com` e a senha `123` (contas do passo 2) ou
clique em **Cadastre-se**, no fim do formulário, para criar uma conta nova (e-mail, nome e senha com no
mínimo 3 caracteres). Do mesmo jeito, **Entrar** volta para o login.

**A tela do chat.** As conversas ficam na barra lateral à esquerda e a conversa aberta, à direita. No
celular, aparece uma tela por vez, com uma seta para voltar.

**Conversar com alguém.**
1. No topo da barra lateral, clique no ícone de balão com "+" (**Nova conversa**).
2. A lista mostra as pessoas cadastradas. Digite para filtrar por nome ou e-mail.
3. Clique em uma pessoa: a conversa abre e você já pode escrever na caixa de baixo.

**Criar um grupo.** No mesmo painel, clique em **Novo grupo**, escolha os participantes, dê um nome
(opcional) e confirme no botão verde.

**Menu de cada conversa.** Os três pontinhos, na lista ou no cabeçalho da conversa, oferecem:
- **Adicionar pessoas** (só em grupos): quem entra não vê as mensagens anteriores;
- **Sair**: a conversa some só para você (em grupo, você deixa de ser participante);
- **Apagar**: remove a conversa e as mensagens para todos os participantes.

**Simular várias pessoas.** Cada pessoa precisa de um navegador diferente, porque o login fica guardado
no navegador e **abas do mesmo navegador compartilham a mesma conta**. Por exemplo:

| Pessoa | Onde abrir |
|---|---|
| `pessoa1@chat.com` | Chrome (janela normal) |
| `pessoa2@chat.com` | Edge (janela normal) |
| `pessoa3@chat.com` | janela anônima do Chrome ou do Edge |

Duas janelas anônimas do mesmo navegador também compartilham o login entre si.

**Ver em qual réplica você está.** Veja o texto "Conectado · réplica ..." logo abaixo do seu nome, no canto superior esquerdo. Pessoas
diferentes costumam cair em réplicas diferentes, e as mensagens chegam mesmo assim.

**Alterar a tela (opcional).** Para editar o front-end e ver a mudança na hora, sem refazer o build, deixe
os containers no ar e rode o servidor de desenvolvimento do Vite em outro terminal:

```bash
cd frontend
npm install
npm run dev
```

Abra **http://localhost:5173**. Essa versão encaminha as chamadas de login, mensagens e WebSocket para o
gateway em `localhost:8080`, então o back-end precisa estar no ar. Sem ele, a tela de login abre, mas o
login falha com "Não foi possível conectar ao servidor". Para que uma mudança de tela passe a valer na
porta 8080, refaça a imagem do gateway: `docker compose up -d --build gateway`.
### 4. Rodar os testes

Os testes unitários não precisam dos containers:

```bash
cd backend/auth-service
npm install
npm test

cd ../chat-service
npm install
npm test
```

Os de integração, carga e queda precisam dos containers no ar (passo 1):

```bash
cd tests
npm install
npm run integration     # integração: front-end estático, auth -> chat, 1:1, grupos, entre réplicas
npm run load            # carga: 100 usuários e 20 grupos (resultado em tests/results/)
npm run failover        # queda de uma réplica do chat e de uma do auth
```

Esses testes criam contas temporárias. Para removê-las depois:

```bash
docker compose exec -T postgres psql -U chat -d auth_db -c "DELETE FROM users WHERE email LIKE '%@carga.test' OR email LIKE '%@teste.com';"
```

### 5. Derrubar uma réplica (simular falha)

Com algumas pessoas conversando, veja em cada navegador, logo abaixo do nome (canto superior esquerdo),
o texto "Conectado · réplica 0b2311462a37". Esse número é o ID do container. Descubra qual container
corresponde ao ID da pessoa que você quer derrubar:

```bash
docker ps --format "table {{.ID}}\t{{.Names}}"
```

Derrube esse container (o nome tem o formato `chat-distribuido-chat-N`):

```bash
docker stop chat-distribuido-chat-1
```

No navegador de quem estava nessa réplica, o texto sob o nome fica vermelho ("Reconectando...") e aparece
a faixa amarela "Reconectando ao servidor...". Em cerca de 1 a 3 segundos a conexão volta sozinha, em outra
réplica: surge a faixa verde "Conexão restabelecida" e o ID sob o nome muda. As mensagens enviadas durante
a queda aparecem pelo histórico. Quem estava em outras réplicas não percebe nada.

### 6. Reconectar (religar a réplica)

```bash
docker start chat-distribuido-chat-1
```

Em geral isso basta: a réplica volta a receber novas conexões. Se ela religar e continuar sem receber
ninguém, reinicie o gateway para o Nginx reaprender os endereços (`docker compose restart gateway`).
Atenção: reiniciar o gateway derruba por um instante a conexão de todos os navegadores, que reconectam
sozinhos.

### 7. Parar

```bash
docker compose down        # mantém os dados
docker compose down -v     # apaga também os bancos de dados
```

> **Windows com WSL:** se o Docker roda no WSL, execute os comandos `docker` no terminal do WSL ou
> prefixe cada um com `wsl` (por exemplo, `wsl docker compose up -d --build`). O `npm run failover`
> chama `wsl docker ...` internamente, então deve ser executado no PowerShell do Windows. As
> `node_modules` instaladas no Windows não servem no WSL (e vice-versa): reinstale onde for rodar.
## API

Todas as rotas passam pelo gateway (`http://localhost:8080`). As rotas protegidas exigem o cabeçalho
`Authorization: Bearer <token>`.

### auth-service

| Método | Rota | Descrição |
|---|---|---|
| `POST` | `/auth/register` | Cadastra `{ email, name, password }` (senha com no mínimo 3 caracteres) |
| `POST` | `/auth/login` | Autentica `{ email, password }` e devolve `{ token, email, name }` |
| `GET` | `/auth/users/:email` | Dados de um usuário (usada também pelo chat para validar destinatários) |
| `GET` | `/auth/users?q=` | Pessoas cadastradas; com `q`, filtra por nome ou e-mail (exclui o próprio usuário) |

### chat-service

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/chat/conversations` | Conversas do usuário, cada uma com a última mensagem |
| `GET` | `/chat/history?kind=user\|group&id=` | Histórico de uma conversa |
| `POST` | `/chat/groups` | Cria grupo `{ name, members: [emails] }` |
| `POST` | `/chat/groups/:id/members` | Adiciona pessoas `{ members: [emails] }` |
| `POST` | `/chat/conversations/leave?kind=&id=` | **Sair**: some só para quem saiu |
| `DELETE` | `/chat/conversations?kind=&id=` | **Apagar**: remove para todos os participantes |
| `GET` | `/health` | Estado e réplica (também em `/health/chat` e `/health/auth` pelo gateway) |

### WebSocket

Conexão: `ws://localhost:8080/ws?token=<JWT>` (token inválido encerra com código `4401`).

| Sentido | Quadro | Descrição |
|---|---|---|
| cliente -> servidor | `{ "type": "send", "kind": "user"\|"group", "to": "...", "content": "...", "clientId": "..." }` | Envia mensagem (até 2000 caracteres) |
| servidor -> cliente | `{ "type": "ready", "user", "instance" }` | Conexão aceita e réplica que atende |
| servidor -> cliente | `{ "type": "ack", "clientId", "id" }` | Mensagem gravada |
| servidor -> cliente | `{ "type": "message", "message": { id, kind, sender, to, content, timestamp, event? } }` | Mensagem nova, ou aviso do grupo (`event`) |
| servidor -> cliente | `{ "type": "group", "group": { id, name, members } }` | Grupo criado ou atualizado |
| servidor -> cliente | `{ "type": "cleared", "kind", "id" }` | Conversa apagada ou abandonada |
| servidor -> cliente | `{ "type": "error", "error" }` | Erro de validação |

## Testes

| Tipo | Como rodar | O que cobre |
|---|---|---|
| **Unitários** | `cd backend/auth-service && npm install && npm test`<br>`cd backend/chat-service && npm install && npm test` | 9 testes no auth (cadastro, login, hash, JWT, busca) e 20 no chat (mensagens, grupos, histórico, apagar, sair, adicionar) |
| **Integração** | `cd tests && npm run integration` | 12 testes pelo gateway: front-end estático, auth -> chat, 1:1, grupos, remetente forçado, apagar, sair, adicionar, entrega entre réplicas diferentes |
| **Carga** | `cd tests && npm run load` | 100 usuários e 20 grupos simultâneos (configurável com `USERS`, `GROUPS`, `MSGS`) |
| **Queda de réplica** | `cd tests && npm run failover` (no Windows) | Derruba uma réplica do chat e uma do auth durante o uso |

Os testes de integração, carga e queda exigem a stack no ar. Eles criam contas temporárias
(`@teste.com` e `@carga.test`); para removê-las:

```bash
docker compose exec -T postgres psql -U chat -d auth_db \
  -c "DELETE FROM users WHERE email LIKE '%@carga.test' OR email LIKE '%@teste.com';"
```

Os resultados de carga e queda são gravados em `tests/results/` (não versionado).

### Resultados medidos

**Escalabilidade horizontal**: 100 usuários, 20 grupos, 10 mensagens por usuário, 5000 entregas esperadas. Em todas as execuções: 100% das entregas e 1000/1000 mensagens persistidas.

| Réplicas do chat | Conexões por réplica | Latência p50 | Latência p95 | Vazão (entregas/s) |
|---|---|---|---|---|
| 1 | 100 | 1139 ms | 1183 ms | 2842 |
| 2 | 51 e 49 | 551 ms | 688 ms | 4005 |
| 3 | 33, 36 e 31 | 523 ms | 760 ms | 4302 |

Passar de 1 para 2 réplicas reduziu a latência pela metade. De 2 para 3 o ganho foi pequeno:
o gerador de carga (um único processo) e a máquina que executa todos os containers passam a ser o limite.

**Queda de réplica**: 60 usuários em 12 grupos enviando mensagens; uma réplica do chat (com 22 usuários) e uma do auth derrubadas.

| Métrica | Resultado |
|---|---|
| Usuários que reconectaram | 22 de 22 |
| Tempo para reconectar | p50 de 1,1 s, p95 e máximo de 2,9 s |
| Mensagens confirmadas pelo servidor que se perderam | 0 (1556 confirmadas, 1556 persistidas) |
| Recebimento em tempo real | 98,3% (o restante é recuperado pelo histórico) |
| Logins durante a queda do auth | 299 com sucesso, 0 falhas |

## Limitações conhecidas
- PostgreSQL, MongoDB, Redis e o Nginx têm uma única instância: a replicação cobre a aplicação (auth e chat), não os bancos nem o gateway.
- Não há HTTPS.
- Durante uma queda de conexão, o envio fica desabilitado no front-end até reconectar; o histórico é recuperado depois.
