import { beforeEach, describe, expect, it } from "vitest";
import { AuthError, AuthService, type UserRepo, type UserRow } from "../src/service.js";
import { buildApp } from "../src/app.js";

class MemoryRepo implements UserRepo {
  users = new Map<string, UserRow>();
  async find(e: string) {
    return this.users.get(e);
  }
  async create(u: UserRow) {
    this.users.set(u.email, u);
  }
  async search(q: string, limit: number) {
    return [...this.users.values()]
      .filter((u) => u.email.includes(q) || u.name.toLowerCase().includes(q))
      .slice(0, limit)
      .map((u) => ({ email: u.email, name: u.name }));
  }
}

const SECRET = "x".repeat(40);

describe("AuthService (unitário)", () => {
  let repo: MemoryRepo;
  let service: AuthService;

  beforeEach(() => {
    repo = new MemoryRepo();
    service = new AuthService(repo, SECRET, 4);
  });

  it("registra usuário guardando apenas o hash da senha", async () => {
    await service.register("alice@x.com", "Alice", "senha123");
    const row = repo.users.get("alice@x.com")!;
    expect(row.passwordHash).not.toBe("senha123");
    expect(row.passwordHash.startsWith("$2")).toBe(true);
  });

  it("normaliza o e-mail (caixa e espaços)", async () => {
    await service.register("  Alice@X.com ", "Alice", "senha123");
    expect(repo.users.has("alice@x.com")).toBe(true);
    const { token, email } = await service.login("ALICE@x.COM", "senha123");
    expect(email).toBe("alice@x.com");
    expect(service.verify(token)).toBe("alice@x.com");
  });

  it("rejeita e-mail duplicado (409)", async () => {
    await service.register("alice@x.com", "Alice", "senha123");
    await expect(service.register("ALICE@x.com", "Outra", "senha123")).rejects.toMatchObject({ status: 409 });
  });

  it("valida formato do e-mail, nome e senha (sem checar se o e-mail existe)", async () => {
    await expect(service.register("alice", "Alice", "senha123")).rejects.toMatchObject({ status: 400 });
    await expect(service.register("a b@x.com", "Alice", "senha123")).rejects.toMatchObject({ status: 400 });
    await expect(service.register("alice@x.com", "", "senha123")).rejects.toMatchObject({ status: 400 });
    await expect(service.register("alice@x.com", "Alice", "12")).rejects.toMatchObject({ status: 400 });
    await expect(service.register("ok@x.com", "Alice", "123")).resolves.toBeUndefined();
    await expect(service.register("qualquer@dominio-inexistente.zzz", "Alice", "senha123")).resolves.toBeUndefined();
  });

  it("login com credenciais corretas devolve JWT verificável", async () => {
    await service.register("alice@x.com", "Alice", "senha123");
    const { token } = await service.login("alice@x.com", "senha123");
    expect(service.verify(token)).toBe("alice@x.com");
  });

  it("login com senha errada ou e-mail inexistente falha com 401", async () => {
    await service.register("alice@x.com", "Alice", "senha123");
    await expect(service.login("alice@x.com", "errada")).rejects.toMatchObject({ status: 401 });
    await expect(service.login("ninguem@x.com", "senha123")).rejects.toMatchObject({ status: 401 });
  });

  it("sugere pessoas por nome ou e-mail, sem incluir o próprio usuário", async () => {
    await service.register("maria@x.com", "Maria Silva", "abc");
    await service.register("mario@x.com", "Mário Souza", "abc");
    await service.register("joao@x.com", "João", "abc");

    expect((await service.search("mar", "joao@x.com")).map((u) => u.email).sort()).toEqual(["maria@x.com", "mario@x.com"]);
    expect((await service.search("SILVA", "joao@x.com")).map((u) => u.email)).toEqual(["maria@x.com"]);
    expect((await service.search("mar", "maria@x.com")).map((u) => u.email)).toEqual(["mario@x.com"]);
    // sem texto: lista todos os cadastrados, menos o próprio usuário
    expect((await service.search("   ", "joao@x.com")).map((u) => u.email).sort()).toEqual(["maria@x.com", "mario@x.com"]);
  });

  it("rejeita token adulterado ou assinado com outra chave", async () => {
    await service.register("alice@x.com", "Alice", "senha123");
    const { token } = await service.login("alice@x.com", "senha123");
    expect(() => service.verify(token + "x")).toThrow(AuthError);
    const other = new AuthService(repo, "y".repeat(40), 4);
    expect(() => other.verify(token)).toThrow(AuthError);
  });
});

describe("API HTTP do auth-service", () => {
  it("fluxo register -> login -> consulta de usuário protegida", async () => {
    const service = new AuthService(new MemoryRepo(), SECRET, 4);
    const app = buildApp(service, "test");

    const reg = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: "bob@x.com", name: "Bob", password: "senha123" },
    });
    expect(reg.statusCode).toBe(201);

    const login = await app.inject({ method: "POST", url: "/auth/login", payload: { email: "bob@x.com", password: "senha123" } });
    expect(login.statusCode).toBe(200);
    const { token } = login.json();

    const noAuth = await app.inject({ method: "GET", url: "/auth/users/bob%40x.com" });
    expect(noAuth.statusCode).toBe(401);

    const ok = await app.inject({ method: "GET", url: "/auth/users/bob%40x.com", headers: { authorization: `Bearer ${token}` } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ email: "bob@x.com", name: "Bob" });

    const missing = await app.inject({ method: "GET", url: "/auth/users/zzz%40x.com", headers: { authorization: `Bearer ${token}` } });
    expect(missing.statusCode).toBe(404);
  });
});
