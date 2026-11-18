# three.js 0.170.0 (vendored)

Unmodified files from the npm package `three@0.170.0` (MIT, license in `apps/web/licenses/three.LICENSE`), checked
against the registry integrity (sha512) when copied. Only the files the 3D pool page needs:

| File | Used for |
|---|---|
| `build/three.module.js` | renderer, scene, geometries, materials |
| `examples/jsm/controls/OrbitControls.js` | camera orbit and zoom |
| `examples/jsm/geometries/RoundedBoxGeometry.js` | rounded boxes (house, vault, signs) |
| `examples/jsm/environments/RoomEnvironment.js` | soft environment lighting |
| `examples/jsm/loaders/GLTFLoader.js` | loads the people of the site (`apps/web/assets/people/*.glb`) |
| `examples/jsm/utils/BufferGeometryUtils.js` | imported by GLTFLoader |
| `examples/jsm/utils/SkeletonUtils.js` | clones a rigged person (each clone gets its own skeleton) |

The `examples/jsm` files import from the bare specifier `three`: the Vite configuration resolves it to
`build/three.module.js` with an alias, so the page is bundled with no import map and no CDN. Nothing here is a
dependency of `apps/web/package.json`; to upgrade, replace these files with the same files of another release.
