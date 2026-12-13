<script setup lang="ts">
// The shop panel: one business, its notes and follow-up, and its contact history.
// Opened by the list through the address (/?shop=12); `shopId` null means closed.
const props = defineProps<{ shopId: number | null }>();
const emit = defineEmits<{
  close: [];
  updated: [id: number, changes: { crmStatus?: string | null; notes?: string | null; nextFollowUp?: string | null; lastContacted?: string | null }];
}>();

type Outreach = { id: number; contactedAt: string; channel: string; direction: string; outcome: string | null; note: string | null };
type ShopDetail = {
  id: number; name: string; runCity: string | null; locality: string | null; address: string | null;
  website: string | null; instagram: string | null; phone: string | null; whatsapp: string | null; email: string | null; mapsUrl: string | null;
  score: number | null; fit: string | null; systemDecision: string | null; fitReason: string | null; flags: string[] | null; scoredAt: string | null;
  crmStatus: string | null; notes: string | null; lastContacted: string | null; nextFollowUp: string | null; doNotContact: boolean; addedAt: string | null;
  outreach: Outreach[];
};

const STATUS_OPTIONS = [
  { value: "to_prospect", label: "Validated" },
  { value: "contacted", label: "Contacted" },
  { value: "followed_up", label: "Followed up" },
  { value: "qualified", label: "Qualified" },
  { value: "in_discussion", label: "In discussion" },
  { value: "offer_sent", label: "Offer sent" },
  { value: "to_recontact", label: "To recontact" },
  { value: "lost", label: "Lost" },
  { value: "invalid", label: "Rejected" },
];
const CHANNEL_OPTIONS = [
  { value: "email", label: "Email" },
  { value: "instagram", label: "Instagram" },
  { value: "phone", label: "Phone" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "in_person", label: "In person" },
];
const DIRECTION_OPTIONS = [
  { value: "outbound", label: "Sent by me" },
  { value: "inbound", label: "Received" },
];
const OUTCOME_OPTIONS = [
  { value: "replied", label: "Replied" },
  { value: "interested", label: "Interested" },
  { value: "declined", label: "Declined" },
  { value: "no_answer", label: "No answer" },
];
const labelOf = (options: { value: string; label: string }[], value: string | null) =>
  options.find((option) => option.value === value)?.label ?? value ?? "";

const detail = ref<ShopDetail | null>(null);
const loading = ref(false);
const loadError = ref("");
const saveError = ref("");

const today = () => todayText();
const form = reactive({ contactedAt: today(), channel: null as string | null, direction: "outbound", outcome: null as string | null, note: "" });
const adding = ref(false);

function reasonOf(error: unknown) {
  return (error as { statusMessage?: string }).statusMessage ?? (error as Error).message;
}

async function load(id: number | null) {
  detail.value = null;
  loadError.value = "";
  saveError.value = "";
  if (id === null) return;
  loading.value = true;
  try {
    const result = (await $fetch(`/api/businesses/${id}`)) as ShopDetail;
    if (props.shopId === id) detail.value = result; // ignore an answer that came after the panel moved on
    Object.assign(form, { contactedAt: today(), channel: null, direction: "outbound", outcome: null, note: "" });
  } catch (error) {
    loadError.value = `Could not load this shop: ${reasonOf(error)}`;
  } finally {
    loading.value = false;
  }
}
watch(() => props.shopId, load, { immediate: true });

const visible = computed({
  get: () => props.shopId !== null,
  set: (value: boolean) => {
    if (!value) emit("close");
  },
});

type Changes = { crmStatus?: string | null; notes?: string | null; nextFollowUp?: string | null };
/** Saves status, notes or follow-up: the screen changes at once and goes back if the save fails. */
async function patch(changes: Changes) {
  const shop = detail.value;
  if (!shop) return;
  const before = { crmStatus: shop.crmStatus, notes: shop.notes, nextFollowUp: shop.nextFollowUp };
  saveError.value = "";
  Object.assign(shop, changes);
  try {
    const saved = await $fetch(`/api/businesses/${shop.id}`, { method: "PATCH", body: changes });
    emit("updated", shop.id, { crmStatus: saved.crmStatus, notes: saved.notes, nextFollowUp: saved.nextFollowUp });
  } catch (error) {
    Object.assign(shop, before);
    saveError.value = `Could not save: ${reasonOf(error)}`;
  }
}

function saveNotes(event: Event) {
  const text = (event.target as HTMLTextAreaElement).value.trim();
  const next = text === "" ? null : text;
  if (next !== (detail.value?.notes ?? null)) void patch({ notes: next });
}
function saveFollowUp(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  const next = value === "" ? null : value;
  if (next !== (detail.value?.nextFollowUp ?? null)) void patch({ nextFollowUp: next });
}

