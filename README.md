# Anazvara Stockist Finder

Finds physical multi-brand, concept and designer boutiques in India and Europe that could stock Anazvara. See `PLAN.md` for the phase plan.

## Setup

```sh
pnpm install
cp .env.example .env   # every key is optional until its provider is enabled
pnpm cli db migrate
```

## Commands

Run every command as `pnpm cli <command>`. `.env` is loaded at startup; variables already set in the shell take precedence.

| Command | What it does |
|---|---|
| `find --location <place> [--new <n>] [--sources <list>] [--max-queries <n>] [--redo-queries] [--verbose]` | Finds boutiques in a city, region or country. `<place>` is a key, name or alias from `config/places.json` (case-insensitive). `--new` is the number of new boutiques to aim for (default 50). `--sources` is a comma-separated list of providers (`osm`, `searxng`, `places`, `exa`, `tavily`) and defaults to all. `--max-queries` sends only the first n of each provider's planned queries (for small, cheap checks, e.g. `--sources places --max-queries 1`). Records a run, reseeds the chain exclusions (as `db seed`), runs each active provider (`osm`, and `places` when enabled) and saves every sighting, unmerged, named or not. Prints per provider: queries, calls, sightings found, new, already seen and unnamed, then up to 15 new named sightings with their address (never Places names). A provider that fails or reaches its budget is reported and the others still run. Then the merge step (part 1) classifies every unmerged sighting of the place and prints the count per outcome: dropped for `brand:wikidata`, `brand (no wikidata)`, a chain `term` or `unnamed_no_signal`, or a candidate. Dropped sightings stay in the database. Then resolve (merge step, part 2) turns the candidates into one business per shop and prints: businesses created, sightings linked to an existing business, joins by confidence, businesses merged, possible matches not merged. All counts are stored on the run. `--redo-queries` sends again the text queries that already finished at the same billing tier within 30 days (by default they are skipped, see table `query_log`). After each Places query, the shops' own sites are read (robots.txt first, one polite request at a time) and what they say is saved as `website` sightings; sites already read are not read again. `--verbose` also lists every sighting dropped by a chain term (name, term, match type) and every possible match with the reason it was not merged. `--new` is not enforced yet (Phase 6). |
| `places [--type city\|region\|country]` | Lists the places: key, name, type, country, number of neighbourhoods, aliases. |
| `config` | Validates all config files and shows the database path and which providers are active (and why not). |
| `budget` | Shows API usage per provider: today and this month against their limits, and this month's cost in USD. |
| `export-outreach --location <place> [--out <file>]` | Writes the shops of a place to `output/<place>-outreach.csv` for outreach: Name, City, Instagram, Email, Phone, Website, Source, Address, Google Maps, Follow-up (empty, for your notes). One row per business, shops with a contact first, do-not-contact left out, UTF-8 with byte order mark so Excel shows accents. City falls back to the locality, then the place name. Places-only shops have no name yet (main spec 7.1), so they are not in the file. Rerunning overwrites the file, so keep your notes elsewhere. No network. |
| `export-priorities --location <place> [--out <file>]` | Writes the ranked CSV `output/<place>-priorities.csv`: Rank, Tier (A, B, C by score, then "To check"), Score, Name, City, contacts, Why (what the site said, with quotes), Google Maps, Follow-up (empty). Shops without judged site text but with a contact are "To check" (Instagram first). Shops matching the chain list (`db seed` loads it; checked again at every export) and shops with no contact are left out; flagged chains stay in tier C. Reads saved `qualify` answers only. No network. |
| `eval --location <place> [--golden <file>]` | Checks the reference shops of `eval/golden.json` (found again by Google place id) against the priority list: how many are in it, and each one's rank, tier and listed name (flags a different name). "Found" means present at any tier. Reads the database only. No network. |
| `qualify --location <place> [--limit n] [--business id]` | Asks Ollama (OLLAMA_HOST, OLLAMA_MODEL in `.env`) about the site text kept for each shop: sells fashion or lifestyle goods, multi-brand, chain/single brand, womenswear, craft/ethical, tourist souvenir. Only a "yes" with a quote found in the text is kept; everything else is unknown. Answers are saved in `qualifications` and reused while model, prompt and text stay the same. Needs Ollama running locally; no internet. |
| `score --location <place>` | Calculates and saves, for each shop of the place, `score`, `fit` (high, medium, low = tiers A, B, C), `fit_reason` (the Why text), `flags`, `scored_at` and `system_decision` (lead = scored, review = to check by hand, excluded = chain from the chain list or no way to reach the shop). Reads saved `qualify` answers and `config/app.json` only: no Ollama, no network, takes seconds. `qualify` runs it at the end. Run it again after changing a weight. A field you locked (override) is left as it is. |
| `db migrate` | Creates the database (`DATABASE_PATH`, default `data/stockists.db`) and applies migrations. |
| `db seed` | Loads `config/chain-exclusions.csv` into the `chain_exclusions` table. Safe to rerun: rows are upserted on term + country, so edits in the CSV update the table and nothing is duplicated. Rows removed from the CSV are not deleted. |

