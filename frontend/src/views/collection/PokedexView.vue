<script setup>
import { Search, X } from 'lucide-vue-next'
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BreadcrumbTrail from '../../components/catalog/BreadcrumbTrail.vue'
import CardImage from '../../components/catalog/CardImage.vue'
import CatalogBand from '../../components/catalog/CatalogBand.vue'
import CatalogNotice from '../../components/catalog/CatalogNotice.vue'
import GuestInvite from '../../components/collection/GuestInvite.vue'
import ProgressBar from '../../components/collection/ProgressBar.vue'
import { pokedexApi } from '../../services/api'
import { useSession } from '../../stores/session'
import { dexLabel } from '../../utils/catalog'
import { t } from '../../utils/i18n'

const SKELETON_SLOTS = 24

const props = defineProps({
  generatie: { type: String, default: '' },
  // The search (2026-12-11), in the URL so it's still there when the customer comes back from a Pokémon.
  zoek: { type: String, default: '' },
})

const route = useRoute()
const router = useRouter()
const session = useSession()
const searchId = useId()
const searchField = ref(null)

const pokedex = ref(null)
const loading = ref(true)
const error = ref('')
const query = ref(props.zoek)

const generation = computed(() => Number.parseInt(props.generatie, 10) || null)

/** Lower case, without accents, spaces or signs: "mr mime" finds Mr. Mime, "flabebe" Flabébé, "nidoran" both Nidoran. */
const plain = (text) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

const plainNames = computed(() => new Map((pokedex.value?.slots ?? []).map((slot) => [slot.dexNumber, plain(slot.name)])))

/** A number ("25", "#025") finds that Pokémon, anything else searches the names. */
const search = computed(() => {
  const text = query.value.trim()
  const number = /^#?\s*(\d+)$/.exec(text)
  if (number) return { number: Number(number[1]) }
  const name = plain(text)
  return name ? { name } : null
})

/** The Pokémon the search finds in every generation: the exact name first, then names that start with it, then the rest. */
const found = computed(() => {
  const all = pokedex.value?.slots ?? []
  const wanted = search.value
  if (!wanted) return all
  if (wanted.number !== undefined) return all.filter((slot) => slot.dexNumber === wanted.number)
  const rank = (slot) => {
    const name = plainNames.value.get(slot.dexNumber)
    if (name === wanted.name) return 0
    if (name.startsWith(wanted.name)) return 1
    return name.includes(wanted.name) ? 2 : 3
  }
  return all
    .map((slot) => ({ slot, rank: rank(slot) }))
    .filter((item) => item.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.slot.dexNumber - b.slot.dexNumber)
    .map((item) => item.slot)
})

const slots = computed(() =>
  generation.value ? found.value.filter((slot) => slot.generation === generation.value) : found.value,
)

/** Nothing in the chosen generation, but the search does find Pokémon in others. */
const elsewhere = computed(() => Boolean(search.value && generation.value && !slots.value.length && found.value.length))

const searchCount = computed(() => (search.value ? t('pokedex.searchCount', { count: slots.value.length }) : ''))

const shownProgress = computed(() => {
  if (!pokedex.value) return null
  const chosen = pokedex.value.generations.find((item) => item.generation === generation.value)
  return chosen?.progress ?? pokedex.value.progress
})

const progressName = computed(() =>
  generation.value ? t('pokedex.generation', { number: generation.value }) : t('pokedex.title'),
)

/** The URL's query: the chosen generation and the search, each only when there is one. */
function queryFor(number, text) {
  return {
    ...(number ? { generatie: String(number) } : {}),
    ...(text.trim() ? { zoek: text } : {}),
  }
}

function choose(number) {
  router.push({ query: queryFor(number, query.value) })
}

// Typing replaces the URL instead of adding a step per letter to the browser's history.
watch(query, (text) => {
  if (text !== (route.query.zoek ?? '')) router.replace({ query: queryFor(generation.value, text) })
})
// The URL changed some other way, such as the Pokédex link in the menu: the field follows.
watch(
  () => props.zoek,
  (text) => {
    if (text !== query.value) query.value = text
  },
)

/** Enter opens the Pokémon when the search found just one, and otherwise closes a phone's keyboard over the results. */
function submit() {
  if (slots.value.length === 1) {
    router.push({ name: 'pokedex-entry', params: { dexNumber: slots.value[0].dexNumber } })
  } else {
    searchField.value?.blur()
  }
}

