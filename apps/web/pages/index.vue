<script setup lang="ts">
useHead({ title: "Stockist Finder" });
const { data: shops, status, error } = await useFetch("/api/businesses");

type Severity = "success" | "info" | "warn" | "secondary" | "contrast" | "danger";

// Same words as the priority CSV: fit high / medium / low = tier A / B / C; "review" = To check.
function fitTag(fit: string | null, decision: string | null): { label: string; severity: Severity } {
  if (fit === "high") return { label: "A", severity: "success" };
  if (fit === "medium") return { label: "B", severity: "info" };
  if (fit === "low") return { label: "C", severity: "secondary" };
  if (decision === "review") return { label: "To check", severity: "warn" };
  return { label: "-", severity: "secondary" };
}

// An empty crm_status means "not reviewed yet" (Notion decision, 2026-12-12).
const STATUS_LABELS: Record<string, string> = {
  to_prospect: "Validated",
  contacted: "Contacted",
  followed_up: "Followed up",
  qualified: "Qualified",
  in_discussion: "In discussion",
  offer_sent: "Offer sent",
  to_recontact: "To recontact",
  lost: "Lost",
  invalid: "Rejected",
};
function statusTag(status: string | null): { label: string; severity: Severity } {
  if (!status) return { label: "Not reviewed", severity: "secondary" };
  const severity: Severity =
    status === "invalid" || status === "lost" ? "danger" : status === "to_prospect" ? "info" : "success";
  return { label: STATUS_LABELS[status] ?? status, severity };
}

// ---- Filters (all in the browser: 655 rows, no need to ask the server) ----
type Shop = NonNullable<typeof shops.value>[number];

const TIER_OPTIONS = ["A", "B", "C", "To check"];
const NOT_REVIEWED = "Not reviewed";
const STATUS_OPTIONS = [NOT_REVIEWED, ...Object.values(STATUS_LABELS)];
const CONTACTED_OPTIONS = [
  { label: "Contacted", value: true },
  { label: "Not contacted", value: false },
];
// Statuses that mean we already got in touch (a date may not be filled in yet).
const CONTACTED_STATUSES = new Set(["contacted", "followed_up", "qualified", "in_discussion", "offer_sent", "to_recontact", "lost"]);
const isContacted = (shop: Shop) => !!shop.lastContacted || (!!shop.crmStatus && CONTACTED_STATUSES.has(shop.crmStatus));

const filters = reactive({
  search: "",
  city: null as string | null,
  tier: null as string | null,
  status: null as string | null,
  contacted: null as boolean | null,
});
const cityOptions = computed(() =>
  [...new Set((shops.value ?? []).map((shop) => shop.runCity).filter((city): city is string => !!city))]
    .sort()
    .map((city) => ({ label: cityLabel(city), value: city })),
);
const filtersActive = computed(() => Object.values(filters).some((value) => value !== null && value !== ""));
function resetFilters() {
  filters.search = "";
  filters.city = filters.tier = filters.status = filters.contacted = null;
}
const visibleShops = computed(() => {
  const search = filters.search.trim().toLowerCase();
  return (shops.value ?? []).filter(
    (shop) =>
      (!search || shop.name.toLowerCase().includes(search)) &&
      (filters.city === null || shop.runCity === filters.city) &&
      (filters.tier === null || fitTag(shop.fit, shop.systemDecision).label === filters.tier) &&
      (filters.status === null || statusTag(shop.crmStatus).label === filters.status) &&
      (filters.contacted === null || isContacted(shop) === filters.contacted),
  );
});

// ---- Hover card for IG / Tel / Mail: stays open while the mouse is on it, so the text can be selected ----
const tip = reactive({ visible: false, label: "", value: "", x: 0, y: 0 });
let hideTimer: ReturnType<typeof setTimeout> | undefined;
function showTip(event: Event, label: string, value: string) {
  clearTimeout(hideTimer);
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  Object.assign(tip, { visible: true, label, value, x: box.left, y: box.bottom });
}
function keepTip() {
  clearTimeout(hideTimer);
}
function hideTip() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => (tip.visible = false), 250);
}

