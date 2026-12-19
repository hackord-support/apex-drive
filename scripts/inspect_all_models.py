import sys
import os
import bpy

def report():
    meshes = [o for o in bpy.data.objects if o.type == 'MESH' and o.data]
    total_verts = sum(len(o.data.vertices) for o in meshes)
    print(f"TOTAL_OBJECTS={len(bpy.data.objects)} MESHES={len(meshes)} TOTAL_VERTS={total_verts}")
    # Print top 25 largest meshes by vert count
    meshes_sorted = sorted(meshes, key=lambda o: len(o.data.vertices), reverse=True)
    for o in meshes_sorted[:25]:
        d = o.dimensions
        loc = o.matrix_world.translation
        print(f"  MESH {o.name!r} verts={len(o.data.vertices)} dims=({d.x:.2f},{d.y:.2f},{d.z:.2f}) loc=({loc.x:.2f},{loc.y:.2f},{loc.z:.2f}) mats={[m.name for m in o.data.materials if m][:3]}")
    if len(meshes) > 25:
        print(f"  ... ({len(meshes) - 25} more meshes)")
    imgs = [(i.name, i.size[0], i.size[1], bool(i.packed_file)) for i in bpy.data.images]
    print(f"IMAGES={imgs[:10]}")

if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if args:
        path = args[0]
        ext = os.path.splitext(path)[1].lower()
        print(f"\n========== INSPECTING: {path} ==========")
        if ext != '.blend':
            bpy.ops.wm.read_factory_settings(use_empty=True)
            if ext == '.obj':
                bpy.ops.wm.obj_import(filepath=path)
            elif ext == '.fbx':
                bpy.ops.import_scene.fbx(filepath=path)
    report()
