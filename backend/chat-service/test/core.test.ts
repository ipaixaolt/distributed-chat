import { beforeEach, describe, expect, it } from "vitest";
import {
  ChatCore,
  convId,
  type Bus,
  type BusEvent,
  type Group,
  type Message,
  type Store,
  type UserDirectory,
} from "../src/core.js";
import { Hub } from "../src/hub.js";

class MemoryStore implements Store {
  messages: Message[] = [];
  groups: Group[] = [];
  async saveMessage(m: Message) {
    this.messages.push(m);
  }
  cleared = new Map<string, string>();
  async history(conv: string, limit: number, after?: string) {
    return this.messages.filter((m) => m.conv === conv && (!after || m.timestamp > after)).slice(-limit);
  }
  async clearConversation(user: string, conv: string, at: string) {
    this.cleared.set(`${user}|${conv}`, at);
  }
  async deleteConversationData(conv: string) {
    this.messages = this.messages.filter((m) => m.conv !== conv);
    for (const k of [...this.cleared.keys()]) if (k.endsWith(`|${conv}`)) this.cleared.delete(k);
  }
  async deleteGroup(id: string) {
    this.groups = this.groups.filter((g) => g.id !== id);
  }
  async addGroupMembers(id: string, us: string[]) {
    const g = this.groups.find((x) => x.id === id);
    if (!g) return null;
    for (const u of us) if (!g.members.includes(u)) g.members.push(u);
    return g;
  }
  async removeGroupMember(id: string, user: string) {
    const g = this.groups.find((x) => x.id === id);
    if (!g) return null;
    g.members = g.members.filter((m) => m !== user);
    return g;
  }
  async clearedAt(user: string, conv: string) {
    return this.cleared.get(`${user}|${conv}`) ?? null;
  }
  async clearedMap(user: string) {
    const out = new Map<string, string>();
    for (const [k, v] of this.cleared) if (k.startsWith(`${user}|`)) out.set(k.slice(user.length + 1), v);
    return out;
  }
  async lastMessage(conv: string) {
    return this.messages.filter((m) => m.conv === conv).at(-1) ?? null;
  }
  async peersOf(user: string) {
    const s = new Set<string>();
    for (const m of this.messages) {
      if (m.kind === "user" && (m.sender === user || m.to === user)) s.add(m.sender === user ? m.to : m.sender);
    }
    return [...s];
  }
  async createGroup(g: Group) {
    this.groups.push(g);
  }
  async getGroup(id: string) {
    return this.groups.find((g) => g.id === id) ?? null;
  }
  async groupsOf(user: string) {
    return this.groups.filter((g) => g.members.includes(user));
  }
}

class MemoryBus implements Bus {
  events: BusEvent[] = [];
  handlers: Array<(e: BusEvent) => void> = [];
  async publish(e: BusEvent) {
    this.events.push(e);
    this.handlers.forEach((h) => h(e));
  }
  onEvent(h: (e: BusEvent) => void) {
    this.handlers.push(h);
  }
}

const users: UserDirectory = { exists: async (u) => ["alice", "bob", "carol"].includes(u) };

// texto curto para comparar histórico: mensagens de sistema viram "tipo:usuário"
const label = (m: Message) => (m.event ? `${m.event.type}:${m.event.user}` : m.content);

