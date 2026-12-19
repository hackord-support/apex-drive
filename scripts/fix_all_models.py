"""
High-craft targeted re-exporter for:
  - Dodge Challenger (E:\\Challenger.blend) -> public/models/challenger.glb
  - Mustang 2021 (E:\\Mustang 13.04.2021 Compressed.obj) -> public/models/mustang_2021.glb
  - Motorrad Bike (E:\\Motorrad.blend) -> public/models/motorrad_bike.glb
  - Supercar (E:\\Supercar\\PG2.79.obj) -> public/models/supercar.glb

Fixes:
  1. Preserves low-poly car bodies (decimates ONLY >30k vert outlier meshes like Challenger grilles).
  2. Strips studio lightboxes/backdrops (Mustang 2021 Studio_Lights / back_drop / sun).
  3. Assigns crisp real PBR Principled BSDF materials for Blender 2.78/2.79 & missing-MTL exports.
  4. Renames wheel meshes on Challenger & Supercar to FL/FR/RL/RR with centered axle origins.
"""
import os
import sys
import bpy


def set_bsdf(mat, color, metallic=0.0, roughness=0.4, alpha=1.0, emission=None, emission_strength=0.0):
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
    out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not bsdf:
        nodes.clear()
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
        out = nodes.new("ShaderNodeOutputMaterial")
        links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    # Unlink procedural overrides on inputs we explicitly set
    for l in list(links):
        if l.to_node == bsdf and l.to_socket.name in {"Base Color", "Metallic", "Roughness", "Alpha"}:
            links.remove(l)
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Alpha" in bsdf.inputs:
        bsdf.inputs["Alpha"].default_value = alpha
    if alpha < 0.99:
        mat.blend_method = "BLEND"
    if emission and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength


def cap_and_apply_modifiers(max_subsurf=1):
    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or not obj.data or not obj.modifiers:
            continue
        for mod in list(obj.modifiers):
            if mod.type == "SUBSURF":
                mod.levels = min(mod.levels, max_subsurf)
                mod.render_levels = min(mod.render_levels, max_subsurf)
            elif mod.type == "MULTIRES":
                mod.levels = min(mod.levels, max_subsurf)
                mod.render_levels = min(mod.render_levels, max_subsurf)
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        for mod in list(obj.modifiers):
            try:
                bpy.ops.object.modifier_apply(modifier=mod.name)
            except Exception as e:
                print(f"  Mod skip {obj.name}.{mod.name}: {e}")
        obj.select_set(False)


def decimate_heavy_only(max_per_mesh=20000, bolt_max=3000):
    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or not obj.data:
            continue
        vcount = len(obj.data.vertices)
        cap = bolt_max if "bolt" in obj.name.lower() or "screw" in obj.name.lower() else max_per_mesh
        if vcount <= cap:
            continue
        ratio = max(0.005, cap / float(vcount))
        print(f"  Decimating heavy mesh {obj.name!r}: {vcount} -> target {cap} (ratio {ratio:.3f})")
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        mod = obj.modifiers.new(name="HeavyFix", type="DECIMATE")
        mod.ratio = ratio
        try:
            bpy.ops.object.modifier_apply(modifier=mod.name)
        except Exception as e:
            print(f"  Skip {obj.name}: {e}")
        obj.select_set(False)


def export_glb(output_path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in bpy.data.objects:
        if o.type == "MESH" and o.data:
            o.select_set(True)
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=output_path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_materials="EXPORT",
        export_yup=True,
        export_image_format="JPEG",
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
    )
    print(f"EXPORT_OK: {output_path} ({os.path.getsize(output_path) / (1024*1024):.2f} MB)")


def center_and_rename_wheels(mapping):
    for old_name, new_name in mapping.items():
        obj = bpy.data.objects.get(old_name)
        if not obj:
            continue
        obj.name = new_name
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")


