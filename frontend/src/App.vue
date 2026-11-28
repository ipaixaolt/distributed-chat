<script setup lang="ts">
import { onMounted } from "vue";
import LoginView from "./LoginView.vue";
import ChatView from "./ChatView.vue";
import { session, start } from "./useChat";

onMounted(() => {
  if (session.value) void start();
});
</script>

<template>
  <ChatView v-if="session" />
  <LoginView v-else />
</template>
