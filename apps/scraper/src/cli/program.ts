import { Command, Option } from "commander";
import { ConfigError, PLACE_TYPES, PROVIDER_NAMES, type PlaceType } from "@anazvara/shared";
import {
  DEFAULT_NEW_COUNT,
  runBudget,
  runConfig,
  runEval,
  runExportOsm,
  runExportOutreach,
  runExportPlaces,
  runExportPriorities,
  runFind,
  runMigrate,
  runPlaces,
  runQualify,
  runScore,
  runSeed,
  type CliContext,
  type EvalOptions,
  type ExportOsmOptions,
  type FindOptions,
  type QualifyOptions,
  type ScoreCommandOptions,
} from "./commands.js";
import { UserError } from "./errors.js";

export function createProgram(ctx: CliContext): Command {
  const program = new Command()
    .name("stockist")
    .description("Find physical boutiques that could stock Anazvara")
    .configureOutput({ writeOut: (text) => ctx.out(text.trimEnd()) })
    .showHelpAfterError();

  program
    .command("find")
    .description("Find boutiques in a city, region or country")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--new <n>", "how many new boutiques to find", String(DEFAULT_NEW_COUNT))
    .option("--sources <list>", `comma-separated providers (${PROVIDER_NAMES.join(", ")}); default all`)
    .option("--max-queries <n>", "send at most n of each provider's planned queries (for small checks)")
    .option("--verbose", "also list every sighting dropped by a chain term")
    .option("--redo-queries", "send again the queries that already finished at this billing tier")
    .action((options: FindOptions) => runFind(ctx, options));

  program
    .command("places")
    .description("List the places in config/places.json")
    .addOption(new Option("--type <type>", "only places of this type").choices(PLACE_TYPES))
    .action((options: { type?: PlaceType }) => runPlaces(ctx, options));

  program
    .command("config")
    .description("Validate the config files and show providers and the database path")
    .action(() => runConfig(ctx));

  program
    .command("budget")
    .description("Show API usage against daily and monthly limits")
    .action(() => runBudget(ctx));

  program
    .command("export-osm")
    .description("Write the OSM shops of a place to a JSON file (for the Nuxt viewer)")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--out <file>", "output file (default output/<place>-osm.json)")
    .action((options: ExportOsmOptions) => runExportOsm(ctx, options));

  program
    .command("export-places")
    .description("Write anonymous Places points (id, coordinates, Maps link) to a JSON file, local use only")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--out <file>", "output file (default output/<place>-places-points.json)")
    .action((options: ExportOsmOptions) => runExportPlaces(ctx, options));

  program
    .command("export-outreach")
    .description("Write the shops of a place to a CSV for outreach (contacts, address, Maps link)")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--out <file>", "output file (default output/<place>-outreach.csv)")
    .action((options: ExportOsmOptions) => runExportOutreach(ctx, options));

  program
    .command("qualify")
    .description("Ask Ollama about the site text of each shop (multi-brand? craft? ...) and show the facts with quotes")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--limit <n>", "ask about at most n shops (answers already saved are free)")
    .option("--business <id>", "only this business id")
    .action((options: QualifyOptions) => runQualify(ctx, options));

  program
    .command("score")
    .description("Calculate and save the score of each shop of a place from the answers already saved (no Ollama, no network)")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .action((options: ScoreCommandOptions) => runScore(ctx, options));

  program
    .command("export-priorities")
    .description("Write the ranked CSV of a place: tiers A, B, C by score, then shops to check by hand")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--out <file>", "output file (default output/<place>-priorities.csv)")
    .action((options: ExportOsmOptions) => runExportPriorities(ctx, options));

  program
    .command("eval")
    .description("Check how many golden-set reference shops (eval/golden.json) are in the priority list, and at which tier")
    .requiredOption("--location <place>", "place key, name or alias from config/places.json")
    .option("--golden <file>", "reference file (default eval/golden.json)")
    .action((options: EvalOptions) => runEval(ctx, options));

  const db = program.command("db").description("Database commands");
  db.command("migrate")
    .description("Create the database and apply migrations")
    .action(() => runMigrate(ctx));
  db.command("seed")
    .description("Load config/chain-exclusions.csv into the chain_exclusions table (safe to rerun)")
    .action(() => runSeed(ctx));

  return program;
}

/**
 * Turns an error into what the user sees and the exit code. Input and config
 * mistakes print their message only; anything else is a bug and keeps its stack.
 */
export function describeError(error: unknown): { message: string; exitCode: number } {
  if (error instanceof UserError || error instanceof ConfigError) {
    return { message: `error: ${error.message}`, exitCode: 1 };
  }
  return { message: error instanceof Error ? (error.stack ?? String(error)) : String(error), exitCode: 1 };
}
