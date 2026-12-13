<script setup lang="ts">
const { data: shops, status, error } = await useFetch("/api/businesses");
</script>

<template>
  <main style="padding: 1rem">
    <h1>Stockist Finder</h1>
    <p v-if="error">Error: {{ error.message }}</p>
    <p v-else>{{ shops?.length ?? 0 }} shops ({{ status }})</p>
    <DataTable :value="shops ?? []" size="small" scrollable scroll-height="70vh">
      <Column field="name" header="Name" />
      <Column field="city" header="City" />
      <Column field="score" header="Score" />
      <Column field="fit" header="Fit" />
      <Column field="crmStatus" header="Status" />
    </DataTable>
  </main>
</template>