function clearSearch() {
  query.value = ''
  searchField.value?.focus()
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    pokedex.value = await pokedexApi.all()
  } catch (exception) {
    error.value = exception.message
  } finally {
    loading.value = false
  }
}

onMounted(load)
</script>

<template>
  <div data-game="pokemon">
    <CatalogBand accent="pokemon">
      <BreadcrumbTrail
        :items="[
          { label: t('catalog.home'), to: '/' },
          { label: t('collection.title'), to: '/collectie' },
          { label: t('pokedex.title') },
        ]"
      />
      <h1 class="title">{{ t('pokedex.title') }}</h1>
      <p class="intro">{{ t('pokedex.intro') }}</p>
    </CatalogBand>

    <div class="container page">
      <GuestInvite
        v-if="!session.isLoggedIn.value"
        class="guest"
        :title="t('pokedex.guestTitle')"
        :text="t('pokedex.guestText')"
      />

      <CatalogNotice v-if="error" :title="error">
        <button class="btn btn-secondary" type="button" @click="load">{{ t('catalog.retry') }}</button>
      </CatalogNotice>

      <ul v-else-if="loading" class="slots" :aria-label="t('pokedex.loading')" aria-busy="true">
        <li v-for="slot in SKELETON_SLOTS" :key="slot" class="pocket skeleton"></li>
      </ul>

      <CatalogNotice v-else-if="!pokedex.slots.length" :title="t('pokedex.emptyTitle')" :text="t('pokedex.emptyText')" />

      <template v-else>
        <ProgressBar v-if="session.isLoggedIn.value" class="total" :progress="shownProgress" :name="progressName" />

        <form class="search" role="search" @submit.prevent="submit">
          <label class="visually-hidden" :for="searchId">{{ t('pokedex.searchLabel') }}</label>
          <Search class="search-icon" :size="18" aria-hidden="true" />
          <input
            :id="searchId"
            ref="searchField"
            v-model="query"
            class="search-input"
            type="search"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            enterkeyhint="search"
            :placeholder="t('pokedex.searchPlaceholder')"
          />
          <button v-if="query" class="search-clear" type="button" :aria-label="t('pokedex.clearSearch')" @click="clearSearch">
            <X :size="18" aria-hidden="true" />
          </button>
        </form>
        <p class="visually-hidden" aria-live="polite">{{ searchCount }}</p>

        <nav class="generations" :aria-label="t('pokedex.generations')">
          <button class="generation" type="button" :aria-pressed="!generation" @click="choose(null)">
            {{ t('pokedex.all') }}
          </button>
          <button
            v-for="item in pokedex.generations"
            :key="item.generation"
            class="generation"
            type="button"
            :aria-pressed="generation === item.generation"
            @click="choose(item.generation)"
          >
            {{ t('pokedex.generation', { number: item.generation }) }}
          </button>
        </nav>

        <!-- While searching, the results come first. -->
        <ul v-if="session.isLoggedIn.value && !search" class="generation-bars">
          <li v-for="item in pokedex.generations" :key="item.generation">
            <p class="generation-name">{{ t('pokedex.generation', { number: item.generation }) }}</p>
            <ProgressBar
              :progress="item.progress"
              :name="t('pokedex.generation', { number: item.generation })"
              compact
            />
          </li>
        </ul>

        <CatalogNotice
          v-if="elsewhere"
          :title="t('pokedex.otherGenerationsTitle', { number: generation })"
          :text="t('pokedex.otherGenerationsText', { number: generation, query: query.trim() })"
        >
          <button class="btn btn-secondary" type="button" @click="choose(null)">{{ t('pokedex.searchAll') }}</button>
        </CatalogNotice>

        <CatalogNotice
          v-else-if="!slots.length"
          :title="t('pokedex.noMatchTitle')"
          :text="t('pokedex.noMatchText', { query: query.trim() })"
        >
          <button class="btn btn-secondary" type="button" @click="clearSearch">{{ t('pokedex.clearSearch') }}</button>
        </CatalogNotice>

        <ul v-else class="slots">
          <li v-for="slot in slots" :key="slot.dexNumber">
            <router-link
              class="slot"
              :to="{ name: 'pokedex-entry', params: { dexNumber: slot.dexNumber } }"
              :aria-label="t('pokedex.open', { name: slot.name })"
            >
              <span v-if="slot.filled" class="pocket filled">
                <CardImage :src="slot.imageUrl" :alt="t('pokedex.filled', { name: slot.name })" />
              </span>
              <span v-else class="pocket"></span>
              <span class="number">{{ dexLabel(slot.dexNumber) }}</span>
              <span class="name">{{ slot.name }}</span>
            </router-link>
          </li>
        </ul>
      </template>
    </div>
  </div>
