# People of the 3D site

Rigged characters (53-bone game-engine skeleton, WebP textures) used by the 3D replay of the pool project
(`apps/web/src/pool3d/people.js`), of varied ages, builds and origins, all adults:

| File | Who | Loaded |
|---|---|---|
| `worker-m.glb`, `worker-f.glb`, `worker-m2.glb` | the trades (hard hat added by the page) | with the site |
| `owner.glb` | the homeowner (white T-shirt; the page prints ETHEREUM / REACTIVE on it) | with the site |
| `guest-f.glb`, `guest-m.glb` | party guests (white T-shirt, jeans) | `guest-f` with the site, `guest-m` for the party |
| `swim-f1.glb`, `swim-m1.glb`, `swim-f2.glb`, `swim-m2.glb`, `swim-f3.glb` | the swimmers of the pool party (white T-shirt, shorts, barefoot) | for the party |

They were generated with MakeHuman for Blender (MPFB 2.0.18, GPL-3.0 tool) from the **CC0** edition of the
`makehuman_system_assets` pack (body, skins, eyes, hair, clothes, shoes): the generated files carry no attribution
requirement. At the party everyone wears the white T-shirt (`male_casualsuit06`) on which the page prints
ETHEREUM / REACTIVE; the pack has no swimwear, so the swimmers' jeans are cut into shorts a hand above the knee
(the legs under them are taken out of the clothes' body mask). To regenerate one (Blender 4.2+, MPFB and the CC0 pack
installed):

```bash
blender -b -P scripts/generate-people.py -- worker-m apps/web/assets/people/worker-m.glb
```

Presets are defined at the top of the script; the script refuses any age under MakeHuman's 0.5 (25 years).
