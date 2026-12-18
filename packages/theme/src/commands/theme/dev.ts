import { Command, Flags } from '@oclif/core';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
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
  LIQUID_THEME_PREVIEW_QUERY,
  LIQUID_THEME_FILE_UPSERT_MUTATION,
  SMARTY_ENGINE_MESSAGE,
  THEME_DIRECTORIES,
  findThemeRow,
  readLocalThemeFiles,
  type LiquidThemeContextResponse,
  type LiquidThemesResponse,
  type LiquidThemePreviewResponse,
  type LiquidThemeFileUpsertResponse,
} from '../../lib/theme.js';

/** Where the injected hot-reload client connects. */
const HMR_PATH = '/__cloudcart_hmr';
/** Hop-by-hop headers that must not be forwarded either way. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
/** Debounce window for a file change before it is synced + a reload is pushed. */
const WATCH_DEBOUNCE_MS = 150;

export default class ThemeDev extends Command {
  static override description = [
    'Run a local preview proxy for a DRAFT theme, syncing local edits live.',
    'Serves the store\'s storefront through http://host:port with a preview session armed,',
    'injects a hot-reload client, and on every local file change upserts the file into the',
    'draft and reloads the browser. Refuses the live theme so production is never edited live.',
  ].join(' ');

  static override examples = [
    '<%= config.bin %> theme dev --theme-version-id 12345',
    '<%= config.bin %> theme dev --theme-version-id 12345 --path ./my-theme --open',
    '<%= config.bin %> theme dev --theme-version-id 12345 --port 9393 --live-reload off',
  ];

