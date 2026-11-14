# Bundled fonts

Files in `apps/web/src/assets/fonts/`. Two variable fonts (Latin subset, weights 100 to 900), served with the application: no network call.

| File | Font | Source | License |
|---|---|---|---|
| `inter-latin-wght-normal.woff2` | Inter | npm package `@fontsource-variable/inter` 5.3.0 | SIL OFL 1.1 (`OFL-Inter.txt`, this folder) |
| `jetbrains-mono-latin-wght-normal.woff2` | JetBrains Mono | npm package `@fontsource-variable/jetbrains-mono` 5.3.0 | SIL OFL 1.1 (`OFL-JetBrainsMono.txt`, this folder) |

Usage in `src/styles.css`: JetBrains Mono for on-chain values and labels, Inter for sentences.
