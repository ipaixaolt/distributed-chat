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

## Arquitetura

```mermaid
flowchart LR
    B[Navegador<br/>Vue 3] -->|HTTP e WebSocket| G[Gateway Nginx<br/>:8080<br/>least_conn]
    G -->|/auth/*| A1[auth-service<br/>réplica 1]
    G -->|/auth/*| A2[auth-service<br/>réplica 2]
    G -->|/chat/* e /ws| C1[chat-service<br/>réplica 1]
    G -->|/chat/* e /ws| C2[chat-service<br/>réplica 2]
    G -->|/chat/* e /ws| C3[chat-service<br/>réplica 3]
    A1 & A2 --> PG[(PostgreSQL<br/>usuários)]
    C1 & C2 & C3 --> MG[(MongoDB<br/>mensagens e grupos)]
    C1 & C2 & C3 <-->|Pub/Sub| R[(Redis)]
    C1 & C2 & C3 -.->|valida destinatário| A1
```

| Componente | Função | Tecnologia |
|---|---|---|
| **gateway** | Serve o front-end, balanceia as requisições e faz proxy do WebSocket | Nginx |
| **auth-service** (2 réplicas) | Cadastro, login (JWT), consulta e busca de usuários | Node 22, TypeScript, Fastify, PostgreSQL |
| **chat-service** (3 réplicas) | Mensagens, grupos, histórico e WebSocket em tempo real | Node 22, TypeScript, Fastify, `ws`, MongoDB, Redis |
| **frontend** | Interface do usuário | Vue 3, Vite, TypeScript |

### Como as réplicas se mantêm sincronizadas
As réplicas do chat **não guardam estado de conversa**: o login é um JWT que qualquer réplica valida e o
histórico fica no MongoDB. Cada usuário conecta por WebSocket em uma réplica qualquer. Quando uma
mensagem chega, a réplica a grava no MongoDB e a publica no canal `chat:events` do Redis, já com a
lista de destinatários. **Todas** as réplicas recebem o evento e o entregam aos destinatários que estão
conectados nela. Por isso uma pessoa conectada na réplica 1 conversa normalmente com outra na réplica 3.

### Decisões de projeto
- **Redis Pub/Sub** para distribuir eventos entre réplicas, em vez de afinidade de sessão: qualquer réplica atende qualquer usuário, e a queda de uma não exige migração de estado.
- **`least_conn`** no balanceamento: conexões WebSocket são longas, então distribuir por número de conexões abertas equilibra melhor que rodízio.
- **PostgreSQL para usuários** (dados relacionais, unicidade do e-mail) e **MongoDB para mensagens** (escrita e leitura rápidas por conversa), como o enunciado recomenda.
- **O remetente vem sempre do token**, nunca do corpo da mensagem, para impedir que alguém se passe por outra pessoa.
- **O chat valida o destinatário no auth-service** (HTTP), o que integra os dois serviços.
- **Apagar vale para todos; sair vale só para quem saiu.** Em grupo, sair remove a pessoa da lista de participantes.
- **Quem entra num grupo não vê o passado.** O servidor guarda o instante da entrada e filtra o histórico e a prévia a partir dele.
- **Timeout de conexão de 2 s no Nginx**: com uma réplica fora do ar, ele desiste rápido e tenta a próxima (o padrão de 60 s deixava usuários esperando quase 19 s).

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

**Requisitos:** Docker com Docker Compose. Para os testes: Node 22 ou superior.

```bash
# 1. subir tudo (primeira vez demora alguns minutos por causa do build)
docker compose up -d --build
docker compose ps          # confira: 2 auth, 3 chat, gateway, postgres, mongo, redis

# 2. criar contas de demonstração (pessoa1@chat.com ... pessoa10@chat.com, senha 123)
cd tests
npm install
npm run seed
```

Abra **http://localhost:8080**.

Para simular várias pessoas, use contextos separados (navegadores diferentes, ou janelas normal e
anônima). Abas do mesmo navegador compartilham o login.

Para ver em qual réplica você está, passe o mouse sobre o avatar do canto superior esquerdo.

```bash
docker compose logs -f chat        # acompanhar logs
docker compose down                # parar (mantém os dados)
docker compose down -v             # parar e apagar os bancos
```

> **Windows com WSL:** rode os comandos `docker` no terminal do WSL, ou prefixe com `wsl`.
> O teste de queda de réplica chama `wsl docker ...`, então deve ser executado a partir do Windows.

### Ajustar o número de réplicas
O padrão é 3 réplicas do chat. O Nginx resolve os endereços das réplicas ao iniciar, por isso é
preciso reiniciá-lo depois de escalar:

```bash
docker compose up -d --scale chat=2 --no-recreate
docker compose restart gateway
```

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
