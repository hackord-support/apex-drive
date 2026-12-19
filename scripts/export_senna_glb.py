"""
Blender 4.2 headless exporter for uploads_files_2815692_Mclaren+Senna.blend -> public/models/mclaren_senna.glb.
- Exports ONLY the McLaren Senna chassis ('senna') and its 4 wheels ('FL', 'FR', 'RL', 'RR')
- Cleans procedural/missing-image shader nodes so glTF PBR materials look crisp in Three.js
- Centers each wheel's origin on its geometry bounds so wheels spin & steer accurately
- Applies gentle mobile-friendly decimation + Draco compression
"""
import os
# pyrefly: ignore[missing-import]
import bpy

TARGET_NAMES = {"senna", "FL", "FR", "RL", "RR"}
WHEEL_NAMES = {"FL", "FR", "RL", "RR"}


def clean_materials():
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        nodes = nt.nodes
        links = nt.links

        # Remove broken image texture nodes (missing external files)
        for node in list(nodes):
            if node.type == "TEX_IMAGE":
                img = node.image
                if not img or (img.size[0] == 0 and not img.packed_file):
                    nodes.remove(node)

        # Ensure Windows is semi-transparent dark tinted glass
        if mat.name in {"Windows", "Glass"}:
            bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL"), None)
            if not bsdf:
                nodes.clear()
                bsdf = nodes.new("ShaderNodeBsdfPrincipled")
                out = nodes.new("ShaderNodeOutputMaterial")
                links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
            bsdf.inputs["Base Color"].default_value = (0.04, 0.06, 0.09, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.2
            bsdf.inputs["Roughness"].default_value = 0.06
            if "Alpha" in bsdf.inputs:
                bsdf.inputs["Alpha"].default_value = 0.42
            mat.blend_method = "BLEND"

        # Fix BodyPaint if driven by procedural nodes (extract ColorRamp color if present)
        if mat.name == "BodyPaint":
            bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            ramp = next((n for n in nodes if n.type == "VALTORGB"), None)
            if bsdf:
                # Disconnect procedural Base Color link so glTF exports solid PBR metallic paint
                for l in list(links):
                    if l.to_node == bsdf and l.to_socket.name in {"Base Color", "Roughness", "Metallic"}:
                        links.remove(l)
                color = (0.07, 0.085, 0.11, 1.0)
                if ramp and len(ramp.color_ramp.elements) > 0:
                    el_col = tuple(ramp.color_ramp.elements[0].color)
                    if sum(el_col[:3]) > 0.02:
                        color = el_col
                bsdf.inputs["Base Color"].default_value = color
                bsdf.inputs["Metallic"].default_value = 0.85
                bsdf.inputs["Roughness"].default_value = 0.22

        # Clean procedural Checker on Crbon -> dark woven carbon look
        if mat.name == "Crbon":
            bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf:
                for l in list(links):
                    if l.to_node == bsdf and l.to_socket.name in {"Base Color", "Roughness"}:
                        links.remove(l)
                bsdf.inputs["Base Color"].default_value = (0.025, 0.027, 0.032, 1.0)
                bsdf.inputs["Metallic"].default_value = 0.25
                bsdf.inputs["Roughness"].default_value = 0.36

        # Make taillights/headlights crisp emissive materials
        if mat.name in {"BackLighs", "Baclight", "Red Light"}:
            bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
            if bsdf:
                bsdf.inputs["Base Color"].default_value = (0.65, 0.015, 0.015, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.18
                if "Emission Color" in bsdf.inputs:
                    bsdf.inputs["Emission Color"].default_value = (1.0, 0.04, 0.04, 1.0)
                    bsdf.inputs["Emission Strength"].default_value = 1.2


def prepare_and_export():
    # Remove unwanted scene objects (Cylinder backdrop, Cameras)
    for obj in list(bpy.data.objects):
        if obj.name not in TARGET_NAMES:
            bpy.data.objects.remove(obj, do_unlink=True)

    clean_materials()

    bpy.ops.object.select_all(action="DESELECT")

    # Apply decimation to keep mobile WebGL fast (~150k tris instead of 683k verts)
    for name in TARGET_NAMES:
        obj = bpy.data.objects.get(name)
        if not obj or obj.type != "MESH":
            continue
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)

        ratio = 0.35 if name in WHEEL_NAMES else 0.24
        mod = obj.modifiers.new(name="MobileDecimate", type="DECIMATE")
        mod.ratio = ratio
        bpy.ops.object.modifier_apply(modifier=mod.name)
        obj.select_set(False)

    # Center each wheel's origin to its bounding-box center so axle spin is exact
    for wname in WHEEL_NAMES:
        wobj = bpy.data.objects.get(wname)
        if not wobj:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        wobj.select_set(True)
        bpy.context.view_layer.objects.active = wobj
        bpy.ops.object.origin_set(type="ORIGIN_GEOMETRY", center="BOUNDS")

    # Select all car objects for export
    bpy.ops.object.select_all(action="DESELECT")
    for name in TARGET_NAMES:
        obj = bpy.data.objects.get(name)
        if obj:
            obj.select_set(True)

    output_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "public", "models"))
    os.makedirs(output_dir, exist_ok=True)
    output_path = os.path.join(output_dir, "mclaren_senna.glb")

    bpy.ops.export_scene.gltf(
        filepath=output_path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_materials="EXPORT",
        export_yup=True,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
    )
    size_mb = os.path.getsize(output_path) / (1024 * 1024)
    print(f"Exported McLaren Senna GLB ({size_mb:.2f} MB) -> {output_path}")


if __name__ == "__main__":
    prepare_and_export()