// ---- Shop panel: opened through the address (/?shop=12), so a reload keeps it and Back closes it ----
const route = useRoute();
const openShopId = computed(() => {
  const id = Number(route.query.shop);
  return Number.isInteger(id) && id > 0 ? id : null;
});
// The panel sends plain strings; the server has already checked them, so the row takes them as they are.
function onPanelUpdated(id: number, changes: Record<string, string | null | undefined>) {
  setRow(id, changes as Partial<Shop>);
}
const closeShop = () => navigateTo({ query: { ...route.query, shop: undefined }, replace: true });
const shopLink = (id: number) => ({ query: { ...route.query, shop: id } });

// ---- Editing: status and notes are saved right away on the row (PATCH /api/businesses/:id) ----
const STATUS_SELECT_OPTIONS = Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }));
const saveError = ref("");
const savingIds = ref<number[]>([]);

function setRow(id: number, changes: Partial<Pick<Shop, "crmStatus" | "notes" | "lastContacted" | "nextFollowUp">>) {
  shops.value = (shops.value ?? []).map((shop) => (shop.id === id ? { ...shop, ...changes } : shop));
}

async function save(shop: Shop, patch: { crmStatus?: string | null; notes?: string | null }) {
  const before = { crmStatus: shop.crmStatus, notes: shop.notes };
  saveError.value = "";
  savingIds.value.push(shop.id);
  setRow(shop.id, patch as Partial<Shop>); // optimistic: the screen changes at once, and goes back if the save fails
  try {
    const saved = await $fetch(`/api/businesses/${shop.id}`, { method: "PATCH", body: patch });
    setRow(shop.id, { crmStatus: saved.crmStatus, notes: saved.notes });
  } catch (error) {
    setRow(shop.id, before);
    const reason = (error as { statusMessage?: string; message?: string }).statusMessage ?? (error as Error).message;
    saveError.value = `Could not save "${shop.name}": ${reason}`;
  } finally {
    savingIds.value = savingIds.value.filter((id) => id !== shop.id);
  }
}

function saveNotes(shop: Shop, event: Event) {
  const text = (event.target as HTMLInputElement).value.trim();
  const next = text === "" ? null : text;
  if (next !== (shop.notes ?? null)) void save(shop, { notes: next });
}

// A follow-up is "due" from its day on. Today is read after the page loads, so the server and the browser agree.
const today = ref("");
onMounted(() => {
  today.value = todayText();
});

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const cityLabel = (city: string | null) => (city ? city.charAt(0).toUpperCase() + city.slice(1) : "");
</script>

