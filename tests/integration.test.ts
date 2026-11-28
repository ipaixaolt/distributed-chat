// Testes de integração: exigem a stack no ar (docker compose up -d) e passam pelo gateway Nginx.
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BASE, ChatClient, http, registerAndLogin } from "./client.js";

const run = Date.now().toString(36);
const u = (n: string) => `${n}_${run}@teste.com`; // identidade = e-mail
const clients: ChatClient[] = [];
afterAll(() => clients.forEach((c) => c.close()));

async function connect(name: string) {
  const token = await registerAndLogin(name);
  const c = new ChatClient(name, token);
  await c.connect();
  clients.push(c);
  return c;
}

describe("integração: front-end/gateway -> auth -> chat", () => {
  it("gateway serve o front-end estático", async () => {
    const res = await fetch(BASE + "/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<div id=\"app\">");
  });

  it("register -> login -> token é aceito pelo chat-service (auth + chat)", async () => {
    const name = u("ana");
    const token = await registerAndLogin(name);
    const conv = await http("/chat/conversations", { token });
    expect(conv.status).toBe(200);
    expect(conv.data).toMatchObject({ peers: [], groups: [] });
  });

  it("rejeita acesso sem token ou com token inválido", async () => {
    expect((await http("/chat/conversations")).status).toBe(401);
    expect((await http("/chat/conversations", { token: "lixo" })).status).toBe(401);

    const closeCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/ws?token=invalido");
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => {});
    });
    expect(closeCode).toBe(4401);
  });

  it("sugere pessoas por nome ou e-mail enquanto digita (sem listar o próprio usuário)", async () => {
    const tag = `sug${run}`;
    const me = await registerAndLogin(`${tag}_eu@teste.com`);
    await registerAndLogin(`${tag}_maria@teste.com`);
    await registerAndLogin(`${tag}_mario@teste.com`);

    const byPrefix = await http<{ users: { email: string; name: string }[] }>(`/auth/users?q=${tag}_mar`, { token: me });
    expect(byPrefix.status).toBe(200);
    expect(byPrefix.data.users.map((u) => u.email).sort()).toEqual([`${tag}_maria@teste.com`, `${tag}_mario@teste.com`]);

    const byName = await http<{ users: { email: string }[] }>(`/auth/users?q=${tag}_MARIA`, { token: me });
    expect(byName.data.users.map((u) => u.email)).toEqual([`${tag}_maria@teste.com`]);

    const self = await http<{ users: unknown[] }>(`/auth/users?q=${tag}_eu`, { token: me });
    expect(self.data.users).toHaveLength(0);
    expect((await http(`/auth/users?q=${tag}`)).status).toBe(401);

    // sem texto: lista as pessoas cadastradas (para criar conversas individuais)
    const all = await http<{ users: { email: string }[] }>("/auth/users?q=", { token: me });
    const emails = all.data.users.map((u) => u.email);
    expect(emails.length).toBeGreaterThan(0);
    expect(emails).not.toContain(`${tag}_eu@teste.com`);
  });

  it("login com senha errada retorna 401", async () => {
    const name = u("bia");
    await registerAndLogin(name);
    const res = await http("/auth/login", { body: { email: name, password: "errada" } });
    expect(res.status).toBe(401);
  });

  it("mensagem 1:1 em tempo real, persistida e com remetente forçado pelo servidor", async () => {
    const [a, b] = [await connect(u("caio")), await connect(u("duda"))];
    // tenta forjar o remetente: o servidor deve ignorar qualquer campo 'sender'
    a.ws.send(JSON.stringify({ type: "send", kind: "user", to: b.username, content: "oi duda", sender: "outro", clientId: "c1" }));

    const got = await b.waitFor((m) => m.type === "message");
    expect(got.message).toMatchObject({ sender: a.username, to: b.username, content: "oi duda", kind: "user" });
    expect(new Date(got.message.timestamp).getTime()).toBeGreaterThan(0);
    const ack = await a.waitFor((m) => m.type === "ack");
    expect(ack.clientId).toBe("c1");

    const hist = await http<{ messages: any[] }>(`/chat/history?kind=user&id=${encodeURIComponent(b.username)}`, {
      token: a.token,
    });
    expect(hist.data.messages.map((m) => m.content)).toContain("oi duda");
    const convs = await http<{ peers: { id: string; last: { content: string } | null }[] }>("/chat/conversations", {
      token: b.token,
    });
    const peer = convs.data.peers.find((p) => p.id === a.username);
    expect(peer?.last?.content).toBe("oi duda");
  });

  it("grupo 1:N: criação persistida, entrega a todos os membros e bloqueio de não-membro", async () => {
    const [a, b, c, outsider] = [
      await connect(u("eva")),
      await connect(u("fabio")),
      await connect(u("gabi")),
      await connect(u("hugo")),
    ];
    const created = await http<{ id: string; members: string[]; name: string }>("/chat/groups", {
      token: a.token,
      body: { name: "Grupo SD", members: [b.username, c.username] },
    });
    expect(created.status).toBe(201);
    expect(created.data.members).toHaveLength(3);
    const gid = created.data.id;

    await b.waitFor((m) => m.type === "group");
    a.send("group", gid, "bom dia, grupo");
    for (const member of [a, b, c]) {
      const m = await member.waitFor((x) => x.type === "message" && x.message.to === gid);
      expect(m.message.content).toBe("bom dia, grupo");
    }

    outsider.send("group", gid, "intruso");
    const err = await outsider.waitFor((m) => m.type === "error");
    expect(err.error).toMatch(/não participa/i);
    expect((await http(`/chat/history?kind=group&id=${gid}`, { token: outsider.token })).status).toBe(403);
    expect(err.error).toBeTruthy();

    const hist = await http<{ messages: any[] }>(`/chat/history?kind=group&id=${gid}`, { token: c.token });
    expect(hist.data.messages).toHaveLength(1);
  });

  it("APAGAR conversa 1:1 remove para todos (o outro lado é avisado em tempo real)", async () => {
    const a = await connect(u("iara"));
    const b = await connect(u("joel"));

    a.send("user", b.username, "vai ser apagada");
    await b.waitFor((m) => m.type === "message");

    const enc = encodeURIComponent(b.username);
    const del = await http(`/chat/conversations?kind=user&id=${enc}`, { method: "DELETE", token: a.token });
    expect(del.status).toBe(200);

    // quem não apagou também perde a conversa e é avisado
    const warned = await b.waitFor((m) => m.type === "cleared");
    expect(warned).toMatchObject({ kind: "user", id: a.username });
    for (const [who, other] of [[a, b], [b, a]] as const) {
      const hist = await http<{ messages: unknown[] }>(`/chat/history?kind=user&id=${encodeURIComponent(other.username)}`, {
        token: who.token,
      });
      expect(hist.data.messages).toHaveLength(0);
      const list = await http<{ peers: { id: string }[] }>("/chat/conversations", { token: who.token });
      expect(list.data.peers.find((p) => p.id === other.username)).toBeUndefined();
    }
    expect((await http(`/chat/conversations?kind=user&id=${enc}`, { method: "DELETE" })).status).toBe(401);
  });

  it("SAIR de grupo: some só para quem saiu; os demais seguem com o grupo", async () => {
    const [a, b, c] = [await connect(u("kaue")), await connect(u("lara")), await connect(u("malu"))];
    const g = await http<{ id: string }>("/chat/groups", {
      token: a.token,
      body: { name: "Saída", members: [b.username, c.username] },
    });
    const gid = g.data.id;
    a.send("group", gid, "antes de sair");
    await c.waitFor((m) => m.type === "message" && m.message.to === gid);

    const leave = await http(`/chat/conversations/leave?kind=group&id=${gid}`, { method: "POST", token: c.token });
    expect(leave.status).toBe(200);
    await c.waitFor((m) => m.type === "cleared" && m.id === gid);

    // quem saiu não vê mais o grupo nem consegue ler/escrever
    const mine = await http<{ groups: { id: string }[] }>("/chat/conversations", { token: c.token });
    expect(mine.data.groups.find((x) => x.id === gid)).toBeUndefined();
    expect((await http(`/chat/history?kind=group&id=${gid}`, { token: c.token })).status).toBe(403);
    c.send("group", gid, "não deveria entrar");
    expect((await c.waitFor((m) => m.type === "error")).error).toMatch(/não participa/i);

    // os demais continuam com o grupo, histórico e lista de membros atualizada
    const rest = await http<{ groups: { id: string; members: string[] }[] }>("/chat/conversations", { token: a.token });
    expect(rest.data.groups.find((x) => x.id === gid)?.members).toEqual([a.username, b.username]);
    // os demais recebem o aviso "fulano saiu" em tempo real e ele fica no histórico
    const left = await b.waitFor((m) => m.type === "message" && m.message.event?.type === "left");
    expect(left.message).toMatchObject({ to: gid, sender: c.username, event: { type: "left", user: c.username } });
    const hist = await http<{ messages: { content: string; event?: unknown }[] }>(`/chat/history?kind=group&id=${gid}`, {
      token: b.token,
    });
    expect(hist.data.messages.map((m) => (m.event ? "[saiu]" : m.content))).toEqual(["antes de sair", "[saiu]"]);
  });

  it("ADICIONAR pessoa ao grupo: entra em tempo real, mas não vê mensagens anteriores", async () => {
    const [a, b, novo] = [await connect(u("pam")), await connect(u("quim")), await connect(u("rita"))];
    const g = await http<{ id: string }>("/chat/groups", { token: a.token, body: { name: "Crescendo", members: [b.username] } });
    const gid = g.data.id;

    a.send("group", gid, "mensagem antiga");
    await b.waitFor((m) => m.type === "message" && m.message.content === "mensagem antiga");

    // quem não é membro não pode adicionar; membro pode
    const denied = await http(`/chat/groups/${gid}/members`, { token: novo.token, body: { members: [novo.username] } });
    expect(denied.status).toBe(403);
    const added = await http<{ members: string[] }>(`/chat/groups/${gid}/members`, {
      token: a.token,
      body: { members: [novo.username] },
    });
    expect(added.status).toBe(200);
    expect(added.data.members).toEqual([a.username, b.username, novo.username]);
    expect((await http(`/chat/groups/${gid}/members`, { token: a.token, body: { members: [novo.username] } })).status).toBe(400);

    // o novo participante é avisado e todos recebem "fulano foi adicionado" em tempo real
    const evt = await novo.waitFor((m) => m.type === "group" && m.group.id === gid);
    expect(evt.group.members).toHaveLength(3);
    for (const who of [a, b, novo]) {
      const aviso = await who.waitFor((m) => m.type === "message" && m.message.event?.type === "added");
      expect(aviso.message).toMatchObject({ to: gid, sender: a.username, event: { type: "added", user: novo.username } });
    }

    // o novo vê o grupo; do passado só o aviso da própria entrada (nenhuma mensagem anterior)
    const list = await http<{ groups: { id: string; last: { event?: { type: string } } | null }[] }>("/chat/conversations", {
      token: novo.token,
    });
    expect(list.data.groups.find((x) => x.id === gid)?.last?.event?.type).toBe("added");
    const label = (m: { content: string; event?: unknown }) => (m.event ? "[aviso]" : m.content);
    const before = await http<{ messages: { content: string; event?: unknown }[] }>(`/chat/history?kind=group&id=${gid}`, {
      token: novo.token,
    });
    expect(before.data.messages.map(label)).toEqual(["[aviso]"]);

    // depois de entrar, recebe e enxerga só as mensagens novas
    b.send("group", gid, "mensagem nova");
    const got = await novo.waitFor((m) => m.type === "message" && m.message.content === "mensagem nova");
    expect(got.message.to).toBe(gid);
    const after = await http<{ messages: { content: string; event?: unknown }[] }>(`/chat/history?kind=group&id=${gid}`, {
      token: novo.token,
    });
    expect(after.data.messages.map(label)).toEqual(["[aviso]", "mensagem nova"]);

    // os antigos continuam vendo tudo
    const old = await http<{ messages: { content: string; event?: unknown }[] }>(`/chat/history?kind=group&id=${gid}`, {
      token: a.token,
    });
    expect(old.data.messages.map(label)).toEqual(["mensagem antiga", "[aviso]", "mensagem nova"]);
  });

  it("APAGAR grupo remove para todos os membros", async () => {
    const [a, b] = [await connect(u("nina")), await connect(u("otto"))];
    const g = await http<{ id: string }>("/chat/groups", { token: a.token, body: { name: "Efêmero", members: [b.username] } });
    const gid = g.data.id;
    a.send("group", gid, "oi");
    await b.waitFor((m) => m.type === "message" && m.message.to === gid);

    expect((await http(`/chat/conversations?kind=group&id=${gid}`, { method: "DELETE", token: b.token })).status).toBe(200);
    await a.waitFor((m) => m.type === "cleared" && m.id === gid);
    for (const who of [a, b]) {
      const list = await http<{ groups: { id: string }[] }>("/chat/conversations", { token: who.token });
      expect(list.data.groups.find((x) => x.id === gid)).toBeUndefined();
    }
    expect((await http(`/chat/history?kind=group&id=${gid}`, { token: a.token })).status).toBe(404);
  });

  it("entrega entre réplicas diferentes via Redis Pub/Sub", async () => {
    // abre conexões até obter duas em réplicas distintas (least_conn tende a alternar)
    const pool: ChatClient[] = [];
    let pair: [ChatClient, ChatClient] | null = null;
    for (let i = 0; i < 12 && !pair; i++) {
      pool.push(await connect(u(`rep${i}`)));
      for (const x of pool) for (const y of pool) if (x !== y && x.instance !== y.instance) pair = [x, y];
    }
    expect(pair, "não foi possível conectar em duas réplicas distintas").not.toBeNull();
    const [x, y] = pair!;
    x.send("user", y.username, "cross-replica");
    const got = await y.waitFor((m) => m.type === "message" && m.message.content === "cross-replica");
    expect(got.message.sender).toBe(x.username);
  });
});
