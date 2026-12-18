import { Command, Flags } from '@oclif/core';
import { resolve } from 'node:path';
import {
  logger,
  colors,
  printBanner,
  getSession,
  createGraphQLClient,
  withSpinner,
} from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_THEME_VALIDATE_QUERY,
  SMARTY_ENGINE_MESSAGE,
  THEME_DIRECTORIES,
  readLocalThemeFiles,
  type LiquidThemeContextResponse,
  type LiquidThemeValidateResponse,
  type LiquidThemeFileInput,
  type LiquidThemeValidationIssue,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';

/** How many files go in one validate call, so a huge theme does not send one giant document. */
const VALIDATE_CHUNK_SIZE = 200;

export default class ThemeCheck extends Command {
  static override description =
    'Validate a local Liquid theme directory against the store\'s Liquid engine';

  static override examples = [
    '<%= config.bin %> theme check',
    '<%= config.bin %> theme check --path ./my-theme',
    '<%= config.bin %> theme check --store mystore.cloudcart.com',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to validate against',
    }),
    path: Flags.string({
      char: 'p',
      description: 'Local theme directory to validate',
      default: '.',
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment(s) from cloudcart.theme.toml; repeatable, run once per env',
      multiple: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeCheck);

    printBanner();

    const names = flags.environment ?? [];
    if (names.length === 0) {
      await this.core(mergeTarget(flags));
      return;
    }
    const envs = resolveEnvironments(resolve(flags.path), names);
    for (const [index, env] of envs.entries()) {
      if (index > 0) console.log();
      logger.info(colors.bold(`── environment: ${env.name} ──`));
      await this.core(mergeTarget(flags, env.config));
    }
  }

  private async core(target: MergedTarget): Promise<void> {
    const session = await getSession({ storeUrl: target.store });
    const client = createGraphQLClient(session);

    const contextResult = await client.query<LiquidThemeContextResponse>(LIQUID_THEME_CONTEXT_QUERY);
    const context = contextResult.data?.liquidThemeContext;
    if (!context) {
      const reason = contextResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read the store context: ${reason}` : 'Store context not found.');
      this.exit(1);
    }

    // Engine guard: same as `theme info`.
    if (!context.isLiquid || context.engine !== 'liquid') {
      logger.error(SMARTY_ENGINE_MESSAGE);
      this.exit(1);
    }

    const sourceDir = resolve(target.path);
    const files = await readLocalThemeFiles(sourceDir);
    if (files.length === 0) {
      logger.error(
        `No theme files found under ${colors.bold(target.path)} (looked in: ${THEME_DIRECTORIES.join(', ')}).`,
      );
      this.exit(1);
    }

    const issues = await withSpinner('Validating theme files...', async () => {
      const found: LiquidThemeValidationIssue[] = [];
      // Batch all files in one call; chunk a huge set into groups of ~200.
      for (let i = 0; i < files.length; i += VALIDATE_CHUNK_SIZE) {
        const batch: LiquidThemeFileInput[] = files.slice(i, i + VALIDATE_CHUNK_SIZE);
        const result = await client.query<LiquidThemeValidateResponse>(LIQUID_THEME_VALIDATE_QUERY, {
          files: batch,
        });
        if (result.errors?.length) {
          throw new Error(result.errors.map((error) => error.message).join('; '));
        }
        if (!result.data || result.data.liquidThemeValidate === null) {
          throw new Error('The store did not return a validation result.');
        }
        found.push(...result.data.liquidThemeValidate);
      }
      return found;
    });

    if (issues.length === 0) {
      logger.success(`${files.length} files valid`);
      return;
    }

    for (const issue of issues) {
      const location = issue.line !== null ? `${issue.path}:${issue.line}` : issue.path;
      console.error(colors.error(`${location}  ${issue.message}`));
    }
    logger.error(`${issues.length} file(s) failed validation.`);
    this.exit(1);
  }
}