def fix_challenger(output_path):
    # Remove cameras/lights/empty helpers
    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)

    # Cap subdivision surface modifiers (avoids 1.6M-vert explosion) then decimate heavy outlier meshes
    cap_and_apply_modifiers(max_subsurf=1)
    decimate_heavy_only(max_per_mesh=14000)

    # Assign crisp Dodge Challenger PBR materials
    mat_styles = {
        "Material": ((0.55, 0.03, 0.02), 0.85, 0.22, 1.0, None, 0.0),      # Iconic Challenger Red Metallic body
        "Cam": ((0.06, 0.09, 0.14), 0.2, 0.06, 0.38, None, 0.0),           # Windshield/Windows glass
        "Material.001": ((0.04, 0.04, 0.05), 0.5, 0.4, 1.0, None, 0.0),    # Front grille dark metal
        "Material.002": ((0.02, 0.02, 0.025), 0.2, 0.6, 1.0, None, 0.0),   # Underbody / trim
        "Material.003": ((0.72, 0.75, 0.8), 0.92, 0.2, 1.0, None, 0.0),    # Alloy wheel rims
        "Material.004": ((0.05, 0.05, 0.06), 0.15, 0.55, 1.0, None, 0.0),  # Interior/trim
        "Material.005": ((0.18, 0.19, 0.22), 0.6, 0.35, 1.0, None, 0.0),   # Trim/bumper accent
        "Material.006": ((0.03, 0.03, 0.035), 0.05, 0.86, 1.0, None, 0.0), # Tires
        "Material.007": ((0.95, 0.97, 1.0), 0.2, 0.1, 1.0, (0.95, 0.97, 1.0), 1.4),  # Headlight outer
        "Material.008": ((0.9, 0.94, 1.0), 0.8, 0.15, 1.0, (1.0, 1.0, 1.0), 1.0),    # Headlight reflector
        "Material.009": ((0.12, 0.12, 0.14), 0.5, 0.3, 1.0, None, 0.0),
    }
    for m in bpy.data.materials:
        if m.name in mat_styles:
            set_bsdf(m, *mat_styles[m.name])
            if m.name in {"Material.007", "Material.008"}:
                m.name = f"Headlight_{m.name}"
            elif m.name == "Material":
                m.name = "BodyPaint"

    # Rename Challenger wheel meshes (front at X=-1.82, rear at X=+0.09)
    center_and_rename_wheels({
        "Circle.001": "FL",
        "Circle.004": "FR",
        "Circle.003": "RL",
        "Circle.002": "RR",
    })
    export_glb(output_path)


def fix_motorrad(output_path):
    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        nl = obj.name.lower()
        if nl == "decke" or any(k in nl for k in ("boden", "licht oben", "studio", "hintergrund")):
            print(f"  Removing studio/floor object: {obj.name!r}")
            bpy.data.objects.remove(obj, do_unlink=True)

    # Cap subsurf/multires modifiers before decimating ultra-heavy sub-meshes
    cap_and_apply_modifiers(max_subsurf=1)
    decimate_heavy_only(max_per_mesh=10000)

    # Translate German legacy Blender 2.78 material names to crisp PBR Principled BSDF
    for m in bpy.data.materials:
        n = m.name.lower()
        if "schwarz glanz" in n:
            set_bsdf(m, (0.025, 0.028, 0.032), metallic=0.82, roughness=0.18)
        elif "schwarz matt" in n:
            set_bsdf(m, (0.04, 0.042, 0.048), metallic=0.25, roughness=0.68)
        elif "rot matt" in n:
            set_bsdf(m, (0.62, 0.05, 0.04), metallic=0.45, roughness=0.38)
        elif "silber" in n or "chrom" in n or "stahl" in n:
            set_bsdf(m, (0.78, 0.80, 0.84), metallic=0.95, roughness=0.16)
        elif "gummi" in n or "reifen" in n:
            set_bsdf(m, (0.03, 0.032, 0.036), metallic=0.04, roughness=0.88)
        elif "glas" in n:
            set_bsdf(m, (0.12, 0.16, 0.22), metallic=0.2, roughness=0.06, alpha=0.42)
        elif "blinker" in n:
            set_bsdf(m, (0.95, 0.45, 0.02), metallic=0.1, roughness=0.2, emission=(1.0, 0.45, 0.0), emission_strength=0.9)
        elif "reflektor hinten" in n:
            m.name = f"Taillight_{m.name}"
            set_bsdf(m, (0.75, 0.02, 0.02), metallic=0.2, roughness=0.18, emission=(1.0, 0.04, 0.04), emission_strength=1.4)
        elif "reflektor vorne" in n or "scheinwerfer" in n or "lampe" in n:
            m.name = f"Headlight_{m.name}"
            set_bsdf(m, (0.95, 0.98, 1.0), metallic=0.3, roughness=0.1, emission=(0.95, 0.98, 1.0), emission_strength=1.2)
        elif "leder" in n or "sitz" in n:
            set_bsdf(m, (0.06, 0.05, 0.045), metallic=0.05, roughness=0.72)
        elif "tacho" in n or "drehzahl" in n:
            set_bsdf(m, (0.08, 0.1, 0.12), metallic=0.15, roughness=0.25, emission=(0.3, 0.65, 0.95), emission_strength=0.4)
        elif "gold" in n or "messing" in n:
            set_bsdf(m, (0.82, 0.64, 0.22), metallic=0.92, roughness=0.26)
        else:
            set_bsdf(m, (0.22, 0.24, 0.28), metallic=0.65, roughness=0.35)

    export_glb(output_path)