<template>
  <main class="page">
    <header class="head">
      <h1>Stockist Finder</h1>
      <span v-if="error" class="error">Error: {{ error.message }}</span>
      <span v-else class="count">
        {{ visibleShops.length }} of {{ shops?.length ?? 0 }} shops ({{ status }}), chains and shops without contact hidden
      </span>
    </header>

    <Message v-if="saveError" severity="error" closable class="save-error" @close="saveError = ''">{{ saveError }}</Message>

    <div class="filters">
      <InputText v-model="filters.search" placeholder="Search a name" class="f-search" />
      <Select v-model="filters.city" :options="cityOptions" option-label="label" option-value="value" placeholder="City" show-clear />
      <Select v-model="filters.tier" :options="TIER_OPTIONS" placeholder="Tier" show-clear />
      <Select v-model="filters.status" :options="STATUS_OPTIONS" placeholder="Status" show-clear />
      <Select v-model="filters.contacted" :options="CONTACTED_OPTIONS" option-label="label" option-value="value" placeholder="Contact" show-clear />
      <Button label="Reset" severity="secondary" variant="text" :disabled="!filtersActive" @click="resetFilters" />
    </div>

    <DataTable
      :value="visibleShops"
      data-key="id"
      size="small"
      striped-rows
      removable-sort
      paginator
      :rows="25"
      :rows-per-page-options="[25, 50, 100]"
      sort-field="score"
      :sort-order="-1"
    >
      <Column field="name" header="Name" sortable style="min-width: 14rem">
        <template #body="{ data }">
          <NuxtLink :to="shopLink(data.id)" class="name name-link">{{ data.name }}</NuxtLink>
          <div v-if="data.locality" class="sub">{{ data.locality }}</div>
        </template>
      </Column>
      <Column field="runCity" header="City" sortable>
        <template #body="{ data }">{{ cityLabel(data.runCity) }}</template>
      </Column>
      <Column field="score" header="Score" sortable>
        <template #body="{ data }">{{ data.score === null ? "" : Math.round(data.score) }}</template>
      </Column>
      <Column field="fit" header="Tier" sortable>
        <template #body="{ data }">
          <Tag :value="fitTag(data.fit, data.systemDecision).label" :severity="fitTag(data.fit, data.systemDecision).severity" />
        </template>
      </Column>
      <Column field="crmStatus" header="Status" sortable>
        <template #body="{ data }">
          <Select
            :model-value="data.crmStatus"
            :options="STATUS_SELECT_OPTIONS"
            option-label="label"
            option-value="value"
            placeholder="Not reviewed"
            show-clear
            size="small"
            class="status-select"
            :disabled="savingIds.includes(data.id)"
            @update:model-value="(value: string | null) => save(data, { crmStatus: value })"
          />
        </template>
      </Column>
      <Column field="notes" header="Notes" style="min-width: 16rem">
        <template #body="{ data }">
          <InputText
            :model-value="data.notes ?? ''"
            placeholder="Add a note"
            size="small"
            class="notes-input"
            @blur="saveNotes(data, $event)"
            @keydown.enter="($event.target as HTMLInputElement).blur()"
          />
        </template>
      </Column>
      <Column header="Contact">
        <template #body="{ data }">
          <span class="chips">
            <Tag v-if="data.instagram" value="IG" severity="secondary" class="chip" tabindex="0" @mouseenter="showTip($event, 'Instagram', data.instagram)" @mouseleave="hideTip" @focus="showTip($event, 'Instagram', data.instagram)" />
            <Tag v-if="data.phone" value="Tel" severity="secondary" class="chip" tabindex="0" @mouseenter="showTip($event, 'Phone', data.phone)" @mouseleave="hideTip" @focus="showTip($event, 'Phone', data.phone)" />
            <Tag v-if="data.email" value="Mail" severity="secondary" class="chip" tabindex="0" @mouseenter="showTip($event, 'Email', data.email)" @mouseleave="hideTip" @focus="showTip($event, 'Email', data.email)" />
          </span>
        </template>
      </Column>
      <Column field="addedAt" header="Added" sortable>
        <template #body="{ data }">{{ day(data.addedAt) }}</template>
      </Column>
      <Column field="lastContacted" header="Last contact" sortable>
        <template #body="{ data }">{{ day(data.lastContacted) }}</template>
      </Column>
      <Column field="nextFollowUp" header="Next follow-up" sortable>
        <template #body="{ data }">
          <span :class="{ due: isDue(data.nextFollowUp, today) }" :title="isDue(data.nextFollowUp, today) ? 'Follow-up due' : ''">{{ day(data.nextFollowUp) }}</span>
        </template>
      </Column>
      <template #empty>No shops to show.</template>
    </DataTable>

    <ClientOnly>
      <ShopPanel :shop-id="openShopId" @close="closeShop" @updated="onPanelUpdated" />
    </ClientOnly>

    <div v-if="tip.visible" class="tip" :style="{ left: tip.x + 'px', top: tip.y - 2 + 'px' }" @mouseenter="keepTip" @mouseleave="hideTip">
      <span class="tip-label">{{ tip.label }}</span>
      <span class="tip-value">{{ tip.value }}</span>
    </div>
  </main>
</template>

<style scoped>
.page { max-width: 90rem; margin: 0 auto; padding: 1.5rem; }
.head { display: flex; align-items: baseline; gap: 1rem; margin-bottom: 1rem; }
.head h1 { margin: 0; font-size: 1.5rem; }
.count { color: var(--p-text-muted-color); font-size: 0.9rem; }
.error { color: var(--p-red-500); }
.name { font-weight: 600; }
.due { color: var(--p-red-600); font-weight: 600; }
.name-link { color: inherit; text-decoration: none; }
.name-link:hover { text-decoration: underline; }
.sub { color: var(--p-text-muted-color); font-size: 0.8rem; }
.notes-input { width: 100%; }
.status-select { min-width: 11rem; }
.save-error { margin-bottom: 1rem; }
.filters { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-bottom: 1rem; }
.f-search { width: 14rem; }
.chip { cursor: default; }
.tip { position: fixed; z-index: 1000; padding: 0.5rem 0.75rem; border-radius: 0.5rem; background: var(--p-surface-900); color: #fff; box-shadow: 0 4px 12px rgb(0 0 0 / 25%); user-select: text; }
.tip-label { display: block; font-size: 0.7rem; opacity: 0.7; }
.tip-value { display: block; font-size: 0.9rem; cursor: text; }
.chips { display: inline-flex; gap: 0.25rem; }
</style>