An unknown place, an unknown provider or invalid config prints the error and exits with code 1.

### Google Places (paid, off by default)

`places` runs only when `providers.places.enabled` is `true` in `config/app.json` **and** `GOOGLE_PLACES_API_KEY` is set in `.env`; otherwise `find` prints why it was skipped and the other providers still run. It uses Text Search (New): one request per neighbourhood of the place (`config/places.json`) and store-type wording of its market and language (`placesWording` in `config/markets.json`), e.g. "concept store in Assagao, Goa". API settings (endpoint, field mask, page size, pages per query, timeout, retry) are in `places` in `config/app.json`. The field mask `places.id, places.displayName, places.location, nextPageToken` is billed as Text Search Pro. Every request, page and retry goes through the budget guard (`providers.places` daily and monthly limits); a 429 or 503 is retried once after Retry-After (or `retryDelayMs`).

Storage (main spec §7.1): a Places sighting stores only its place id (`external_id`), a Maps URL built from the place id, the query, and its coordinates with `coords_expire_at` (30 days). Every `find` clears expired coordinates. The Maps name is never stored: it is used in memory during the run that fetched it, for the chain check and for matching an existing business. A Places sighting not fetched in a run is "deferred". A shop found only on Places creates no business: its sightings wait for a name (Phase 4).

### Matching (resolve)

Two shops are the same business when:
- **HIGH**: they share a website domain, Instagram handle, phone (compared on its last `phoneMatchDigits` digits) or Maps place id. Not when both have locations more than `maxBranchDistanceM` apart: those are logged as branches.
- **MEDIUM**: their normalized names are near-identical (`mergeNameSimilarity`) and they are within `maxDistanceM` or at the same address, and no phone, domain, Instagram, place id or house number disagrees.

Anything else with similar names (`possibleNameSimilarity`) is a "possible match, not merged", listed for review. All of these are in `resolve` in `config/app.json`; websites on `sharedDomains` (social networks, link pages) are not used as domains. A business gets each field from its oldest sighting that has one, fills only empty fields later, never touches a field locked by an override or any CRM field, and takes only the place id and Maps URL from Places sightings (main spec §7.1). When two businesses turn out to be the same, everything moves to the older one (or the one with CRM data) and the merge is recorded in `business_merges` with a snapshot of the deleted row.

### Chain exclusions

`config/chain-exclusions.csv` lists chains and big brands that are never prospects: `Term`, `Match type` (`word`, `prefix`, `exact`, `substring`), `Country` (`GLOBAL`, `IN`, `DE`, `FR`), `Category`, `Parent company`, `Active` (`true`/`false`), `Notes`. A place uses the `GLOBAL` terms and those of its country code (`countryCodes` in `config/markets.json`). Names and terms are compared after normalizing (lower case, no accents, `&` as `and`, apostrophes dropped, other punctuation as spaces): `exact` needs the whole name, `prefix` whole words at the start, `word` whole words anywhere, `substring` anywhere. Word and prefix terms also match a name without a possessive `'s` ("Westside's" matches `westside`).

## Development

The repo is a pnpm workspace. Run every command from the root.

| Package | Contents |
|---|---|
| `apps/scraper` | The CLI (`pnpm cli`), providers and budget guard; later the discover, resolve, enrich, qualify and export stages. |
| `packages/database` (`@anazvara/database`) | Drizzle schema, client, runs, and the `drizzle/` migrations. |
| `packages/shared` (`@anazvara/shared`) | Config schemas and loader, places lookup, provider statuses, repo paths. |
| `packages/scoring` (`@anazvara/scoring`) | Score, fit and priority rules (Phase 5). |

`config/`, `data/`, `eval/` and `.env` stay at the root; `DATABASE_PATH` is resolved from the root whichever directory you run from.

- `pnpm check`: typecheck, lint and tests for every package.
- `pnpm db:generate --name <name>` after editing `packages/database/src/schema.ts`.
- `pnpm db:migrate`: applies migrations with drizzle-kit (same effect as `pnpm cli db migrate`).
