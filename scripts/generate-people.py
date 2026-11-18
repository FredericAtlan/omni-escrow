# Generates a person of the 3D site with MPFB (MakeHuman for Blender), CC0 system assets only, and exports a GLB.
# Run: blender -b -P scripts/generate-people.py -- <preset> apps/web/assets/people/<preset>.glb   (presets: PRESETS below)
# The pool party: every guest wears the white T-shirt the page prints with the names of the two chains; the swimmers
# wear it with the trousers cut into shorts ("shorts": the CC0 pack has no swimwear). Ages, builds, heights and origins
# are varied on purpose.
# MakeHuman's age is not linear (0.1875 = 11 years, 0.5 = 25, 1 = 90): every person here is an adult (age >= 0.5).
# Needs Blender 4.2+, the MPFB extension and the CC0 "makehuman_system_assets" pack (static.makehumancommunity.org).
import importlib, sys, os, bpy, mathutils

def dyn(pkg, key):
    for m in list(sys.modules):
        if m.endswith(pkg):
            return getattr(importlib.import_module(m), key)
    raise ValueError(pkg)

HumanService = dyn("mpfb.services.humanservice", "HumanService")
TargetService = dyn("mpfb.services.targetservice", "TargetService")
AssetService = dyn("mpfb.services.assetservice", "AssetService")
ExportService = dyn("mpfb.services.exportservice", "ExportService")
ObjectService = dyn("mpfb.services.objectservice", "ObjectService")
HOP = dyn("mpfb.entities.objectproperties", "HumanObjectProperties")

PRESETS = {
    "worker-m": dict(macros={"gender": 1.0, "age": 0.55, "muscle": 0.62, "weight": 0.55, "height": 0.55, "caucasian": 0.6, "african": 0.2, "asian": 0.2},
                     skin="middleage_caucasian_male", hair="short02", clothes=["male_worksuit01", "shoes02"]),
    "worker-f": dict(macros={"gender": 0.0, "age": 0.5, "muscle": 0.6, "weight": 0.5, "height": 0.5, "caucasian": 0.1, "african": 0.8, "asian": 0.1},
                     skin="young_african_female", hair="ponytail01", clothes=["female_sportsuit01", "shoes01"]),
    "owner": dict(macros={"gender": 1.0, "age": 0.6, "muscle": 0.5, "weight": 0.55, "height": 0.52, "caucasian": 0.2, "african": 0.1, "asian": 0.7},
                  skin="middleage_asian_male", hair="short04", clothes=["male_casualsuit06", "shoes03"]),
    "guest-f": dict(macros={"gender": 0.0, "age": 0.5, "muscle": 0.5, "weight": 0.48, "height": 0.48, "caucasian": 0.8, "african": 0.1, "asian": 0.1},
                    skin="young_caucasian_female", hair="bob01", clothes=["male_casualsuit06", "shoes05"]),
    # An older, heavier trade and an older guest, for a crew and a party that are not all the same age and build.
    "worker-m2": dict(macros={"gender": 1.0, "age": 0.78, "muscle": 0.5, "weight": 0.78, "height": 0.45, "caucasian": 0.1, "african": 0.8, "asian": 0.1},
                      skin="middleage_african_male", hair="short01", clothes=["male_worksuit01", "shoes04"], maxtex=512),
    "guest-m": dict(macros={"gender": 1.0, "age": 0.88, "muscle": 0.4, "weight": 0.7, "height": 0.5, "caucasian": 0.85, "african": 0.05, "asian": 0.1},
                    skin="old_caucasian_male", hair="short03", clothes=["male_casualsuit06", "shoes06"], maxtex=512),
    # The swimmers of the pool party: barefoot, the party T-shirt and shorts.
    "swim-f1": dict(macros={"gender": 0.0, "age": 0.85, "muscle": 0.4, "weight": 0.65, "height": 0.42, "caucasian": 0.85, "african": 0.05, "asian": 0.1},
                    skin="old_caucasian_female", hair="bob02", clothes=["male_casualsuit06"], shorts=True, maxtex=512),
    "swim-m1": dict(macros={"gender": 1.0, "age": 0.55, "muscle": 0.75, "weight": 0.45, "height": 0.56, "caucasian": 0.05, "african": 0.9, "asian": 0.05},
                    skin="young_african_male", hair="short03", clothes=["male_casualsuit06"], shorts=True, maxtex=512),
    "swim-f2": dict(macros={"gender": 0.0, "age": 0.62, "muscle": 0.5, "weight": 0.48, "height": 0.58, "caucasian": 0.05, "african": 0.05, "asian": 0.9},
                    skin="young_asian_female", hair="ponytail01", clothes=["male_casualsuit06"], shorts=True, maxtex=512),
    "swim-m2": dict(macros={"gender": 1.0, "age": 0.75, "muscle": 0.35, "weight": 0.85, "height": 0.48, "caucasian": 0.7, "african": 0.1, "asian": 0.2},
                    skin="old_caucasian_male", hair="short01", clothes=["male_casualsuit06"], shorts=True, maxtex=512),
    "swim-f3": dict(macros={"gender": 0.0, "age": 0.6, "muscle": 0.45, "weight": 0.72, "height": 0.55, "caucasian": 0.05, "african": 0.9, "asian": 0.05},
                    skin="middleage_african_female", hair="afro01", clothes=["male_casualsuit06"], shorts=True, maxtex=512),
}
assert all(p["macros"]["age"] >= 0.5 for p in PRESETS.values()), "adults only (MakeHuman age 0.5 = 25 years)"
preset, out = sys.argv[sys.argv.index("--") + 1:][:2]
P = PRESETS[preset]
bpy.ops.wm.read_factory_settings(use_empty=True)