async function addContact() {
  const shop = detail.value;
  if (!shop || !form.channel) return;
  adding.value = true;
  saveError.value = "";
  try {
    const result = await $fetch(`/api/businesses/${shop.id}/outreach`, {
      method: "POST",
      body: { contactedAt: form.contactedAt, channel: form.channel, direction: form.direction, outcome: form.outcome, note: form.note },
    });
    shop.outreach = [result.entry, ...shop.outreach].sort((a, b) => b.contactedAt.localeCompare(a.contactedAt) || b.id - a.id);
    shop.lastContacted = result.lastContacted;
    emit("updated", shop.id, { lastContacted: result.lastContacted });
    Object.assign(form, { outcome: null, note: "" });
  } catch (error) {
    saveError.value = `Could not add this contact: ${reasonOf(error)}`;
  } finally {
    adding.value = false;
  }
}

const why = computed(() => parseWhy(detail.value?.fitReason ?? null));
// Green tick = a good sign for Anazvara, red cross = a warning (luxury, chain, souvenirs), grey ? = not proven.
const whyFacts = computed(() =>
  why.value.flatMap((item) =>
    item.kind === "fact" ? [{ label: item.label, quote: item.quote, positive: (item.answer === "yes") === (item.tone === "good") }] : [],
  ),
);
const whyUnknown = computed(() => why.value.flatMap((item) => (item.kind === "unknown" ? item.labels : [])));
const whyFlags = computed(() => why.value.flatMap((item) => (item.kind === "flag" ? [item.text] : [])));
const whyNotes = computed(() => why.value.flatMap((item) => (item.kind === "note" ? [item.text] : [])));

const cityLabel = (city: string | null) => (city ? city.charAt(0).toUpperCase() + city.slice(1) : "");
const instagramUrl = (handle: string) => `https://www.instagram.com/${handle.replace(/^@/, "")}/`;
const TIER = (fit: string | null, decision: string | null) =>
  fit === "high" ? "A" : fit === "medium" ? "B" : fit === "low" ? "C" : decision === "review" ? "To check" : "-";
</script>

<template>
  <Drawer v-model:visible="visible" position="right" :header="detail?.name ?? 'Shop'" class="shop-drawer" style="width: 34rem">
    <p v-if="loading" class="muted">Loading...</p>
    <Message v-if="loadError" severity="error">{{ loadError }}</Message>
    <Message v-if="saveError" severity="error" closable @close="saveError = ''">{{ saveError }}</Message>

    <div v-if="detail" class="panel">
      <section>
        <div class="line">
          <Tag :value="`Tier ${TIER(detail.fit, detail.systemDecision)}`" severity="secondary" />
          <span v-if="detail.score !== null">Score {{ Math.round(detail.score) }}</span>
          <Tag v-for="flag in detail.flags ?? []" :key="flag" :value="flag" severity="warn" />
          <Tag v-if="detail.doNotContact" value="Do not contact" severity="danger" />
        </div>
        <p class="muted">
          {{ [detail.locality, cityLabel(detail.runCity)].filter(Boolean).join(", ") }}
          <template v-if="detail.addedAt"> - added {{ detail.addedAt.slice(0, 10) }}</template>
        </p>
        <p v-if="detail.address" class="selectable">{{ detail.address }}</p>
      </section>

      <section>
        <h3>Contact details</h3>
        <ul class="details selectable">
          <li v-if="detail.instagram"><span>Instagram</span> <a :href="instagramUrl(detail.instagram)" target="_blank" rel="noopener">{{ detail.instagram }}</a></li>
          <li v-if="detail.phone"><span>Phone</span> {{ detail.phone }}</li>
          <li v-if="detail.whatsapp"><span>WhatsApp</span> {{ detail.whatsapp }}</li>
          <li v-if="detail.email"><span>Email</span> <a :href="`mailto:${detail.email}`">{{ detail.email }}</a></li>
          <li v-if="detail.website"><span>Website</span> <a :href="detail.website" target="_blank" rel="noopener">{{ detail.website }}</a></li>
          <li v-if="detail.mapsUrl"><span>Maps</span> <a :href="detail.mapsUrl" target="_blank" rel="noopener">Open in Google Maps</a></li>
          <li v-if="!detail.instagram && !detail.phone && !detail.whatsapp && !detail.email && !detail.website && !detail.mapsUrl" class="muted">No contact details yet.</li>
        </ul>
      </section>

      <section v-if="detail.fitReason">
        <h3>Why this score</h3>
        <Message v-for="(flag, index) in whyFlags" :key="`flag-${index}`" severity="warn" size="small" class="why-flag">{{ flag }}</Message>
        <p v-for="(note, index) in whyNotes" :key="`note-${index}`" class="muted selectable">{{ note }}</p>
        <table v-if="whyFacts.length > 0 || whyUnknown.length > 0" class="why selectable">
          <thead>
            <tr><th></th><th>Criterion</th><th>What the site says</th></tr>
          </thead>
          <tbody>
            <tr v-for="(fact, index) in whyFacts" :key="`fact-${index}`">
              <td><span class="mark" :class="fact.positive ? 'mark-ok' : 'mark-bad'">{{ fact.positive ? "✓" : "✕" }}</span></td>
              <td class="criterion">{{ fact.label }}</td>
              <td class="quote">{{ fact.quote }}</td>
            </tr>
            <tr v-for="label in whyUnknown" :key="`unknown-${label}`" class="unknown">
              <td><span class="mark mark-unknown">?</span></td>
              <td class="criterion">{{ label }}</td>
              <td>Not proven yet</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section>
        <h3>Follow-up</h3>
        <div class="grid">
          <label>Status
            <Select :model-value="detail.crmStatus" :options="STATUS_OPTIONS" option-label="label" option-value="value" placeholder="Not reviewed" show-clear size="small" @update:model-value="(value: string | null) => patch({ crmStatus: value })" />
          </label>
          <label>Next follow-up
            <input type="date" class="date" :class="{ due: isDue(detail.nextFollowUp, today()) }" :value="detail.nextFollowUp ?? ''" @change="saveFollowUp" />
            <span v-if="isDue(detail.nextFollowUp, today())" class="due-note">Due</span>
          </label>
        </div>
        <label class="block">Notes
          <Textarea :model-value="detail.notes ?? ''" auto-resize rows="3" placeholder="Add a note" class="wide" @blur="saveNotes" />
        </label>
      </section>

      <section>
        <h3>Contact history</h3>
        <form class="add" @submit.prevent="addContact">
          <div class="grid">
            <label>Date <input v-model="form.contactedAt" type="date" class="date" required /></label>
            <label>Channel
              <Select v-model="form.channel" :options="CHANNEL_OPTIONS" option-label="label" option-value="value" placeholder="Choose" size="small" />
            </label>
          </div>
          <SelectButton v-model="form.direction" :options="DIRECTION_OPTIONS" option-label="label" option-value="value" :allow-empty="false" size="small" />
          <label class="block">Result (optional)
            <Select v-model="form.outcome" :options="OUTCOME_OPTIONS" option-label="label" option-value="value" placeholder="None" show-clear size="small" class="wide" />
          </label>
          <InputText v-model="form.note" placeholder="Note (what you said, what they answered)" size="small" class="wide" />
          <Button type="submit" label="Add contact" size="small" :disabled="!form.channel" :loading="adding" />
        </form>

        <p v-if="detail.outreach.length === 0" class="muted">No contact yet.</p>
        <ol v-else class="timeline">
          <li v-for="line in detail.outreach" :key="line.id">
            <div class="line">
              <strong>{{ line.contactedAt }}</strong>
              <span>{{ line.direction === "inbound" ? "Received" : "Sent" }} - {{ labelOf(CHANNEL_OPTIONS, line.channel) }}</span>
              <Tag v-if="line.outcome" :value="labelOf(OUTCOME_OPTIONS, line.outcome)" severity="secondary" />
            </div>
            <p v-if="line.note" class="selectable">{{ line.note }}</p>
          </li>
        </ol>
      </section>
    </div>
  </Drawer>
