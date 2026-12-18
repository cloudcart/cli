import { Command, Flags } from '@oclif/core';
import { logger, colors, printBanner, getSession, createGraphQLClient } from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_THEME_PREVIEW_QUERY,
  SMARTY_ENGINE_MESSAGE,
  type LiquidThemeContextResponse,
  type LiquidThemePreviewResponse,
} from '../../lib/theme.js';

export default class ThemeShare extends Command {
  static override description =
    'Mint a shareable preview link for a theme version. The link renders the theme in preview mode for anyone who has it, until it expires.';

  static override examples = [
    '<%= config.bin %> theme share',
    '<%= config.bin %> theme share --theme-version-id 12345',
    '<%= config.bin %> theme share --store mystore.cloudcart.com',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to share from',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to share (defaults to the live theme)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeShare);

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

    const result = await client.query<LiquidThemePreviewResponse>(LIQUID_THEME_PREVIEW_QUERY, {
      themeVersionId,
    });
    const preview = result.data?.liquidThemePreview;
    if (!preview) {
      const reason = result.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not mint a preview: ${reason}` : 'No preview returned.');
      this.exit(1);
    }

    const hours = Math.round((preview.expiresInSeconds / 3600) * 10) / 10;

    logger.info(`Preview link for ${colors.bold(context.storeName)}:\n`);
    console.log(`  ${colors.bold(preview.previewUrl)}`);
    console.log();
    logger.info(colors.dim(`Expires in ~${hours}h — anyone with the link sees the theme in preview mode until then.`));
  }
}
