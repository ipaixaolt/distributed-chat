import { Redis } from "ioredis";
import { MongoClient, type Collection } from "mongodb";
import type { Bus, BusEvent, Group, Message, Store, UserDirectory } from "./core.js";

const CHANNEL = "chat:events";

export class RedisBus implements Bus {
  private pub: Redis;
  private sub: Redis;
  private handlers: Array<(e: BusEvent) => void> = [];

  constructor(url: string) {
    this.pub = new Redis(url);
    this.sub = new Redis(url);
    this.sub.subscribe(CHANNEL).catch((err) => console.error("redis subscribe", err));
    this.sub.on("message", (_ch, raw) => {
      try {
        const e = JSON.parse(raw) as BusEvent;
        for (const h of this.handlers) h(e);
      } catch (err) {
        console.error("evento inválido no redis", err);
      }
    });
  }

  async publish(e: BusEvent): Promise<void> {
    await this.pub.publish(CHANNEL, JSON.stringify(e));
  }

  onEvent(handler: (e: BusEvent) => void): void {
    this.handlers.push(handler);
  }
}

export class MongoStore implements Store {
  private messages!: Collection<any>;
  private groups!: Collection<any>;
  private clears!: Collection<any>;

  constructor(private client: MongoClient, private dbName: string) {}

  async init(): Promise<void> {
    await this.client.connect();
    const db = this.client.db(this.dbName);
    this.messages = db.collection("messages");
    this.groups = db.collection("groups");
    this.clears = db.collection("clears");
    await this.clears.createIndex({ user: 1 });
    await this.messages.createIndex({ conv: 1, timestamp: 1 });
    await this.messages.createIndex({ participants: 1 }, { sparse: true });
    await this.groups.createIndex({ members: 1 });
  }

  async saveMessage(m: Message): Promise<void> {
    const { id, ...rest } = m;
    await this.messages.insertOne({
      _id: id,
      ...rest,
      participants: m.kind === "user" ? [m.sender, m.to] : undefined,
    });
  }

  async history(conv: string, limit: number, after?: string): Promise<Message[]> {
    const filter = after ? { conv, timestamp: { $gt: after } } : { conv };
    const docs = await this.messages.find(filter).sort({ timestamp: -1 }).limit(limit).toArray();
    return docs.reverse().map(toMessage);
  }

  async clearConversation(user: string, conv: string, at: string): Promise<void> {
    await this.clears.updateOne({ _id: `${user}|${conv}` }, { $set: { user, conv, at } }, { upsert: true });
  }

  async deleteConversationData(conv: string): Promise<void> {
    await this.messages.deleteMany({ conv });
    await this.clears.deleteMany({ conv });
  }

  async deleteGroup(id: string): Promise<void> {
    await this.groups.deleteOne({ _id: id });
  }

  async removeGroupMember(id: string, user: string): Promise<Group | null> {
    const d = await this.groups.findOneAndUpdate({ _id: id }, { $pull: { members: user } } as any, {
      returnDocument: "after",
    });
    return d ? toGroup(d) : null;
  }

  async addGroupMembers(id: string, users: string[]): Promise<Group | null> {
    const d = await this.groups.findOneAndUpdate({ _id: id }, { $addToSet: { members: { $each: users } } } as any, {
      returnDocument: "after",
    });
    return d ? toGroup(d) : null;
  }

  async clearedAt(user: string, conv: string): Promise<string | null> {
    const d = await this.clears.findOne({ _id: `${user}|${conv}` });
    return d ? d.at : null;
  }

  async clearedMap(user: string): Promise<Map<string, string>> {
    const docs = await this.clears.find({ user }).toArray();
    return new Map(docs.map((d) => [d.conv as string, d.at as string]));
  }

  async lastMessage(conv: string): Promise<Message | null> {
    const d = await this.messages.find({ conv }).sort({ timestamp: -1 }).limit(1).next();
    return d ? toMessage(d) : null;
  }

  async peersOf(user: string): Promise<string[]> {
    const all: string[] = await this.messages.distinct("participants", { kind: "user", participants: user });
    return all.filter((u) => u !== user).sort();
  }

  async createGroup(g: Group): Promise<void> {
    const { id, ...rest } = g;
    await this.groups.insertOne({ _id: id, ...rest });
  }

  async getGroup(id: string): Promise<Group | null> {
    const d = await this.groups.findOne({ _id: id });
    return d ? toGroup(d) : null;
  }

  async groupsOf(user: string): Promise<Group[]> {
    const docs = await this.groups.find({ members: user }).sort({ createdAt: 1 }).toArray();
    return docs.map(toGroup);
  }
}

function toMessage(d: any): Message {
  const m: Message = {
    id: d._id,
    conv: d.conv,
    kind: d.kind,
    sender: d.sender,
    to: d.to,
    content: d.content,
    timestamp: d.timestamp,
  };
  if (d.event) m.event = d.event;
  return m;
}
function toGroup(d: any): Group {
  return { id: d._id, name: d.name, members: d.members, createdBy: d.createdBy, createdAt: d.createdAt };
}

/** Consulta o auth-service (HTTP) para saber se um usuário existe. */
export class HttpUserDirectory implements UserDirectory {
  private known = new Set<string>();

  constructor(private authUrl: string) {}

  async exists(username: string, token?: string): Promise<boolean> {
    if (this.known.has(username)) return true;
    const res = await fetch(`${this.authUrl}/auth/users/${encodeURIComponent(username)}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`auth-service respondeu ${res.status}`);
    this.known.add(username); // usuários não são removidos, cache seguro
    return true;
  }
}