def fix_mustang_2021(input_path, output_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=input_path)

    # Remove studio lightboxes, backdrops, cyclorama drape, and sun helper planes!
    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        nl = obj.name.lower()
        is_studio_light = nl.startswith("light.") or nl.startswith("light_") or "alights" in nl or "studio" in nl
        is_backdrop = any(k in nl for k in ("background_drape", "back_drop", "backdrop", "cyclorama", "sun"))
        is_stray_arch = nl.startswith("arches_cylinder")
        if is_studio_light or is_backdrop or is_stray_arch:
            print(f"  Removing studio/backdrop/stray object: {obj.name!r}")
            bpy.data.objects.remove(obj, do_unlink=True)

    # Decimate ultra-heavy meshes gently (aggressive on wheel bolts so GLB stays compact)
    decimate_heavy_only(max_per_mesh=20000, bolt_max=1500)

    # Assign crisp Mustang 2021 PBR materials
    for m in bpy.data.materials:
        n = m.name.lower()
        if "studio" in n or "back_drop" in n or "sun" in n:
            continue
        elif "gloss_red" in n:
            m.name = "BodyPaint"
            set_bsdf(m, (0.68, 0.04, 0.04), metallic=0.86, roughness=0.2)
        elif "gloss_black" in n:
            set_bsdf(m, (0.02, 0.022, 0.028), metallic=0.75, roughness=0.18)
        elif "matte_black" in n:
            set_bsdf(m, (0.035, 0.038, 0.044), metallic=0.1, roughness=0.82)
        elif "window" in n or "glass" in n:
            m.name = f"DarkTint_{m.name}"
            set_bsdf(m, (0.03, 0.04, 0.06), metallic=0.35, roughness=0.08, alpha=0.88)
        elif "mirror" in n:
            set_bsdf(m, (0.85, 0.87, 0.9), metallic=0.98, roughness=0.06)
        elif "white_light" in n:
            m.name = f"Headlight_{m.name}"
            set_bsdf(m, (0.95, 0.98, 1.0), metallic=0.1, roughness=0.1, emission=(1.0, 1.0, 1.0), emission_strength=1.4)
        elif n == "material.001":
            set_bsdf(m, (0.035, 0.038, 0.044), metallic=0.18, roughness=0.78)
        elif n == "material.002":
            set_bsdf(m, (0.72, 0.74, 0.78), metallic=0.9, roughness=0.2)
        elif n == "none":
            set_bsdf(m, (0.04, 0.045, 0.05), metallic=0.3, roughness=0.55)
        elif n == "material":
            set_bsdf(m, (0.28, 0.30, 0.34), metallic=0.85, roughness=0.28)
        else:
            set_bsdf(m, (0.08, 0.09, 0.11), metallic=0.55, roughness=0.38)

    export_glb(output_path)


def fix_supercar(input_path, output_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=input_path)

    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)

    # Give untextured PG2.79 supercar crisp metallic paint, glass, rubber tires, and alloy rims
    mat_styles = {
        "Material.001": ("BodyPaint", (0.05, 0.28, 0.72), 0.88, 0.2, 1.0),   # Glossy Cobalt Blue Metallic
        "Material.002": ("CarbonAero", (0.03, 0.034, 0.04), 0.4, 0.36, 1.0), # Dark Carbon splitter/skirts/wing
        "Material.003": ("GlassWindows", (0.05, 0.08, 0.12), 0.2, 0.06, 0.36),
        "Material.004": ("TireRubber", (0.03, 0.032, 0.036), 0.05, 0.88, 1.0),
        "Material.005": ("AlloyRims", (0.78, 0.80, 0.84), 0.94, 0.18, 1.0),
        "Material.008": ("TrimDark", (0.08, 0.09, 0.11), 0.55, 0.32, 1.0),
    }
    for m in bpy.data.materials:
        if m.name in mat_styles:
            new_name, col, met, rough, alpha = mat_styles[m.name]
            m.name = new_name
            set_bsdf(m, col, metallic=met, roughness=rough, alpha=alpha)

    # True post-headingOffsetRad=Math.PI wheel mapping (Pagani front nose is at +Z in raw GLB, rotated to -Z by Math.PI)
    center_and_rename_wheels({
        "Cylinder.002_Cylinder.005": "FL",
        "Cylinder.003_Cylinder.009": "FR",
        "Cylinder.000_Cylinder.007": "RL",
        "Cylinder.001_Cylinder.008": "RR",
    })
    export_glb(output_path)


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:]
    task = args[0]
    out_dir = r"e:\Projects\AR\ar_car\public\models"
    if task == "challenger":
        fix_challenger(os.path.join(out_dir, "challenger.glb"))
    elif task == "motorrad":
        fix_motorrad(os.path.join(out_dir, "motorrad_bike.glb"))
    elif task == "mustang_2021":
        fix_mustang_2021(r"E:\Mustang 13.04.2021 Compressed.obj", os.path.join(out_dir, "mustang_2021.glb"))
    elif task == "supercar":
        fix_supercar(r"E:\Supercar\PG2.79.obj", os.path.join(out_dir, "supercar.glb"))
