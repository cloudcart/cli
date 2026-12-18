import { Command, Flags } from '@oclif/core';
import { createInterface } from 'node:readline';
import {
  logger,
  colors,
  printBanner,
  getSession,
  createGraphQLClient,
} from '@cloudcart/cli-kit';
import {
  LIQUID_THEME_CONTEXT_QUERY,
  LIQUID_EVALUATE_QUERY,
  SMARTY_ENGINE_MESSAGE,
  type LiquidThemeContextResponse,
  type LiquidEvaluateResponse,
} from '../../lib/theme.js';

export default class ThemeConsole extends Command {
  static override description = 'Open an interactive Liquid REPL against the store\'s engine';

  static override examples = [
    '<%= config.bin %> theme console',
    '<%= config.bin %> theme console --theme-version-id 12345',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to evaluate against',
    }),
    'theme-version-id': Flags.string({
      description: 'Theme version to scope drops/snippets to (defaults to the live theme)',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeConsole);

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

    logger.info(
      colors.dim('Liquid console — type Liquid, Enter to evaluate, Ctrl-D to exit'),
    );

    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: colors.brand('liquid> '),
    });
    // Guards re-prompting after the stream closed (Ctrl-D / EOF mid-evaluation).
    let closed = false;
    const prompt = () => {
      if (!closed) rl.prompt();
    };
    prompt();

    await new Promise<void>((resolveRepl) => {
      rl.on('line', (line) => {
        const source = line.trim();
        if (source === '.exit') {
          rl.close();
          return;
        }
        if (source === '') {
          prompt();
          return;
        }
        void (async () => {
          try {
            const result = await client.query<LiquidEvaluateResponse>(LIQUID_EVALUATE_QUERY, {
              source,
              themeVersionId,
            });
            // Surface GraphQL transport/validation errors too.
            if (result.errors?.length) {
              console.error(colors.error(result.errors.map((error) => error.message).join('; ')));
            } else {
              const evaluated = result.data?.liquidEvaluate;
              if (!evaluated) {
                console.error(colors.error('The store did not return a result.'));
              } else if (evaluated.error) {
                console.error(colors.error(evaluated.error));
              } else {
                console.log(evaluated.output ?? '');
              }
            }
          } catch (error) {
            console.error(colors.error(error instanceof Error ? error.message : String(error)));
          }
          prompt();
        })();
      });
      rl.on('close', () => {
        closed = true;
        console.log();
        resolveRepl();
      });
    });
  }
}
