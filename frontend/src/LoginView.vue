<script setup lang="ts">
import { reactive, ref } from "vue";
import { authenticate } from "./useChat";

const mode = ref<"login" | "register">("login");
const form = reactive({ email: "", name: "", password: "" });
const loading = ref(false);
const error = ref("");

function validate(): string {
  if (!form.email.trim()) return "Informe seu e-mail.";
  if (!/^\S+@\S+$/.test(form.email.trim())) return "Informe um e-mail válido (ex.: nome@dominio.com).";
  if (mode.value === "register" && form.name.trim().length < 2) return "Informe seu nome.";
  if (!form.password) return "Informe sua senha.";
  if (mode.value === "register" && form.password.length < 3) return "A senha deve ter ao menos 3 caracteres.";
  return "";
}

async function submit() {
  error.value = validate();
  if (error.value) return;
  loading.value = true;
  try {
    await authenticate(mode.value, form.email.trim(), form.name.trim(), form.password);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <main class="card">
      <div class="brand">Chat Distribuído</div>
      <h1>{{ mode === "login" ? "Entrar" : "Criar conta" }}</h1>
      <form novalidate @submit.prevent="submit">
        <label>
          E-mail
          <input v-model="form.email" type="text" inputmode="email" autocomplete="email" />
        </label>
        <label v-if="mode === 'register'">
          Nome
          <input v-model="form.name" autocomplete="name" />
        </label>
        <label>
          Senha
          <input v-model="form.password" type="password"
                 :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" />
        </label>
        <p v-if="error" class="error">{{ error }}</p>
        <button class="submit" :disabled="loading">{{ loading ? "Aguarde..." : mode === "login" ? "Entrar" : "Cadastrar" }}</button>
      </form>
      <p class="switch">
        {{ mode === "login" ? "Não tem conta?" : "Já tem conta?" }}
        <a href="#" @click.prevent="mode = mode === 'login' ? 'register' : 'login'; error = ''">
          {{ mode === "login" ? "Cadastre-se" : "Entrar" }}
        </a>
      </p>
    </main>
  </div>
</template>

<style scoped>
.login-page { min-height: 100%; display: grid; place-items: center; padding: 16px; background: var(--chat-bg); }
.card { width: 100%; max-width: 400px; background: var(--panel); padding: 32px 32px 24px; border: 1px solid var(--line); border-radius: 8px; }
.brand { margin-bottom: 6px; color: var(--accent-dark); font-size: 14px; font-weight: 600; }
h1 { margin: 0 0 20px; font-size: 24px; font-weight: 400; color: var(--text); }
form { display: grid; gap: 16px; }
label { display: grid; gap: 4px; font-size: 13px; color: var(--accent-dark); }
input { padding: 9px 0; border: 0; border-bottom: 1px solid var(--line); background: transparent; color: var(--text); font-size: 16px; outline: none; border-radius: 0; }
input:focus { border-bottom-color: var(--accent); }
.error { margin: 0; color: var(--danger); font-size: 14px; }
.submit { margin-top: 4px; padding: 10px; border: 0; border-radius: 20px; background: var(--accent); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
.submit:disabled { opacity: .6; }
.switch { margin: 20px 0 0; text-align: center; font-size: 14px; color: var(--secondary); }
.switch a { color: var(--accent-dark); text-decoration: none; font-weight: 600; }
</style>
