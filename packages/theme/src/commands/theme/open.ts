import { Command, Flags } from '@oclif/core';
import { logger, colors, printBanner, getSession, createGraphQLClient } from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  SMARTY_ENGINE_MESSAGE,
  type LiquidThemeContextResponse,
} from '../../lib/theme.js';

export default class ThemeOpen extends Command {
  static override description =
    'Print the admin editor and storefront URLs for a theme (preview-token sharing comes in `theme dev`/`theme share`)';

  static override examples = [
    '<%= config.bin %> theme open',
    '<%= config.bin %> theme open --theme-version-id 12345',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to open',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to open (defaults to the live theme)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeOpen);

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

    const themeVersionId = flags['theme-version-id'] ?? context.currentThemeVersionId;
    if (!themeVersionId) {
      logger.error('No theme version to open: pass --theme-version-id (the store has no live theme).');
      this.exit(1);
    }

    // The admin and storefront share the store's origin.
    const adminBase = `https://${session.storeUrl}`;
    const editorUrl = `${adminBase}/admin/design/theme-editor/${themeVersionId}/code`;

    logger.info(`Theme ${colors.bold(themeVersionId)} on ${colors.bold(context.storeName)}\n`);
    console.log(`  Editor      ${editorUrl}`);
    console.log(`  Storefront  ${context.storefrontUrl}`);
    console.log();
    logger.info(colors.dim('Preview-token sharing is coming in `theme dev` / `theme share`.'));
  }
}