describe("ChatCore (unitário)", () => {
  let store: MemoryStore;
  let bus: MemoryBus;
  let core: ChatCore;

  beforeEach(() => {
    store = new MemoryStore();
    bus = new MemoryBus();
    let n = 0;
    core = new ChatCore(store, bus, users, () => `id-${++n}`, () => new Date("2026-01-01T10:00:00Z"));
  });

  it("persiste mensagem 1:1 com data/hora e publica para remetente e destinatário", async () => {
    const m = await core.send("alice", { kind: "user", to: "bob", content: "  oi  " });
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0]).toMatchObject({
      id: "id-1",
      sender: "alice",
      to: "bob",
      content: "oi",
      timestamp: "2026-01-01T10:00:00.000Z",
      conv: "alice:bob",
    });
    expect(m.conv).toBe(convId("user", "bob", "alice"));
    expect(bus.events[0]).toMatchObject({ type: "message", recipients: ["alice", "bob"] });
  });

  it("rejeita mensagem vazia, longa, para si mesmo ou para usuário inexistente", async () => {
    await expect(core.send("alice", { kind: "user", to: "bob", content: "   " })).rejects.toThrow();
    await expect(core.send("alice", { kind: "user", to: "bob", content: "x".repeat(2001) })).rejects.toThrow();
    await expect(core.send("alice", { kind: "user", to: "alice", content: "oi" })).rejects.toThrow();
    await expect(core.send("alice", { kind: "user", to: "zzz", content: "oi" })).rejects.toMatchObject({ status: 404 });
    expect(store.messages).toHaveLength(0);
  });

  it("cria grupo com nome, participantes e data; inclui o criador", async () => {
    const g = await core.createGroup("alice", "Turma SD", ["bob", "carol", "bob"]);
    expect(g.members).toEqual(["alice", "bob", "carol"]);
    expect(g.name).toBe("Turma SD");
    expect(g.createdAt).toBe("2026-01-01T10:00:00.000Z");
    expect(store.groups).toHaveLength(1);
    expect(bus.events[0]).toMatchObject({ type: "group", recipients: ["alice", "bob", "carol"] });
  });

  it("não cria grupo com usuário inexistente ou sem participantes", async () => {
    await expect(core.createGroup("alice", "G", ["zzz"])).rejects.toMatchObject({ status: 404 });
    await expect(core.createGroup("alice", "G", [])).rejects.toThrow();
    await expect(core.createGroup("alice", "", ["bob"])).rejects.toThrow();
  });

  it("mensagem de grupo (1:N) é entregue a todos os membros; não-membro é barrado", async () => {
    const g = await core.createGroup("alice", "G", ["bob", "carol"]);
    await core.send("alice", { kind: "group", to: g.id, content: "olá grupo" });
    expect(bus.events.at(-1)).toMatchObject({ recipients: ["alice", "bob", "carol"] });

    const outsider = new ChatCore(store, bus, users);
    await expect(outsider.send("zed", { kind: "group", to: g.id, content: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(core.history("zed", "group", g.id)).rejects.toMatchObject({ status: 403 });
  });

  it("histórico 1:1 é o mesmo nos dois sentidos", async () => {
    await core.send("alice", { kind: "user", to: "bob", content: "a" });
    await core.send("bob", { kind: "user", to: "alice", content: "b" });
    const h1 = await core.history("alice", "user", "bob");
    const h2 = await core.history("bob", "user", "alice");
    expect(h1.map((m) => m.content)).toEqual(["a", "b"]);
    expect(h2).toEqual(h1);
  });

  it("lista conversas (pares e grupos) do usuário", async () => {
    await core.send("alice", { kind: "user", to: "bob", content: "a" });
    await core.createGroup("carol", "G", ["alice"]);
    const c = await core.conversations("alice");
    expect(c.peers.map((p) => p.id)).toEqual(["bob"]);
    expect(c.peers[0].last?.content).toBe("a");
    expect(c.groups.map((g) => g.name)).toEqual(["G"]);
    expect(c.groups[0].last).toBeNull();
  });

  describe("apagar (para todos) e sair (só para quem saiu)", () => {
    let tick: ChatCore;
    beforeEach(() => {
      let t = 0; // relógio que avança, para ordenar mensagens e saídas
      tick = new ChatCore(store, bus, users, () => `id-${t}`, () => new Date(Date.UTC(2026, 0, 1, 10, 0, t++)));
    });

    it("APAGAR 1:1 remove as mensagens e a conversa para os dois lados", async () => {
      await tick.send("alice", { kind: "user", to: "bob", content: "oi" });
      await tick.send("bob", { kind: "user", to: "alice", content: "oi de volta" });

      await tick.deleteConversation("alice", "user", "bob");

      expect(store.messages).toHaveLength(0);
      expect((await tick.conversations("alice")).peers).toEqual([]);
      expect((await tick.conversations("bob")).peers).toEqual([]);
      expect(await tick.history("bob", "user", "alice")).toEqual([]);
      const cleared = bus.events.filter((e) => e.type === "cleared");
      expect(cleared).toEqual([
        { type: "cleared", kind: "user", id: "bob", recipients: ["alice"] },
        { type: "cleared", kind: "user", id: "alice", recipients: ["bob"] },
      ]);
    });

    it("APAGAR grupo remove grupo e mensagens para todos os membros; não-membro é barrado", async () => {
      const g = await tick.createGroup("alice", "G", ["bob", "carol"]);
      await tick.send("bob", { kind: "group", to: g.id, content: "oi grupo" });

      await expect(tick.deleteConversation("zed", "group", g.id)).rejects.toMatchObject({ status: 403 });
      await tick.deleteConversation("alice", "group", g.id);

      expect(store.groups).toHaveLength(0);
      expect(store.messages).toHaveLength(0);
      for (const u of ["alice", "bob", "carol"]) expect((await tick.conversations(u)).groups).toEqual([]);
      expect(bus.events.at(-1)).toMatchObject({ type: "cleared", kind: "group", recipients: ["alice", "bob", "carol"] });
      await expect(tick.deleteConversation("alice", "group", g.id)).rejects.toMatchObject({ status: 404 });
    });

    it("SAIR de grupo: some só para quem saiu e os demais seguem com o grupo atualizado", async () => {
      const g = await tick.createGroup("alice", "G", ["bob", "carol"]);
      await tick.send("bob", { kind: "group", to: g.id, content: "oi grupo" });

      await tick.leaveConversation("carol", "group", g.id);

      expect((await tick.conversations("carol")).groups).toEqual([]);
      await expect(tick.history("carol", "group", g.id)).rejects.toMatchObject({ status: 403 });
      await expect(tick.send("carol", { kind: "group", to: g.id, content: "x" })).rejects.toMatchObject({ status: 403 });

      expect((await tick.conversations("alice")).groups.map((x) => x.members)).toEqual([["alice", "bob"]]);
      // os demais veem o histórico e o aviso "carol saiu"
      expect((await tick.history("bob", "group", g.id)).map(label)).toEqual(["oi grupo", "left:carol"]);
      expect(bus.events.some((e) => e.type === "group" && e.recipients.join() === "alice,bob")).toBe(true);
      expect(bus.events.at(-1)).toMatchObject({
        type: "message",
        message: { sender: "carol", kind: "group", event: { type: "left", user: "carol" } },
        recipients: ["alice", "bob"], // quem saiu não recebe o próprio aviso
      });
      expect(bus.events.some((e) => e.type === "cleared" && e.recipients.join() === "carol")).toBe(true);
    });

    it("quando o último participante sai, o grupo é removido", async () => {
      const g = await tick.createGroup("alice", "G", ["bob"]);
      await tick.leaveConversation("alice", "group", g.id);
      await tick.leaveConversation("bob", "group", g.id);
      expect(store.groups).toHaveLength(0);
    });

    it("SAIR de 1:1 apaga só para quem saiu; a conversa reaparece só com mensagens novas", async () => {
      await tick.send("alice", { kind: "user", to: "bob", content: "antiga" });
      await tick.leaveConversation("alice", "user", "bob");

      expect((await tick.conversations("alice")).peers).toEqual([]);
      expect(await tick.history("alice", "user", "bob")).toEqual([]);
      expect((await tick.conversations("bob")).peers.map((p) => p.id)).toEqual(["alice"]);
      expect(await tick.history("bob", "user", "alice")).toHaveLength(1);
      expect(store.messages).toHaveLength(1); // nada é apagado do banco

      await tick.send("bob", { kind: "user", to: "alice", content: "nova" });
      expect((await tick.conversations("alice")).peers.map((p) => p.id)).toEqual(["bob"]);
      expect((await tick.history("alice", "user", "bob")).map((m) => m.content)).toEqual(["nova"]);
    });

    it("ADICIONAR pessoa: entra no grupo mas não vê o que foi enviado antes", async () => {
      const g = await tick.createGroup("alice", "G", ["bob"]);
      await tick.send("alice", { kind: "group", to: g.id, content: "antes 1" });
      await tick.send("bob", { kind: "group", to: g.id, content: "antes 2" });

      const updated = await tick.addMembers("alice", g.id, ["Carol"]);
      expect(updated.members).toEqual(["alice", "bob", "carol"]);
      expect(bus.events.filter((e) => e.type === "group").at(-1)).toMatchObject({
        recipients: ["alice", "bob", "carol"],
      });
      // aviso "carol foi adicionado" para todos, inclusive para ela
      expect(bus.events.at(-1)).toMatchObject({
        type: "message",
        message: { sender: "alice", kind: "group", event: { type: "added", user: "carol" } },
        recipients: ["alice", "bob", "carol"],
      });

      // carol vê o grupo; do passado só existe o aviso da própria entrada
      const list = await tick.conversations("carol");
      expect(list.groups.map((x) => x.id)).toEqual([g.id]);
      expect(list.groups[0].last?.event).toEqual({ type: "added", user: "carol" });
      expect((await tick.history("carol", "group", g.id)).map(label)).toEqual(["added:carol"]);

      // depois de entrar, recebe e vê as novas mensagens (e nenhuma anterior)
      const m = await tick.send("bob", { kind: "group", to: g.id, content: "depois" });
      expect(bus.events.at(-1)).toMatchObject({ recipients: ["alice", "bob", "carol"] });
      expect((await tick.history("carol", "group", g.id)).map(label)).toEqual(["added:carol", "depois"]);
      expect((await tick.conversations("carol")).groups[0].last?.id).toBe(m.id);

      // quem já estava continua vendo tudo
      expect((await tick.history("alice", "group", g.id)).map(label)).toEqual(["antes 1", "antes 2", "added:carol", "depois"]);
      expect((await tick.conversations("alice")).groups[0].last?.content).toBe("depois");
    });

    it("ADICIONAR várias pessoas gera um aviso para cada uma", async () => {
      const many: UserDirectory = { exists: async (u) => ["alice", "bob", "carol", "dave"].includes(u) };
      let t = 0;
      const c = new ChatCore(store, bus, many, () => `m-${t}`, () => new Date(Date.UTC(2026, 0, 1, 10, 0, t++)));

      const g = await c.createGroup("alice", "G", ["bob"]);
      await c.addMembers("alice", g.id, ["carol", "dave"]);

      const avisos = (await c.history("alice", "group", g.id)).filter((m) => m.event).map(label);
      expect(avisos).toEqual(["added:carol", "added:dave"]);
      // quem entrou na mesma operação vê os avisos de entrada, mas nada anterior
      await c.send("alice", { kind: "group", to: g.id, content: "oi a todos" });
      expect((await c.history("dave", "group", g.id)).map(label)).toEqual(["added:carol", "added:dave", "oi a todos"]);
    });

    it("ADICIONAR valida: só membro adiciona; sem duplicados; usuário precisa existir", async () => {
      const g = await tick.createGroup("alice", "G", ["bob"]);
      await expect(tick.addMembers("carol", g.id, ["alice"])).rejects.toMatchObject({ status: 403 });
      await expect(tick.addMembers("alice", g.id, ["bob"])).rejects.toThrow(/já estão/);
      await expect(tick.addMembers("alice", g.id, ["zzz"])).rejects.toMatchObject({ status: 404 });
      await expect(tick.addMembers("alice", g.id, [])).rejects.toThrow();
      await expect(tick.addMembers("alice", "inexistente", ["carol"])).rejects.toMatchObject({ status: 404 });
    });

    it("quem saiu e é adicionado de novo não recupera o histórico antigo", async () => {
      const g = await tick.createGroup("alice", "G", ["bob", "carol"]);
      await tick.send("alice", { kind: "group", to: g.id, content: "do passado" });
      await tick.leaveConversation("carol", "group", g.id);
      await tick.send("alice", { kind: "group", to: g.id, content: "enquanto fora" });

      await tick.addMembers("alice", g.id, ["carol"]);
      expect((await tick.history("carol", "group", g.id)).map(label)).toEqual(["added:carol"]);
      await tick.send("bob", { kind: "group", to: g.id, content: "voltei" });
      expect((await tick.history("carol", "group", g.id)).map(label)).toEqual(["added:carol", "voltei"]);
    });

    it("valida parâmetros", async () => {
      await expect(tick.deleteConversation("alice", "xx", "bob")).rejects.toThrow();
      await expect(tick.leaveConversation("alice", "group", "inexistente")).rejects.toMatchObject({ status: 404 });
      await expect(tick.leaveConversation("alice", "user", "alice")).rejects.toThrow();
    });
  });

  it("normaliza destinatário e participantes para minúsculas (e-mails)", async () => {
    const mailUsers: UserDirectory = { exists: async (u) => ["alice@x.com", "bob@x.com"].includes(u) };
    const c2 = new ChatCore(store, bus, mailUsers, () => "id", () => new Date());
    const m = await c2.send("alice@x.com", { kind: "user", to: " Bob@X.com ", content: "oi" });
    expect(m.to).toBe("bob@x.com");
    const g = await c2.createGroup("alice@x.com", "G", ["BOB@x.com"]);
    expect(g.members).toEqual(["alice@x.com", "bob@x.com"]);
  });
});

describe("Hub", () => {
  it("entrega só aos destinatários conectados nesta réplica", () => {
    const hub = new Hub();
    const got: Record<string, string[]> = { alice: [], bob: [], eve: [] };
    for (const u of Object.keys(got)) hub.add(u, { readyState: 1, send: (d) => got[u].push(d) });
    const message: Message = { id: "1", conv: "g", kind: "group", sender: "alice", to: "g", content: "x", timestamp: "t" };
    const sent = hub.deliver({ type: "message", message, recipients: ["alice", "bob", "ausente"] });
    expect(sent).toBe(2);
    expect(got.alice).toHaveLength(1);
    expect(got.bob).toHaveLength(1);
    expect(got.eve).toHaveLength(0);
  });

  it("remove conexões e atualiza contagem", () => {
    const hub = new Hub();
    const c = { readyState: 1, send: () => {} };
    hub.add("a", c);
    expect(hub.count()).toBe(1);
    hub.remove("a", c);
    hub.remove("a", c);
    expect(hub.count()).toBe(0);
  });
});
