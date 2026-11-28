// Cria contas de demonstração: pessoa1@chat.com ... pessoaN@chat.com (senha padrão: 123).
// Pode ser executado várias vezes: contas que já existem são ignoradas.
// Uso: npx tsx seed.ts [quantidade]
import { http } from "./client.js";

const total = Number(process.argv[2] ?? 10);
const password = "123";

for (let i = 1; i <= total; i++) {
  const email = `pessoa${i}@chat.com`;
  const res = await http("/auth/register", { body: { email, name: `Pessoa ${i}`, password } });
  const status = res.status === 201 ? "criada" : res.status === 409 ? "já existia" : `erro ${res.status}`;
  console.log(`${email}  ${status}`);
}
console.log(`\nSenha de todas: ${password}`);
