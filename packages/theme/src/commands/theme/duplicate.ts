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
  LIQUID_THEME_DUPLICATE_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  findThemeRow,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemeDuplicateResponse,
} from '../../lib/theme.js';

export default class ThemeDuplicate extends Command {
  static override description = 'Duplicate a Liquid theme into a new draft';

  static override examples = [
    '<%= config.bin %> theme duplicate',
    '<%= config.bin %> theme duplicate --theme-version-id 12345',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to duplicate on',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to duplicate (defaults to the live theme)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeDuplicate);

    printBanner();

    const session = await getSession({ storeUrl: flags.store });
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

    const themeVersionId = flags['theme-version-id'] ?? null;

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
          : 'No live theme found to duplicate.',
      );
      this.exit(1);
    }

    const draft = await withSpinner(`Duplicating ${row.mapping} (v${row.version})...`, async () => {
      const result = await client.mutation<LiquidThemeDuplicateResponse>(
        LIQUID_THEME_DUPLICATE_MUTATION,
        { id: row.id },
      );
      if (result.errors?.length) {
        throw new Error(result.errors.map((error) => error.message).join('; '));
      }
      const theme = result.data?.liquidThemeDuplicate;
      if (!theme) {
        throw new Error('The store did not return the new draft.');
      }
      return theme;
    });

    logger.success(`Duplicated into a new draft: ${colors.bold(draft.mapping)} (v${draft.version})`);
    console.log(`  Theme Version   ${draft.themeVersionId}`);
    console.log();
  }
}
