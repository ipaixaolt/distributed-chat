import pg from "pg";
import { AuthError, type UserRepo, type UserRow } from "./service.js";

export class PgUserRepo implements UserRepo {
  constructor(private pool: pg.Pool) {}

  /** Cria a tabela, tentando novamente até o Postgres ficar disponível. */
  async init(retries = 30): Promise<void> {
    for (let i = 0; ; i++) {
      try {
        await this.pool.query(`
          CREATE TABLE IF NOT EXISTS users (
            email         VARCHAR(100) PRIMARY KEY,
            name          VARCHAR(100) NOT NULL,
            password_hash TEXT NOT NULL,
            created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
          )`);
        return;
      } catch (err) {
        if (i >= retries) throw err;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  async find(email: string): Promise<UserRow | undefined> {
    const { rows } = await this.pool.query("SELECT email, name, password_hash FROM users WHERE email = $1", [email]);
    if (!rows[0]) return undefined;
    return { email: rows[0].email, name: rows[0].name, passwordHash: rows[0].password_hash };
  }

  async create(user: UserRow): Promise<void> {
    try {
      await this.pool.query("INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)", [
        user.email,
        user.name,
        user.passwordHash,
      ]);
    } catch (err: any) {
      if (err?.code === "23505") throw new AuthError("Este e-mail já está cadastrado.", 409);
      throw err;
    }
  }

  async search(query: string, limit: number): Promise<Array<{ email: string; name: string }>> {
    const escaped = query.replace(/[\\%_]/g, "\\$&");
    // quem começa com o texto vem primeiro; depois quem apenas contém
    const { rows } = await this.pool.query(
      `SELECT email, name FROM users
        WHERE email ILIKE $1 OR name ILIKE $1
        ORDER BY (CASE WHEN email ILIKE $2 OR name ILIKE $2 THEN 0 ELSE 1 END), name, email
        LIMIT $3`,
      [`%${escaped}%`, `${escaped}%`, limit]
    );
    return rows.map((r) => ({ email: r.email, name: r.name }));
  }
}
