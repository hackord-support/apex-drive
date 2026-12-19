"""
Unified Blender 4.2 headless exporter for converting .blend / .obj / .fbx vehicle models
into mobile-ready Draco-compressed GLB files in public/models/.

Usage:
  blender --background [optional.blend] --python scripts/export_vehicle_glb.py -- <input_path> <output_glb> <target_verts> [mode]
  mode: 'vehicle' (default) | 'f1' | 'scene'
"""
import os
import sys
import bpy


def clear_non_mesh_and_backdrops(is_scene=False):
    for obj in list(bpy.data.objects):
        if obj.type != "MESH" or not obj.data:
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        if is_scene:
            continue
        name_l = obj.name.lower()
        dims = obj.dimensions
        max_dim = max(dims.x, dims.y, dims.z)
        # Drop huge studio cylinders/planes/backdrops common in .blend car scenes
        if max_dim > 15.0 and len(obj.data.vertices) < 2000:
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        if name_l in {"plane", "floor", "ground", "backdrop", "studio", "cyclorama"} and len(obj.data.vertices) < 500:
            bpy.data.objects.remove(obj, do_unlink=True)


def clean_materials(is_f1=False, f1_tex_dir=None):
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        nodes = nt.nodes
        links = nt.links

        # Remove missing/broken image textures
        for node in list(nodes):
            if node.type == "TEX_IMAGE":
                img = node.image
                if not img or (img.size[0] == 0 and not img.packed_file):
                    nodes.remove(node)

        # Ensure glass/windows are clean semi-transparent PBR
        name_l = mat.name.lower()
        bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
        out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
        if not bsdf and out:
            bsdf = nodes.new("ShaderNodeBsdfPrincipled")
            links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        if bsdf and ("window" in name_l or "glass" in name_l):
            bsdf.inputs["Base Color"].default_value = (0.05, 0.08, 0.12, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.25
            bsdf.inputs["Roughness"].default_value = 0.06
            if "Alpha" in bsdf.inputs:
                bsdf.inputs["Alpha"].default_value = 0.36
            mat.blend_method = "BLEND"

        if bsdf and ("carbon" in name_l or "crbon" in name_l):
            for l in list(links):
                if l.to_node == bsdf and l.to_socket.name in {"Base Color", "Roughness"}:
                    links.remove(l)
            bsdf.inputs["Base Color"].default_value = (0.03, 0.032, 0.038, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.25
            bsdf.inputs["Roughness"].default_value = 0.38

        if bsdf and ("backlight" in name_l or "backligh" in name_l or "taillight" in name_l or "red light" in name_l or "brake" in name_l):
            bsdf.inputs["Base Color"].default_value = (0.68, 0.02, 0.02, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.18
            if "Emission Color" in bsdf.inputs:
                bsdf.inputs["Emission Color"].default_value = (1.0, 0.05, 0.05, 1.0)
                bsdf.inputs["Emission Strength"].default_value = 1.2

        # Downscale oversized packed textures (>1024px) to keep mobile GLB lightweight
        for node in nodes:
            if node.type == "TEX_IMAGE" and node.image:
                img = node.image
                if max(img.size[0], img.size[1]) > 1024:
                    ratio = 1024.0 / max(img.size[0], img.size[1])
                    new_w = max(64, int(img.size[0] * ratio))
                    new_h = max(64, int(img.size[1] * ratio))
                    try:
                        img.scale(new_w, new_h)
                    except Exception:
                        pass

    if is_f1 and f1_tex_dir and os.path.isdir(f1_tex_dir):
        apply_f1_textures(f1_tex_dir)


def apply_f1_textures(tex_dir):
    diff_path = os.path.join(tex_dir, "formula1_DefaultMaterial_Diffuse.png")
    gloss_path = os.path.join(tex_dir, "formula1_DefaultMaterial_Glossiness.png")
    norm_path = os.path.join(tex_dir, "formula1_DefaultMaterial_Normal.png")

    if not os.path.isfile(diff_path):
        return

    mat = bpy.data.materials.new("F1_BodyPaint")
    mat.use_nodes = True
    nt = mat.node_tree
    nodes = nt.nodes
    links = nt.links
    nodes.clear()

    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.45
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_diff = nodes.new("ShaderNodeTexImage")
    img_d = bpy.data.images.load(diff_path, check_existing=True)
    if max(img_d.size[0], img_d.size[1]) > 1024:
        img_d.scale(1024, 1024)
    tex_diff.image = img_d
    links.new(tex_diff.outputs["Color"], bsdf.inputs["Base Color"])

    if os.path.isfile(gloss_path):
        tex_g = nodes.new("ShaderNodeTexImage")
        img_g = bpy.data.images.load(gloss_path, check_existing=True)
        img_g.colorspace_settings.name = "Non-Color"
        if max(img_g.size[0], img_g.size[1]) > 1024:
            img_g.scale(1024, 1024)
        tex_g.image = img_g
        inv = nodes.new("ShaderNodeInvert")
        links.new(tex_g.outputs["Color"], inv.inputs["Color"])
        links.new(inv.outputs["Color"], bsdf.inputs["Roughness"])

    if os.path.isfile(norm_path):
        tex_n = nodes.new("ShaderNodeTexImage")
        img_n = bpy.data.images.load(norm_path, check_existing=True)
        img_n.colorspace_settings.name = "Non-Color"
        if max(img_n.size[0], img_n.size[1]) > 1024:
            img_n.scale(1024, 1024)
        tex_n.image = img_n
        nmap = nodes.new("ShaderNodeNormalMap")
        links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    for obj in bpy.data.objects:
        if obj.type == "MESH" and obj.data:
            obj.data.materials.clear()
            obj.data.materials.append(mat)


def assign_fallback_mustang_materials():
    # Give untextured compressed OBJ crisp distinct materials by object name
    for obj in bpy.data.objects:
        if obj.type != "MESH" or not obj.data:
            continue
        if len(obj.data.materials) > 0 and any(m is not None for m in obj.data.materials):
            continue
        n = obj.name.lower()
        mat = bpy.data.materials.new(f"M_{obj.name}")
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            if "glass" in n or "window" in n:
                bsdf.inputs["Base Color"].default_value = (0.04, 0.06, 0.1, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.08
                if "Alpha" in bsdf.inputs:
                    bsdf.inputs["Alpha"].default_value = 0.38
                mat.blend_method = "BLEND"
            elif "tire" in n or "tyre" in n or "rubber" in n:
                bsdf.inputs["Base Color"].default_value = (0.04, 0.04, 0.045, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.85
            elif "rim" in n or "wheel" in n or "chrome" in n:
                bsdf.inputs["Base Color"].default_value = (0.65, 0.68, 0.72, 1.0)
                bsdf.inputs["Metallic"].default_value = 0.9
                bsdf.inputs["Roughness"].default_value = 0.22
            elif "tail" in n or "brake" in n:
                bsdf.inputs["Base Color"].default_value = (0.7, 0.02, 0.02, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.2
            elif "head" in n:
                bsdf.inputs["Base Color"].default_value = (0.95, 0.98, 1.0, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.1
            elif "body" in n or "hood" in n or "door" in n or "fender" in n or "bumper" in n:
                mat.name = "BodyPaint"
                bsdf.inputs["Base Color"].default_value = (0.08, 0.18, 0.42, 1.0)
                bsdf.inputs["Metallic"].default_value = 0.8
                bsdf.inputs["Roughness"].default_value = 0.22
            else:
                bsdf.inputs["Base Color"].default_value = (0.12, 0.13, 0.15, 1.0)
                bsdf.inputs["Metallic"].default_value = 0.35
                bsdf.inputs["Roughness"].default_value = 0.45
        obj.data.materials.append(mat)


def decimate_if_needed(target_total_verts):
    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.data]
    total_verts = sum(len(o.data.vertices) for o in meshes)
    if total_verts <= target_total_verts or total_verts == 0:
        return
    ratio = max(0.06, min(0.95, target_total_verts / float(total_verts)))
    print(f"Decimating {total_verts} verts -> ratio {ratio:.3f} (target ~{target_total_verts})")
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        if len(obj.data.vertices) < 800:
            continue
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        mod = obj.modifiers.new(name="MobileDecimate", type="DECIMATE")
        mod.ratio = ratio
        try:
            bpy.ops.object.modifier_apply(modifier=mod.name)
        except Exception as e:
            print(f"Skip decimate on {obj.name}: {e}")
        obj.select_set(False)


def main():
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if len(args) < 3:
        print("ERROR: Expected <input_path> <output_glb> <target_verts> [mode]")
        sys.exit(1)

    input_path, output_path, target_verts_str = args[0], args[1], args[2]
    mode = args[3] if len(args) > 3 else "vehicle"
    target_verts = int(target_verts_str)
    ext = os.path.splitext(input_path)[1].lower()

    if ext != ".blend":
        bpy.ops.wm.read_factory_settings(use_empty=True)
        if ext == ".obj":
            bpy.ops.wm.obj_import(filepath=input_path)
        elif ext == ".fbx":
            bpy.ops.import_scene.fbx(filepath=input_path)

    is_scene = mode == "scene"
    clear_non_mesh_and_backdrops(is_scene=is_scene)

    f1_tex_dir = None
    if mode == "f1":
        f1_tex_dir = os.path.join(os.path.dirname(input_path), "Substance SpecGloss", "Right ones")
    clean_materials(is_f1=(mode == "f1"), f1_tex_dir=f1_tex_dir)

    if mode == "mustang_obj":
        assign_fallback_mustang_materials()

    # Make single-user meshes before applying modifiers
    bpy.ops.object.select_all(action="DESELECT")
    meshes = [o for o in bpy.data.objects if o.type == "MESH" and o.data]
    for o in meshes:
        o.select_set(True)
    if meshes:
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.make_single_user(object=True, obdata=True)
        bpy.ops.object.select_all(action="DESELECT")

    decimate_if_needed(target_verts)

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
    size_mb = os.path.getsize(output_path) / (1024 * 1024)
    print(f"EXPORT_OK: {output_path} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
