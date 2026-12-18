import { Command, Flags } from '@oclif/core';
import { createWriteStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import archiver from 'archiver';
import { logger, colors, printBanner } from '@cloudcart/cli-kit';
import { THEME_DIRECTORIES } from '../../lib/theme.js';

export default class ThemePackage extends Command {
  static override description = 'Zip a local Liquid theme directory into a distributable archive';

  static override examples = [
    '<%= config.bin %> theme package',
    '<%= config.bin %> theme package --path ./my-theme --output my-theme.zip',
  ];

  static override flags = {
    path: Flags.string({
      char: 'p',
      description: 'Theme directory to package',
      default: '.',
    }),
    output: Flags.string({
      char: 'o',
      description: 'Output zip file path',
      default: 'theme.zip',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemePackage);

    printBanner();

    const sourceDir = resolve(flags.path);
    const outputPath = resolve(flags.output);

    // Only bundle the standard theme directories that actually exist.
    const present: string[] = [];
    for (const dir of THEME_DIRECTORIES) {
      try {
        const info = await stat(join(sourceDir, dir));
        if (info.isDirectory()) present.push(dir);
      } catch {
        // Directory absent — skip it.
      }
    }

    if (present.length === 0) {
      logger.error(`No theme directories (${THEME_DIRECTORIES.join(', ')}) found in ${flags.path}.`);
      this.exit(1);
    }

    await new Promise<void>((resolvePromise, reject) => {
      const output = createWriteStream(outputPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => resolvePromise());
      output.on('error', reject);
      archive.on('error', reject);
      archive.on('warning', (warning) => {
        if (warning.code === 'ENOENT') {
          logger.warn(warning.message);
        } else {
          reject(warning);
        }
      });

      archive.pipe(output);
      for (const dir of present) {
        archive.directory(join(sourceDir, dir), dir);
      }
      void archive.finalize();
    });

    const { size } = await stat(outputPath);
    logger.success(`Packaged ${colors.bold(String(present.length))} directories into ${colors.bold(flags.output)} (${formatBytes(size)})`);
  }
}

/** Human-readable byte size, e.g. "1.2 MB". */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}