  static override flags = {
    store: Flags.string({
      char: 's',
      description: 'Store URL to proxy',
    }),
    'theme-version-id': Flags.string({
      description: 'Draft theme version to develop against (REQUIRED; refuses the live theme)',
      required: true,
    }),
    path: Flags.string({
      char: 'p',
      description: 'Local theme directory to watch and sync',
      default: '.',
    }),
    host: Flags.string({
      description: 'Host to bind the local proxy to',
      default: '127.0.0.1',
    }),
    port: Flags.integer({
      description: 'Port to bind the local proxy to',
      default: 9292,
    }),
    open: Flags.boolean({
      description: 'Open the local preview URL in the default browser',
      default: false,
    }),
    'live-reload': Flags.string({
      description: 'Reload strategy on a file change (hotreload falls back to full in v1)',
      options: ['hotreload', 'full', 'off'],
      default: 'full',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ThemeDev);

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

    const themeVersionId = flags['theme-version-id'];

    // Resolve the target and refuse the live theme so production is never edited live.
    const themesResult = await client.query<LiquidThemesResponse>(LIQUID_THEMES_QUERY);
    const themes = themesResult.data?.liquidThemes;
    if (!themes) {
      const reason = themesResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not read themes: ${reason}` : 'No themes returned.');
      this.exit(1);
    }
    const row = findThemeRow(themes, themeVersionId);
    if (!row) {
      logger.error(`No theme in the library matches theme version ${colors.bold(themeVersionId)}.`);
      this.exit(1);
    }
    if (row.current || row.role === 'current') {
      logger.error('theme dev refuses the live theme; pass a draft\'s --theme-version-id.');
      this.exit(1);
    }

    const sourceDir = resolve(flags.path);
    const draftName = `${row.mapping} (v${row.version}${row.label ? `, ${row.label}` : ''})`;

    // Initial additive push: upsert every local file into the draft (no deletes — this is dev).
    await withSpinner('Syncing local theme…', async () => {
      const files = await readLocalThemeFiles(sourceDir);
      for (const file of files) {
        const result = await client.mutation<LiquidThemeFileUpsertResponse>(
          LIQUID_THEME_FILE_UPSERT_MUTATION,
          { themeVersionId, path: file.path, content: file.content },
        );
        if (result.errors?.length) {
          throw new Error(`Failed to sync ${file.path}: ${result.errors.map((e) => e.message).join('; ')}`);
        }
      }
    });

    // Mint a preview session: previewUrl already carries theme_editor/preview_token/theme_version_id.
    const previewResult = await client.query<LiquidThemePreviewResponse>(LIQUID_THEME_PREVIEW_QUERY, {
      themeVersionId,
    });
    const preview = previewResult.data?.liquidThemePreview;
    if (!preview) {
      const reason = previewResult.errors?.map((error) => error.message).join('; ');
      logger.error(reason ? `Could not mint a preview: ${reason}` : 'No preview returned.');
      this.exit(1);
    }

    // The upstream origin the proxy forwards to, and the preview query params to arm the session.
    const upstreamOrigin = context.storefrontUrl.replace(/\/$/, '');
    const previewQuery = new URL(preview.previewUrl).searchParams;
    // Drop `theme_editor=true`: it arms the storefront's theme-EDITOR inspector bridge (the
    // `cc-editor-overlay` section/block click mask), which belongs in the admin iframe, not in a clean
    // `theme dev` preview. The draft is still applied from `preview_token` + `theme_version_id` alone.
    previewQuery.delete('theme_editor');

    // Dev-only: the dev storefront on *.ccdev.pro may serve a self-signed cert. Accept it for
    // the proxy's upstream fetches. Scoped to this one long-running dev command.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

    const liveReload = flags['live-reload'];
    const displayHost = flags.host === '0.0.0.0' ? '127.0.0.1' : flags.host;
    const localBase = `http://${displayHost}:${flags.port}`;

    // The connected hot-reload clients (SSE).
    const hmrClients = new Set<ServerResponse>();

    const server = createServer((req, res) => {
      void this.handleRequest(req, res, {
        upstreamOrigin,
        previewQuery,
        hmrClients,
        injectScript: liveReload === 'off' ? '' : HMR_CLIENT_SCRIPT,
        localHost: displayHost,
      });
    });

    // Watch local theme directories; sync changes into the draft and push a reload.
    const watchers = this.startWatchers(sourceDir, async (relPath, absPath) => {
      try {
        const content = await readFile(absPath, 'utf-8');
        const result = await client.mutation<LiquidThemeFileUpsertResponse>(
          LIQUID_THEME_FILE_UPSERT_MUTATION,
          { themeVersionId, path: relPath, content },
        );
        if (result.errors?.length) {
          logger.error(`Sync failed for ${relPath}: ${result.errors.map((e) => e.message).join('; ')}`);
          return;
        }
        logger.info(colors.dim(`synced ${relPath}`));
        if (liveReload !== 'off') {
          // v1: both `full` and `hotreload` do a full page reload.
          // TODO(hotreload): a fast inline-section morph via the editor `render_sections` POST +
          // idiomorph is the documented follow-up; it is NOT built yet and falls back to full.
          broadcastReload(hmrClients);
        }
      } catch {
        // File vanished or unreadable between the event and the read — ignore.
      }
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(flags.port, flags.host, () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });

    logger.info(`\nLocal preview  ${colors.bold(localBase)}`);
    logger.info(`Draft          ${colors.bold(draftName)} — ${themeVersionId}`);
    logger.info(`Watching       ${colors.bold(flags.path)} — edits sync live`);
    logger.info(colors.dim(`Reload: ${liveReload}. Press Ctrl+C to stop.\n`));

    if (flags.open) {
      openInBrowser(localBase);
    }

    // Keep the command running until Ctrl+C, then tear everything down cleanly.
    await new Promise<void>((resolveRun) => {
      const shutdown = () => {
        logger.info(colors.dim('\nStopping dev proxy…'));
        for (const watcher of watchers) watcher.close();
        for (const sseClient of hmrClients) sseClient.end();
        server.close(() => resolveRun());
        // Fall back if connections keep the server open.
        setTimeout(() => resolveRun(), 500).unref();
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });
  }

  /** Forward one request to the storefront, injecting the reloader into HTML, streaming the rest. */
  private async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    opts: {
      upstreamOrigin: string;
      previewQuery: URLSearchParams;
      hmrClients: Set<ServerResponse>;
      injectScript: string;
      localHost: string;
    },
  ): Promise<void> {
    const url = req.url ?? '/';

    // The SSE endpoint the injected client connects to.
    if (url === HMR_PATH) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 2000\n\n');
      opts.hmrClients.add(res);
      req.on('close', () => opts.hmrClients.delete(res));
      return;
    }

    const target = new URL(url, opts.upstreamOrigin);

    // Arm the preview on every HTML navigation: append the preview params to the UPSTREAM target (the
    // browser never sees them — they go on the fetch URL, not a redirect) so ThemeEditorPreview renders the
    // draft version and refreshes the session token each time. Appending on every navigation, rather than
    // once, also rides out the preview session's sliding TTL, so a page opened after an idle pause still
    // renders the draft. Assets/XHR are theme-version-shared, so they don't need the params.
    const isNavigation =
      (req.method ?? 'GET') === 'GET' && (req.headers.accept ?? '').includes('text/html');
    if (isNavigation) {
      opts.previewQuery.forEach((value, key) => target.searchParams.set(key, value));
    }

    // Build the upstream request headers from the client's, minus hop-by-hop + host/encoding.
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (HOP_BY_HOP.has(lower) || lower === 'host' || lower === 'accept-encoding') continue;
      if (value === undefined) continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : value);
    }
    headers.set('X-Forwarded-Host', req.headers.host ?? opts.localHost);
    headers.set('X-Forwarded-Proto', 'http');
    if (req.socket.remoteAddress) headers.set('X-Forwarded-For', req.socket.remoteAddress);

    // Collect a request body for methods that carry one.
    let body: Buffer | undefined;
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      body = await readBody(req);
    }

    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method,
        headers,
        body: body as BodyInit | undefined,
        redirect: 'manual',
      });
    } catch (error) {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(`Dev proxy upstream error: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    const setCookies = upstream.headers.getSetCookie();

    // The origin the BROWSER is on — so rewrites target it, not the container's 127.0.0.1. Honour a front
    // proxy's X-Forwarded-Proto/Host (vite-proxy / nginx dev subdomain, possibly HTTPS) when present.
    const fwdProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
    const fwdHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim();
    const publicOrigin = `${fwdProto || 'http'}://${fwdHost || req.headers.host || opts.localHost}`;

    // Copy response headers, dropping hop-by-hop, rewriting cookies + redirect Location to the public origin.
    const outHeaders: Record<string, string | string[]> = {};
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      // Drop content-encoding + content-length: Node's fetch (undici) has already DECODED the body
      // (gzip/br), so the bytes we forward are identity. Keeping the upstream Content-Encoding makes the
      // browser try to gunzip identity bytes → ERR_CONTENT_DECODING_FAILED (and the length no longer matches).
      if (HOP_BY_HOP.has(lower) || lower === 'set-cookie' || lower === 'content-length' || lower === 'content-encoding') return;
      if (lower === 'location') {
        outHeaders[key] = value.startsWith(opts.upstreamOrigin)
          ? `${publicOrigin}${value.slice(opts.upstreamOrigin.length)}`
          : value;
        return;
      }
      outHeaders[key] = value;
    });
    if (setCookies.length) {
      outHeaders['set-cookie'] = setCookies.map(localizeCookie);
    }

    const contentType = upstream.headers.get('content-type') ?? '';

    // HTML: buffer, rebase same-store absolute URLs to the proxy origin, inject the hot-reload client
    // before </body>, send with a fresh length.
    if (opts.injectScript && contentType.includes('text/html')) {
      const original = Buffer.from(await upstream.arrayBuffer());
      // Rewrite `<upstreamOrigin>` → the proxy origin so theme ES-module assets, links and section-render
      // fetches load THROUGH the proxy (same-origin). Otherwise `<script type="module" crossorigin>` loads
      // hit the store cross-origin and the CDN's ACAO handling blocks them.
      const rebased = original.toString('utf-8').split(opts.upstreamOrigin).join(publicOrigin);
      const injected = injectBeforeBodyClose(rebased, opts.injectScript);
      const buffer = Buffer.from(injected, 'utf-8');
      outHeaders['content-length'] = String(buffer.byteLength);
      res.writeHead(upstream.status, outHeaders);
      res.end(buffer);
      return;
    }

    // Everything else (assets/CDN/API/images): stream through untouched.
    res.writeHead(upstream.status, outHeaders);
    if (!upstream.body) {
      res.end();
      return;
    }
    Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
  }

  /** Watch every present theme directory recursively; debounce changes per file. */
  private startWatchers(
    sourceDir: string,
    onChange: (relPath: string, absPath: string) => void,
  ): FSWatcher[] {
    const watchers: FSWatcher[] = [];
    const timers = new Map<string, NodeJS.Timeout>();

    for (const dir of THEME_DIRECTORIES) {
      const base = join(sourceDir, dir);
      try {
        watchers.push(
          watch(base, { recursive: true }, (_event, filename) => {
            if (!filename) return;
            const abs = join(base, filename.toString());
            const relPath = relative(sourceDir, abs).split(sep).join('/');
            const existing = timers.get(abs);
            if (existing) clearTimeout(existing);
            timers.set(
              abs,
              setTimeout(() => {
                timers.delete(abs);
                void (async () => {
                  try {
                    const info = await stat(abs);
                    if (info.isFile()) onChange(relPath, abs);
                  } catch {
                    // Deleted/renamed — nothing to sync in this additive dev flow.
                  }
                })();
              }, WATCH_DEBOUNCE_MS),
            );
          }),
        );
      } catch {
        // Directory absent — nothing to watch there.
      }
    }
    return watchers;
  }
}

