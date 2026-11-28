<script setup lang="ts">
defineProps<{ group?: boolean; size?: number }>();
</script>

<template>
  <span class="avatar" :style="{ width: (size ?? 49) + 'px', height: (size ?? 49) + 'px' }">
    <svg v-if="group" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="11" cy="12" r="4.2" />
      <circle cx="22" cy="13" r="3.4" />
      <path d="M3 26c0-4.6 3.6-7.4 8-7.4s8 2.8 8 7.4zM19.5 20.2c.9-.4 1.8-.6 2.8-.6 3.7 0 6.7 2.3 6.7 6.4h-8.2c0-2.2-.5-4-1.3-5.8z" />
    </svg>
    <svg v-else viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="12" r="5.2" />
      <path d="M5 28c0-5.6 4.9-9 11-9s11 3.4 11 9z" />
    </svg>
  </span>
</template>

<style scoped>
.avatar { flex: none; border-radius: 50%; background: var(--avatar-bg); display: grid; place-items: center; overflow: hidden; }
svg { width: 78%; height: 78%; fill: var(--avatar-fg); }
</style>
