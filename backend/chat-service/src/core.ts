import { randomUUID } from "node:crypto";

export type Kind = "user" | "group";

export interface Message {
  id: string;
  conv: string; // "a:b" (ordenado) para 1:1, id do grupo para 1:N
  kind: Kind;
  sender: string;
  to: string; // username destino (1:1) ou id do grupo
  content: string;
  timestamp: string; // ISO-8601
  /**
   * Mensagem de sistema do grupo ("fulano foi adicionado" / "fulano saiu").
   * `sender` é quem executou a ação; `event.user` é a pessoa afetada.
   */
  event?: { type: "added" | "left"; user: string };
}

export interface Group {
  id: string;
  name: string;
  members: string[];
  createdBy: string;
  createdAt: string;
}

export interface Store {
  saveMessage(m: Message): Promise<void>;
  /** Histórico em ordem cronológica; `after` oculta mensagens anteriores a esse instante (ISO). */
  history(conv: string, limit: number, after?: string): Promise<Message[]>;
  lastMessage(conv: string): Promise<Message | null>;
  /** "Sair da conversa" é por usuário: guarda o instante a partir do qual ele passa a ver mensagens. */
  clearConversation(user: string, conv: string, at: string): Promise<void>;
  /** "Apagar conversa" (para todos): remove mensagens e marcações de limpeza da conversa. */
  deleteConversationData(conv: string): Promise<void>;
  deleteGroup(id: string): Promise<void>;
  /** Remove o participante e devolve o grupo atualizado (null se não existir). */
  removeGroupMember(id: string, user: string): Promise<Group | null>;
  /** Acrescenta participantes (sem duplicar) e devolve o grupo atualizado. */
  addGroupMembers(id: string, users: string[]): Promise<Group | null>;
  clearedAt(user: string, conv: string): Promise<string | null>;
  clearedMap(user: string): Promise<Map<string, string>>;
  peersOf(user: string): Promise<string[]>;
  createGroup(g: Group): Promise<void>;
  getGroup(id: string): Promise<Group | null>;
  groupsOf(user: string): Promise<Group[]>;
}

export type BusEvent =
  | { type: "message"; message: Message; recipients: string[] }
  | { type: "group"; group: Group; recipients: string[] }
  | { type: "cleared"; kind: Kind; id: string; recipients: string[] };

/** Barramento entre réplicas (Redis Pub/Sub em produção). */
export interface Bus {
  publish(e: BusEvent): Promise<void>;
  onEvent(handler: (e: BusEvent) => void): void;
}

export interface UserDirectory {
  exists(username: string, token?: string): Promise<boolean>;
}

export class ChatError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export const MAX_CONTENT = 2000;

export function convId(kind: Kind, a: string, b: string): string {
  return kind === "group" ? b : [a, b].sort().join(":");
}

export class ChatCore {
  constructor(
    private store: Store,
    private bus: Bus,
    private users: UserDirectory,
    private newId: () => string = randomUUID,
    private now: () => Date = () => new Date()
  ) {}

  async send(
    sender: string,
    input: { kind: unknown; to: unknown; content: unknown },
    token?: string
  ): Promise<Message> {
    const { kind } = input;
    if (kind !== "user" && kind !== "group") throw new ChatError("Tipo de conversa inválido.");
    if (typeof input.to !== "string" || !input.to) throw new ChatError("Destinatário inválido.");
    const to = kind === "user" ? input.to.trim().toLowerCase() : input.to;
    if (typeof input.content !== "string") throw new ChatError("Mensagem inválida.");
    const content = input.content.trim();
    if (!content) throw new ChatError("Mensagem vazia.");
    if (content.length > MAX_CONTENT) throw new ChatError(`Mensagem excede ${MAX_CONTENT} caracteres.`);

    let recipients: string[];
    if (kind === "user") {
      if (to === sender) throw new ChatError("Não é possível enviar mensagem para si mesmo.");
      if (!(await this.users.exists(to, token))) throw new ChatError("Usuário destinatário não existe.", 404);
      recipients = [sender, to];
    } else {
      const group = await this.store.getGroup(to);
      if (!group) throw new ChatError("Grupo não encontrado.", 404);
      if (!group.members.includes(sender)) throw new ChatError("Você não participa deste grupo.", 403);
      recipients = group.members;
    }

    const message: Message = {
      id: this.newId(),
      conv: convId(kind, sender, to),
      kind,
      sender,
      to,
      content,
      timestamp: this.now().toISOString(),
    };

    await this.store.saveMessage(message);
    await this.bus.publish({ type: "message", message, recipients });
    return message;
  }