</template>

<style scoped>
.panel { display: flex; flex-direction: column; gap: 1.25rem; }
h3 { margin: 0 0 0.5rem; font-size: 0.95rem; }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
.muted { color: var(--p-text-muted-color); margin: 0.25rem 0; font-size: 0.9rem; }
.selectable { user-select: text; }
.details { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.25rem; }
.details span { display: inline-block; width: 6rem; color: var(--p-text-muted-color); }
.why-flag { margin-bottom: 0.5rem; }
.why { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
.why th { text-align: left; font-size: 0.75rem; font-weight: 600; color: var(--p-text-muted-color); padding: 0 0.5rem 0.4rem 0; }
.why td { padding: 0.45rem 0.5rem 0.45rem 0; vertical-align: top; border-top: 1px solid var(--p-surface-200); }
.why .criterion { font-weight: 600; white-space: nowrap; }
.why .unknown td { color: var(--p-text-muted-color); }
.mark { display: inline-flex; align-items: center; justify-content: center; width: 1.4rem; height: 1.4rem; border-radius: 50%; color: #fff; font-size: 0.8rem; font-weight: 700; }
.mark-ok { background: var(--p-green-600); }
.mark-bad { background: var(--p-red-600); }
.mark-unknown { background: var(--p-surface-400); }
.quote { color: var(--p-text-muted-color); font-style: italic; }
.quote::before { content: "\201C"; }
.quote::after { content: "\201D"; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; margin-bottom: 0.75rem; }
label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; color: var(--p-text-muted-color); }
.block { margin-top: 0.5rem; }
.due { border-color: var(--p-red-500); color: var(--p-red-600); }
.due-note { color: var(--p-red-600); font-weight: 600; font-size: 0.8rem; }
.wide { width: 100%; }
.date { padding: 0.4rem 0.5rem; border: 1px solid var(--p-form-field-border-color, #ccc); border-radius: 0.375rem; font: inherit; }
.add { display: flex; flex-direction: column; gap: 0.75rem; margin-bottom: 1rem; align-items: flex-start; }
.timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.75rem; }
.timeline li { border-left: 3px solid var(--p-surface-200); padding-left: 0.75rem; }
.timeline p { margin: 0.25rem 0 0; font-size: 0.9rem; }
</style>
