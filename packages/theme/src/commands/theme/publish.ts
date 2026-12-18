import { Command, Flags } from '@oclif/core';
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
  LIQUID_THEMES_QUERY,
  LIQUID_THEME_PUBLISH_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  findThemeRow,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemePublishResponse,
} from '../../lib/theme.js';
import {
  resolveEnvironments,
  mergeTarget,
  type MergedTarget,
} from '../../lib/environments.js';
import { resolve } from 'node:path';

export default class ThemePublish extends Command {
  static override description = 'Publish a Liquid theme live (make it the store\'s current theme)';

  static override examples = [
    '<%= config.bin %> theme publish --theme-version-id 12345',
    '<%= config.bin %> theme publish --store mystore.cloudcart.com --theme-version-id 12345',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to publish on',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to publish (defaults to the live theme, which is a no-op)',
    }),
    path: Flags.string({
      char: 'p',
      description: 'Project root to read cloudcart.theme.toml from',
      default: '.',
    }),
    environment: Flags.string({
      char: 'e',
      description: 'Environment(s) from cloudcart.theme.toml; repeatable, run once per env',
      multiple: true,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemePublish);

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

    const themeVersionId = target.themeVersionId;

    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const themes = themesResult.data?.liquidThemes;
    if (!themes) {
      const reason = themesResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
      this.exit(1);
    }

    const row = findThemeRow(themes, themeVersionId);
    if (!row) {
      logger.error(
        themeVersionId
          ? `No theme in the library matches theme version ${colors.bold(themeVersionId)}.`
          : 'No live theme found to publish.',
      );
      this.exit(1);
    }

    if (row.current) {
      logger.info(`${colors.bold(row.mapping)} (v${row.version}) is already live — nothing to publish.`);
      return;
    }

    await withSpinner(`Publishing ${row.mapping} (v${row.version})...`, async () => {
      const result = await client.mutation<LiquidThemePublishResponse>(LIQUID_THEME_PUBLISH_MUTATION, {
        id: row.id,
      });
      if (result.errors?.length) {
        throw new Error(result.errors.map((error) => error.message).join('; '));
      }
      if (result.data?.liquidThemePublish !== true) {
        throw new Error('The store did not confirm the publish.');
      }
    });

    logger.success(`Published ${colors.bold(row.mapping)} (v${row.version}) live.`);
  }
}
