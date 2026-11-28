import type { BusEvent } from "./core.js";

export interface Conn {
  send(data: string): void;
  readyState: number;
}

const OPEN = 1;

/** Registro das conexões WebSocket abertas NESTA réplica. */
export class Hub {
  private conns = new Map<string, Set<Conn>>();
  private total = 0;

  add(user: string, conn: Conn): void {
    let set = this.conns.get(user);
    if (!set) this.conns.set(user, (set = new Set()));
    set.add(conn);
    this.total++;
  }

  remove(user: string, conn: Conn): void {
    const set = this.conns.get(user);
    if (!set || !set.delete(conn)) return;
    this.total--;
    if (set.size === 0) this.conns.delete(user);
  }

  count(): number {
    return this.total;
  }

  /** Entrega o evento às conexões locais dos destinatários. Retorna quantos envios fez. */
  deliver(e: BusEvent): number {
    const payload = JSON.stringify(
      e.type === "message"
        ? { type: "message", message: e.message }
        : e.type === "group"
          ? { type: "group", group: e.group }
          : { type: "cleared", kind: e.kind, id: e.id }
    );
    let sent = 0;
    for (const user of e.recipients) {
      for (const c of this.conns.get(user) ?? []) {
        if (c.readyState === OPEN) {
          c.send(payload);
          sent++;
        }
      }
    }
    return sent;
  }
}
