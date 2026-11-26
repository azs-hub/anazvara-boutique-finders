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
| `find --location <place> [--new <n>] [--sources <list>] [--verbose]` | Finds boutiques in a city, region or country. `<place>` is a key, name or alias from `config/places.json` (case-insensitive). `--new` is the number of new boutiques to aim for (default 50). `--sources` is a comma-separated list of providers (`osm`, `searxng`, `places`, `exa`, `tavily`) and defaults to all. Records a run, reseeds the chain exclusions (as `db seed`), runs each active provider (only `osm` exists so far) and saves every sighting, unmerged, named or not. Prints per provider: queries, calls, sightings found, new, already seen and unnamed, then up to 15 new named sightings with their address. A provider that fails or reaches its budget is reported and the others still run. Then the merge step (part 1) classifies every unmerged sighting of the place and prints the count per outcome: dropped for `brand:wikidata`, `brand (no wikidata)`, a chain `term` or `unnamed_no_signal`, or a candidate. Dropped sightings stay in the database; the counts are stored on the run. `--verbose` also lists every sighting dropped by a chain term (name, term, match type). `--new` is not enforced until sightings are merged into businesses (Phase 2b-2). |
| `places [--type city\|region\|country]` | Lists the places: key, name, type, country, number of neighbourhoods, aliases. |
| `config` | Validates all config files and shows the database path and which providers are active (and why not). |
| `budget` | Shows API usage per provider: today and this month against their limits, and this month's cost in USD. |
| `db migrate` | Creates the database (`DATABASE_PATH`, default `data/stockists.db`) and applies migrations. |
| `db seed` | Loads `config/chain-exclusions.csv` into the `chain_exclusions` table. Safe to rerun: rows are upserted on term + country, so edits in the CSV update the table and nothing is duplicated. Rows removed from the CSV are not deleted. |

An unknown place, an unknown provider or invalid config prints the error and exits with code 1.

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