</template>

<style scoped>
.title {
  margin-top: var(--space-3);
}

.intro {
  margin-top: var(--space-1);
}

.page {
  padding-block: var(--space-5) 0;
}

.guest {
  margin-bottom: var(--space-5);
}

.total {
  margin-bottom: var(--space-4);
}

.search {
  position: relative;
  max-width: 28rem;
  margin-bottom: var(--space-3);
}

.search-icon {
  position: absolute;
  top: 50%;
  left: var(--space-3);
  color: var(--color-ink-soft);
  transform: translateY(-50%);
  pointer-events: none;
}

/* 16px, so a phone doesn't zoom in when the field gets focus. Room for the icon and the clear button. */
.search-input {
  width: 100%;
  height: var(--control-height);
  padding: 0 var(--touch-target) 0 calc(var(--space-3) + 18px + var(--space-2));
  border: 1.5px solid var(--color-line-strong);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-md);
}

.search-input::placeholder {
  color: var(--color-ink-soft);
  opacity: 1;
}

/* The page's own clear button, the same in every browser. */
.search-input::-webkit-search-cancel-button {
  appearance: none;
}

@media (hover: hover) {
  .search-input:hover {
    border-color: var(--color-ink);
  }
}

.search-clear {
  position: absolute;
  top: 50%;
  right: 0;
  display: grid;
  place-items: center;
  width: var(--touch-target);
  height: var(--touch-target);
  border: 0;
  border-radius: var(--radius-md);
  background: none;
  color: var(--color-ink-soft);
  cursor: pointer;
  transform: translateY(-50%);
}

@media (hover: hover) {
  .search-clear:hover {
    color: var(--color-ink);
  }
}

/* One line that scrolls on a phone, like the series on the list of sets. */
.generations {
  display: flex;
  gap: var(--space-2);
  margin-inline: calc(var(--gutter) * -1);
  padding: var(--space-half) var(--gutter) var(--space-2);
  overflow-x: auto;
}

.generation {
  flex: none;
  min-height: var(--touch-target);
  padding-inline: var(--space-3);
  border: 0;
  border-radius: var(--radius-round);
  background: var(--color-tint);
  color: var(--color-ink);
  cursor: pointer;
  font-size: var(--text-sm);
  font-weight: 550;
}

@media (hover: hover) {
  .generation:hover {
    background: var(--color-tint-strong);
  }
}

.generation[aria-pressed='true'] {
  background: var(--accent);
  color: var(--accent-ink);
}

.generation-bars {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3) var(--space-4);
  margin: var(--space-3) 0 var(--space-5);
  padding: 0;
  list-style: none;
}

.generation-name {
  margin-bottom: var(--space-1);
  font-size: var(--text-xs);
  font-weight: 600;
}

.slots {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4) var(--space-3);
  margin: var(--space-4) 0 0;
  padding: 0;
  list-style: none;
}

.slot {
  display: block;
  color: var(--color-ink);
  text-decoration: none;
}

/* The same empty pocket as in the binder on the home page. */
.pocket {
  display: block;
  aspect-ratio: 63 / 88;
  border: 1.5px dashed var(--color-line-strong);
  border-radius: var(--radius-card);
  background: var(--color-tint);
}

@media (hover: hover) {
  .slot:hover .pocket:not(.filled) {
    border-color: var(--color-brand);
  }
}

.pocket.filled {
  border: 0;
  background: none;
}

.pocket.skeleton {
  border-style: solid;
  border-color: var(--color-tint);
}

.number {
  display: block;
  margin-top: var(--space-1);
  color: var(--color-ink-soft);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}

.name {
  display: block;
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

@media (hover: hover) {
  .slot:hover .name {
    color: var(--color-brand-ink);
    text-decoration: underline;
  }
}

@media (min-width: 560px) {
  .slots {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .generation-bars {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (min-width: 768px) {
  .generations {
    flex-wrap: wrap;
    margin-inline: 0;
    padding-inline: 0;
    overflow-x: visible;
  }

  .slots {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }

  .generation-bars {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}

@media (min-width: 1100px) {
  .slots {
    grid-template-columns: repeat(8, minmax(0, 1fr));
  }
}
</style>
