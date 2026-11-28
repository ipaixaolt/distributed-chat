import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

export interface UserRow {
  email: string;
  name: string;
  passwordHash: string;
}

export interface UserRepo {
  find(email: string): Promise<UserRow | undefined>;
  create(user: UserRow): Promise<void>;
  
  /** Busca por parte do nome ou do e-mail (sem diferenciar maiúsculas). */
  search(query: string, limit: number): Promise<Array<{ email: string; name: string }>>;
}

export class AuthError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

// Só o formato: não verifica se o e-mail existe de verdade.
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+$/;

export function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export class AuthService {
  constructor(
    private repo: UserRepo,
    private secret: string,
    private rounds = 10,
    private ttl = "12h"
  ) {}

  async register(rawEmail: string, name: string, password: string): Promise<void> {
    const email = normalizeEmail(rawEmail);
    if (!EMAIL_RE.test(email) || email.length > 100) throw new AuthError("E-mail inválido.", 400);
    if (!name || name.trim().length < 2) throw new AuthError("Nome inválido.", 400);
    if (!password || password.length < 3) throw new AuthError("A senha deve ter ao menos 3 caracteres.", 400);

    if (await this.repo.find(email)) {
      throw new AuthError("Este e-mail já está cadastrado.", 409);
    }
    const passwordHash = await bcrypt.hash(password, this.rounds);
    await this.repo.create({ email, name: name.trim(), passwordHash });
  }

  async login(rawEmail: string, password: string): Promise<{ token: string; email: string; name: string }> {
    const email = normalizeEmail(rawEmail);
    const user = email ? await this.repo.find(email) : undefined;
    const ok = user && typeof password === "string" && (await bcrypt.compare(password, user.passwordHash));
    if (!user || !ok) throw new AuthError("E-mail ou senha inválidos.", 401);

    const token = jwt.sign({ name: user.name }, this.secret, {
      subject: user.email,
      expiresIn: this.ttl as jwt.SignOptions["expiresIn"],
    });
    return { token, email: user.email, name: user.name };
  }

  /** Valida o JWT e devolve o e-mail do usuário. */
  verify(token: string): string {
    try {
      const payload = jwt.verify(token, this.secret) as jwt.JwtPayload;
      if (!payload.sub) throw new Error("sem sub");
      return payload.sub;
    } catch {
      throw new AuthError("Token inválido ou expirado.", 401);
    }
  }

  async getUser(rawEmail: string): Promise<{ email: string; name: string } | undefined> {
    const u = await this.repo.find(normalizeEmail(rawEmail));
    return u ? { email: u.email, name: u.name } : undefined;
  }

  /**
   * Pessoas cadastradas (exclui o próprio usuário). Com texto, filtra por nome ou e-mail
   * (autocomplete); sem texto, lista os cadastrados em ordem alfabética.
   */
  async search(query: string, self: string): Promise<Array<{ email: string; name: string }>> {
    const q = normalizeEmail(query);
    const limit = q ? 20 : 100;
    const rows = await this.repo.search(q, limit + 1);
    return rows.filter((u) => u.email !== self).slice(0, limit);
  }
}