body = HumanService.create_human()
for k, v in P["macros"].items():
    HOP.set_value(k, v, entity_reference=body)
TargetService.reapply_macro_details(body)

skin = AssetService.find_asset_absolute_path(P["skin"] + ".mhmat", asset_subdir="skins")
HumanService.set_character_skin(skin, body, skin_type="GAMEENGINE")
HumanService.add_builtin_rig(body, "game_engine")

for sub, name, kind in [
    ("eyes", "high-poly.mhclo", "Eyes"), ("eyebrows", "eyebrow001.mhclo", "Eyebrows"),
    ("eyelashes", "eyelashes01.mhclo", "Eyelashes"), ("teeth", "teeth_base.mhclo", "Teeth"),
    ("tongue", "tongue01.mhclo", "Tongue"), ("hair", P["hair"] + ".mhclo", "Hair"),
] + [("clothes", c + ".mhclo", "Clothes") for c in P["clothes"]]:
    p = AssetService.find_asset_absolute_path(name, asset_subdir=sub)
    print("ASSET", sub, name, "OK" if p else "MISSING")
    if p:
        HumanService.add_mhclo_asset(p, body, asset_type=kind, material_type="GAMEENGINE")

root = ExportService.create_character_copy(body, name_suffix="_export")
eb = ObjectService.find_object_of_type_amongst_nearest_relatives(root, "Basemesh")
if P.get("shorts"):
    # Shorts for the pool party (the CC0 pack has none): the trousers are cut a hand above the knee. The body under
    # them is hidden by a mask ("Delete.<clothes>"); the legs below the cut are taken out of that mask first, measured
    # on the final body (basis plus the macro shape keys).
    import numpy as np
    arm = next(o for o in [root] + ObjectService.get_list_of_children(root) if o.type == "ARMATURE")
    cut = (arm.matrix_world @ arm.data.bones["calf_l"].head_local).z + 0.12
    n = len(eb.data.vertices)
    def co(kb):
        a = np.empty(n * 3); kb.data.foreach_get("co", a); return a.reshape(n, 3)
    keys = eb.data.shape_keys.key_blocks
    final = co(keys[0]) + sum(k.value * (co(k) - co(k.relative_key)) for k in keys[1:] if k.value)
    world = np.array([tuple(eb.matrix_world @ mathutils.Vector(c)) for c in final])
    legs = [int(i) for i in np.where(world[:, 2] < cut + 0.03)[0]]
    for g in eb.vertex_groups:
        if g.name.startswith("Delete.") and "suit" in g.name:
            g.remove(legs)
            print("LEGS kept out of", g.name, len(legs))
ExportService.bake_modifiers_remove_helpers(eb, bake_masks=True, bake_subdiv=False, remove_helpers=True, also_proxy=True)

# Freeze the body shape (macro targets are shape keys): without morph targets in the GLB, the exporter would
# write the neutral basis and the clothes, fitted to this body, would cut through it.
for o in [root] + ObjectService.get_list_of_children(root):
    if o.type == "MESH" and o.data.shape_keys:
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.objects.active = o; o.select_set(True)
        bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
        print("FROZE", o.name)
if P.get("shorts"):
    # The trousers become shorts: their faces below the cut go (the body's legs were kept above).
    import bmesh
    for o in ObjectService.get_list_of_children(root):
        if o.type == "MESH" and any(c in o.name for c in P["clothes"] if "suit" in c):
            bm = bmesh.new(); bm.from_mesh(o.data)
            # A clean hem: the mesh is sliced by the horizontal plane of the cut, then what lies under it goes.
            local = o.matrix_world.inverted()
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], dist=1e-5,
                                   plane_co=local @ mathutils.Vector((0, 0, cut)), plane_no=(local.to_3x3() @ mathutils.Vector((0, 0, 1))).normalized())
            gone = [f for f in bm.faces if (o.matrix_world @ f.calc_center_median()).z < cut]
            bmesh.ops.delete(bm, geom=gone, context="FACES")
            bm.to_mesh(o.data); bm.free(); o.data.update()
            print("SHORTS", o.name, len(gone), "faces cut below", round(cut, 3))

bpy.ops.object.select_all(action="DESELECT")
root.select_set(True)
for c in ObjectService.get_list_of_children(root):
    c.select_set(True)
bpy.context.view_layer.objects.active = root

# Textures: WebP (read natively by three's GLTFLoader), at most 1024 px, to keep the file light for the web.
# Seen from a distance on the site: 1024 px for the skin (faces in the phone close-ups), 512 for clothes and hair,
# 256 for what is barely visible.
for img in bpy.data.images:
    n = img.name.lower()
    cap = 256 if any(k in n for k in ("teeth", "tongue", "eye")) else 1024 if "skin" in n or "diffuse" in n and "male" in n and "suit" not in n else 512
    cap = min(cap, P.get("maxtex", 1024))  # people never seen up close: lighter textures
    if img.size[0] > cap:
        img.scale(cap, max(1, int(img.size[1] * cap / img.size[0])))
bpy.ops.export_scene.gltf(filepath=out, use_selection=True, export_format="GLB",
                          export_image_format="WEBP", export_image_quality=82, export_morph=False, export_apply=False,
                          export_animations=False, export_skins=True)
print("WROTE", out, os.path.getsize(out))