  async createGroup(creator: string, name: unknown, members: unknown, token?: string): Promise<Group> {
    if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 50) {
      throw new ChatError("Nome do grupo deve ter de 1 a 50 caracteres.");
    }
    if (!Array.isArray(members) || members.some((m) => typeof m !== "string")) {
      throw new ChatError("Lista de participantes inválida.");
    }
    const all = [...new Set<string>([creator, ...(members as string[]).map((m) => m.trim().toLowerCase())])];
    if (all.length < 2) throw new ChatError("Um grupo precisa de ao menos 2 participantes.");
    if (all.length > 200) throw new ChatError("Limite de 200 participantes por grupo.");

    const checks = await Promise.all(all.map((u) => (u === creator ? true : this.users.exists(u, token))));
    const missing = all.filter((_, i) => !checks[i]);
    if (missing.length) throw new ChatError(`Usuários inexistentes: ${missing.join(", ")}`, 404);

    const group: Group = {
      id: this.newId(),
      name: name.trim(),
      members: all,
      createdBy: creator,
      createdAt: this.now().toISOString(),
    };
    await this.store.createGroup(group);
    await this.bus.publish({ type: "group", group, recipients: all });
    return group;
  }

  async history(user: string, kind: unknown, id: unknown, limit = 200): Promise<Message[]> {
    if ((kind !== "user" && kind !== "group") || typeof id !== "string" || !id) {
      throw new ChatError("Parâmetros inválidos.");
    }
    if (kind === "group") {
      const group = await this.store.getGroup(id);
      if (!group) throw new ChatError("Grupo não encontrado.", 404);
      if (!group.members.includes(user)) throw new ChatError("Você não participa deste grupo.", 403);
    }
    const conv = convId(kind, user, kind === "user" ? id.trim().toLowerCase() : id);
    const after = await this.store.clearedAt(user, conv);
    return this.store.history(conv, limit, after ?? undefined);
  }

  /**
   * Adiciona pessoas a um grupo. Quem entra só enxerga as mensagens enviadas
   * a partir do momento da entrada (o histórico anterior continua oculto).
   */
  async addMembers(user: string, groupId: unknown, members: unknown, token?: string): Promise<Group> {
    if (typeof groupId !== "string" || !groupId) throw new ChatError("Grupo inválido.");
    if (!Array.isArray(members) || !members.length || members.some((m) => typeof m !== "string")) {
      throw new ChatError("Informe quem deve ser adicionado.");
    }
    const group = await this.memberGroup(user, groupId);

    const fresh = [...new Set((members as string[]).map((m) => m.trim().toLowerCase()))].filter(
      (m) => m && !group.members.includes(m)
    );
    if (!fresh.length) throw new ChatError("Essas pessoas já estão no grupo.");
    if (group.members.length + fresh.length > 200) throw new ChatError("Limite de 200 participantes por grupo.");

    const checks = await Promise.all(fresh.map((u) => this.users.exists(u, token)));
    const missing = fresh.filter((_, i) => !checks[i]);
    if (missing.length) throw new ChatError(`Usuários inexistentes: ${missing.join(", ")}`, 404);

    const updated = await this.store.addGroupMembers(groupId, fresh);
    if (!updated) throw new ChatError("Grupo não encontrado.", 404);

    // Marca a entrada: o histórico só aparece para o novo participante a partir de agora.
    // O limite fica 1 ms antes para que o aviso "foi adicionado" já seja visível para ele.
    const joinedAt = new Date(this.now().getTime() - 1).toISOString();
    await Promise.all(fresh.map((u) => this.store.clearConversation(u, groupId, joinedAt)));

    await this.bus.publish({ type: "group", group: updated, recipients: updated.members });
    for (const added of fresh) {
      await this.announce(updated, user, { type: "added", user: added });
    }
    return updated;
  }

  /** Registra e transmite um aviso do sistema no grupo, para os participantes atuais. */
  private async announce(group: Group, actor: string, event: NonNullable<Message["event"]>): Promise<void> {
    const message: Message = {
      id: this.newId(),
      conv: group.id,
      kind: "group",
      sender: actor,
      to: group.id,
      content: "",
      timestamp: this.now().toISOString(),
      event,
    };
    await this.store.saveMessage(message);
    await this.bus.publish({ type: "message", message, recipients: group.members });
  }

  private parseTarget(kind: unknown, id: unknown): { kind: Kind; id: string } {
    if ((kind !== "user" && kind !== "group") || typeof id !== "string" || !id) {
      throw new ChatError("Parâmetros inválidos.");
    }
    return { kind, id: kind === "user" ? id.trim().toLowerCase() : id };
  }

  private async memberGroup(user: string, id: string): Promise<Group> {
    const group = await this.store.getGroup(id);
    if (!group) throw new ChatError("Grupo não encontrado.", 404);
    if (!group.members.includes(user)) throw new ChatError("Você não participa deste grupo.", 403);
    return group;
  }

  /** APAGAR conversa: remove as mensagens (e o grupo, se for o caso) para TODOS os participantes. */
  async deleteConversation(user: string, kind: unknown, rawId: unknown): Promise<void> {
    const t = this.parseTarget(kind, rawId);
    if (t.kind === "group") {
      const group = await this.memberGroup(user, t.id);
      await this.store.deleteConversationData(group.id);
      await this.store.deleteGroup(group.id);
      await this.bus.publish({ type: "cleared", kind: "group", id: group.id, recipients: group.members });
      return;
    }
    if (t.id === user) throw new ChatError("Conversa inválida.");
    await this.store.deleteConversationData(convId("user", user, t.id));
    // cada lado enxerga a conversa pelo e-mail do outro
    await this.bus.publish({ type: "cleared", kind: "user", id: t.id, recipients: [user] });
    await this.bus.publish({ type: "cleared", kind: "user", id: user, recipients: [t.id] });
  }

  /**
   * SAIR da conversa: some só para quem saiu.
   * Em grupo, o usuário deixa de ser participante; em 1:1, a conversa é apagada só para ele.
   */
  async leaveConversation(user: string, kind: unknown, rawId: unknown): Promise<void> {
    const t = this.parseTarget(kind, rawId);
    const now = this.now().toISOString();

    if (t.kind === "group") {
      await this.memberGroup(user, t.id);
      const updated = await this.store.removeGroupMember(t.id, user);
      await this.store.clearConversation(user, t.id, now);
      await this.bus.publish({ type: "cleared", kind: "group", id: t.id, recipients: [user] });
      if (updated && updated.members.length === 0) {
        await this.store.deleteConversationData(t.id);
        await this.store.deleteGroup(t.id);
      } else if (updated) {
        // os demais participantes veem a lista de membros atualizada e o aviso de saída
        await this.bus.publish({ type: "group", group: updated, recipients: updated.members });
        await this.announce(updated, user, { type: "left", user });
      }
      return;
    }

    if (t.id === user) throw new ChatError("Conversa inválida.");
    await this.store.clearConversation(user, convId("user", user, t.id), now);
    // avisa as outras sessões abertas do mesmo usuário (outras abas/dispositivos)
    await this.bus.publish({ type: "cleared", kind: "user", id: t.id, recipients: [user] });
  }

  /** Conversas do usuário, cada uma com a última mensagem (para a prévia da lista). */
  async conversations(user: string): Promise<{
    peers: Array<{ id: string; last: Message | null }>;
    groups: Array<Group & { last: Message | null }>;
  }> {
    const [peerIds, groups] = await Promise.all([this.store.peersOf(user), this.store.groupsOf(user)]);
    const [peers, groupsWithLast] = await Promise.all([
      Promise.all(peerIds.map(async (id) => ({ id, last: await this.store.lastMessage(convId("user", user, id)) }))),
      Promise.all(groups.map(async (g) => ({ ...g, last: await this.store.lastMessage(g.id) }))),
    ]);
    // conversas apagadas pelo usuário só reaparecem se chegar mensagem posterior ao apagamento
    const cleared = await this.store.clearedMap(user);
    const visible = (conv: string, last: Message | null) => {
      const at = cleared.get(conv);
      return !at || (last !== null && last.timestamp > at);
    };
    return {
      peers: peers.filter((p) => visible(convId("user", user, p.id), p.last)),
      // Grupo: quem é participante sempre o vê, mas a prévia não pode mostrar
      // mensagens anteriores à entrada da pessoa no grupo.
      groups: groupsWithLast.map((g) => {
        const at = cleared.get(g.id);
        return at && g.last && g.last.timestamp <= at ? { ...g, last: null } : g;
      }),
    };
  }
}