/** The client injected into every HTML page: reconnects an EventSource and reloads on `reload`. */
const HMR_CLIENT_SCRIPT = `<script>(function(){try{var es=new EventSource('${HMR_PATH}');es.addEventListener('reload',function(){location.reload();});}catch(e){}})();</script>`;

function broadcastReload(clients: Set<ServerResponse>): void {
  for (const client of clients) {
    try {
      client.write('event: reload\ndata: {}\n\n');
    } catch {
      clients.delete(client);
    }
  }
}

/** Insert markup immediately before the closing </body> (or append when there is none). */
function injectBeforeBodyClose(html: string, markup: string): string {
  const index = html.toLowerCase().lastIndexOf('</body>');
  if (index === -1) return html + markup;
  return html.slice(0, index) + markup + html.slice(index);
}

/** Strip Domain/Secure so an upstream cookie sticks on the local http host. */
function localizeCookie(cookie: string): string {
  return cookie
    .split(';')
    .filter((part) => {
      const name = part.trim().toLowerCase();
      return !name.startsWith('domain=') && name !== 'secure';
    })
    .join(';');
}

/** Read a request body into a single Buffer. */
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Best-effort browser open; skips silently when no opener is available. */
function openInBrowser(url: string): void {
  void import('node:child_process').then(({ exec }) => {
    const cmd =
      process.platform === 'darwin'
        ? `open "${url}"`
        : process.platform === 'win32'
          ? `start "" "${url}"`
          : `xdg-open "${url}"`;
    exec(cmd, () => {
      /* ignore — opening is best-effort */
    });
  });
}
