import os, bpy

CAR_NAMES = {
    'Wheel_01_RR','Wheel_01_RF','Wheel_01_LR','Wheel_01_LF',
    'Trunk_Paint','Trunk_Coloured','Trunk_Carbon1',
    'SteeringWheel_InteriorEmissive','SteeringWheel_Interior','SteeringWheel_Carbon1','SteeringWheel_Badge',
    'Spoiler_Hinge3_Coloured','Spoiler_Hinge2_Paint','Spoiler_Hinge2_Coloured','Spoiler_Hinge2_Carbon1','Spoiler_Hinge1_Coloured',
    'SeatBelt','Paint','InteriorZone2','InteriorEmissive','Interior',
    'Grille3','Grille2','Grille1','GlassInside','Glass',
    'DoorRF_Window_GlassInside','DoorRF_Window_Glass','DoorRF_InteriorZone2','DoorRF_InteriorEmissive','DoorRF_Interior','DoorRF_GlassInside','DoorRF_Glass','DoorRF_Coloured','DoorRF_Carbon1',
    'DoorLF_Window_GlassInside','DoorLF_Window_Glass','DoorLF_InteriorZone2','DoorLF_InteriorEmissive','DoorLF_Interior','DoorLF_GlassInside','DoorLF_Glass','DoorLF_Coloured','DoorLF_Carbon1',
    'Coloured','Carbon1','CaliperRR','CaliperRF','CaliperLR','CaliperLF','Base','Badge.001','Badge','_CSB'
}
WHEEL_RENAME = {
    'Wheel_01_LF': 'FL',
    'Wheel_01_RF': 'FR',
    'Wheel_01_LR': 'RL',
    'Wheel_01_RR': 'RR',
}

for obj in list(bpy.data.objects):
    if obj.type != 'MESH' or obj.name not in CAR_NAMES:
        bpy.data.objects.remove(obj, do_unlink=True)

for old_name, new_name in WHEEL_RENAME.items():
    o = bpy.data.objects.get(old_name)
    if o:
        o.name = new_name
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.origin_set(type='ORIGIN_GEOMETRY', center='BOUNDS')

# Keep materials clean & downscale >1024px textures
for mat in bpy.data.materials:
    if not mat.use_nodes or not mat.node_tree:
        continue
    for n in list(mat.node_tree.nodes):
        if n.type == 'TEX_IMAGE' and n.image:
            img = n.image
            if img.size[0] == 0 and not img.packed_file:
                mat.node_tree.nodes.remove(n)
            elif max(img.size[0], img.size[1]) > 1024:
                r = 1024.0 / max(img.size[0], img.size[1])
                try:
                    img.scale(max(64, int(img.size[0]*r)), max(64, int(img.size[1]*r)))
                except Exception:
                    pass

bpy.ops.object.select_all(action='DESELECT')
for obj in bpy.data.objects:
    if obj.type == 'MESH':
        obj.select_set(True)

out = r'e:\Projects\AR\ar_car\public\models\underground_garage.glb'
bpy.ops.export_scene.gltf(
    filepath=out,
    export_format='GLB',
    use_selection=True,
    export_apply=True,
    export_materials='EXPORT',
    export_yup=True,
    export_image_format='JPEG',
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=6,
)
print(f'EXTRACTED_CAR_OK: {os.path.getsize(out)/(1024*1024):.2f} MB')
