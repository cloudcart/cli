# @cloudcart/theme

Liquid theme development commands for the CloudCart CLI: inspect, pull, push, package,
publish, validate and live-preview a store's Liquid themes.

## Environments (`cloudcart.theme.toml`)

Put a `cloudcart.theme.toml` at your project root to name the stores and theme versions you
work against (Shopify `shopify.theme.toml` parity):

```toml
[environments.production]
store = "my-store.cloudcart.com"
theme_version_id = "6ac3…"
path = "."

[environments.staging]
store = "staging.cloudcart.com"
theme_version_id = "…"
```

Pass `--environment/-e` (repeatable) to `list`, `info`, `pull`, `push`, `publish`, `delete`,
`rename` and `check` to run the command once per environment. An environment supplies default
values for `store`, `theme_version_id` and `path`; an explicit flag always overrides them.

```sh
cloudcart theme pull -e staging
cloudcart theme push -e production --nodelete
cloudcart theme check -e staging -e production   # runs for both
```

## Scaffold a theme

```sh
cloudcart theme init --path ./my-theme                 # download the aero starter
cloudcart theme init --path ./my-theme --from owner/repo   # or clone a git repo
```

`init` also writes a starter `cloudcart.theme.toml` pointing at your store.

## Liquid console

```sh
cloudcart theme console                       # REPL against the live theme
cloudcart theme console --theme-version-id 12345
```

Type Liquid at the `liquid>` prompt, press Enter to evaluate, and Ctrl-D (or `.exit`) to quit.

## CI/CD — GitHub Actions

Validate themes on pull requests and deploy from `main`. Store the CLI credentials as repository
secrets (`CLOUDCART_CLI_TOKEN`, `CLOUDCART_CLI_STORE`) and keep a `cloudcart.theme.toml` with a
`production` environment in the repo so the deploy step can resolve the theme version with
`-e production`.

```yaml
name: Theme

on:
  pull_request:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      CLOUDCART_CLI_TOKEN: ${{ secrets.CLOUDCART_CLI_TOKEN }}
      CLOUDCART_CLI_STORE: ${{ secrets.CLOUDCART_CLI_STORE }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install the CloudCart CLI
        run: npm install -g @cloudcart/cli

      # Validate every push and PR against the store's Liquid engine.
      - name: Check theme
        run: cloudcart theme check -e production

      # Push + publish only from main. --nodelete keeps remote-only files (e.g. uploaded assets).
      - name: Push theme
        if: github.ref == 'refs/heads/main'
        run: cloudcart theme push -e production --theme-version-id "${{ vars.THEME_VERSION_ID }}" --nodelete

      - name: Publish theme
        if: github.ref == 'refs/heads/main'
        run: cloudcart theme publish -e production
```

> The `theme_version_id` in `cloudcart.theme.toml` is used automatically by `-e production`;
> the explicit `--theme-version-id` above shows how a flag overrides the environment's default
> when you want to target a specific version (drop it to use the environment's value).
