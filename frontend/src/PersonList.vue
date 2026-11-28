<script setup lang="ts">
import Avatar from "./Avatar.vue";
import type { Person } from "./useChat";

defineProps<{ people: Person[]; highlighted?: number }>();
const emit = defineEmits<{ pick: [person: Person] }>();
</script>

<template>
  <button
    v-for="(p, i) in people"
    :key="p.email"
    type="button"
    class="person"
    :class="{ on: i === highlighted }"
    @mousedown.prevent="emit('pick', p)"
  >
    <Avatar :size="40" />
    <span class="info">
      <span class="name">{{ p.name }}</span>
      <span class="mail">{{ p.email }}</span>
    </span>
  </button>
</template>

<style scoped>
.person { width: 100%; display: flex; align-items: center; gap: 14px; padding: 8px 16px; border: 0; background: transparent; text-align: left; cursor: pointer; color: var(--text); }
.person:hover, .person.on { background: var(--selected); }
.info { min-width: 0; display: flex; flex-direction: column; }
.name { font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mail { font-size: 13px; color: var(--secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
