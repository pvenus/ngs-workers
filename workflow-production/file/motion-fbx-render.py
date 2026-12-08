"""Render one binary FBX clip from eight orthographic cameras for the file worker."""
import math
import os
import re
from pathlib import Path
import stat
import struct
import subprocess
import sys
import tempfile
import zlib

import bpy
from mathutils import Vector

MAX_INPUT = 768 * 1024
MAX_CLIP = 2 * 1024 * 1024
MAX_DECOMPRESSED = 24 * 1024 * 1024
MAX_SECONDS = 10
SIZE = 512
DIRECTIONS = ('n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw')
FBX_MAGIC = b'Kaydara FBX Binary  \x00\x1a\x00'
FFMPEG = '/opt/homebrew/bin/ffmpeg'


class Rejected(ValueError):
    pass


def require(condition, code):
    if not condition:
        raise Rejected(code)


def inspect_binary(path):
    """Bound the parser's allocations before letting Blender open an attachment."""
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and 27 <= st.st_size <= MAX_INPUT, 'FBX_INPUT_SIZE')
    data = memoryview(path.read_bytes())
    require(data[:23] == FBX_MAGIC, 'FBX_BINARY_REQUIRED')
    version, = struct.unpack_from('<I', data, 23)
    require(7100 <= version < 8000, 'FBX_UNSUPPORTED_VERSION')
    header = struct.Struct('<QQQB' if version >= 7500 else '<IIIB')
    array_header = struct.Struct('<III')
    counts = {'AnimationStack': 0, 'AnimationLayer': 0}
    scalar = dict(zip(b"ZYBCIFDL", (1, 2, 1, 1, 4, 4, 8, 8)))
    array = dict(zip(b'bcifld', (1, 1, 4, 4, 8, 8)))
    expanded = budget = 0

    def read_node(i, limit, parent, depth):
        nonlocal expanded, budget
        require(i + header.size <= limit and depth <= 48, 'FBX_INVALID_STRUCTURE')
        end, count, prop_len, name_len = header.unpack_from(data, i)
        i += header.size
        if not (end or count or prop_len or name_len):
            return i, False
        prop_end = i + name_len + prop_len
        require(name_len and end <= limit and prop_end <= end and count <= prop_len,
                'FBX_INVALID_STRUCTURE')
        budget += 1 + count
        require(budget <= 180000, 'FBX_TOO_COMPLEX')
        name = bytes(data[i:i+name_len])
        i += name_len
        if parent == b'Objects':
            for key in counts:
                if name == key.encode('ascii'):
                    counts[key] += 1
        for _ in range(count):
            require(i < prop_end, 'FBX_INVALID_PROPERTY')
            kind = data[i]
            i += 1
            if kind in scalar:
                i += scalar[kind]
            elif kind in b'RS':
                require(i + 4 <= prop_end, 'FBX_INVALID_PROPERTY')
                i += 4 + struct.unpack_from('<I', data, i)[0]
            elif kind in array:
                require(i + 12 <= prop_end, 'FBX_INVALID_PROPERTY')
                size, encoding, packed = array_header.unpack_from(data, i)
                i += 12
                require(i + packed <= prop_end and encoding in (0, 1), 'FBX_INVALID_PROPERTY')
                expected = size * array[kind]
                expanded += expected
                require(expanded <= MAX_DECOMPRESSED, 'FBX_TOO_COMPLEX')
                if encoding == 0:
                    require(packed == expected, 'FBX_INVALID_ARRAY')
                else:
                    try:
                        inflate = zlib.decompressobj()
                        raw = inflate.decompress(data[i:i+packed], expected + 1)
                    except zlib.error:
                        raise Rejected('FBX_INVALID_ARRAY') from None
                    require(inflate.eof and not inflate.unused_data and len(raw) == expected,
                            'FBX_INVALID_ARRAY')
                i += packed
            else:
                raise Rejected('FBX_INVALID_PROPERTY')
            require(i <= prop_end, 'FBX_INVALID_PROPERTY')
        require(i == prop_end, 'FBX_INVALID_PROPERTY')
        while i < end:
            i, has_node = read_node(i, end, name, depth+1)
            require(has_node or i == end, 'FBX_INVALID_STRUCTURE')
        return end, True

    i = 27
    while True:
        i, has_node = read_node(i, len(data), None, 0)
        if not has_node:
            break
    require(counts['AnimationStack'] == 1 and counts['AnimationLayer'] == 1,
            'FBX_SINGLE_CLIP_REQUIRED')


def action_of(obj):
    return obj.animation_data.action if obj.animation_data else None


def read_motion(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # This importer otherwise reads even explicit absolute and parent-traversal
    # image paths with use_image_search=False. Input video references are never
    # needed: the scene uses only a neutral single-color material.
    from io_scene_fbx import import_fbx
    placeholder = bpy.data.images.new('motion-untextured', width=1, height=1)
    read_texture = import_fbx.blen_read_texture_image
    import_fbx.blen_read_texture_image = lambda *_: placeholder
    try:
        result = bpy.ops.import_scene.fbx(filepath=str(path), use_custom_props=False,
                                           use_image_search=False, use_anim=True,
                                           use_subsurf=False, use_custom_normals=False,
                                           ignore_leaf_bones=False)
    except (RuntimeError, TypeError, ValueError, IndexError, KeyError):
        raise Rejected('FBX_IMPORT_FAILED') from None
    finally:
        import_fbx.blen_read_texture_image = read_texture
    require(result == {'FINISHED'}, 'FBX_IMPORT_FAILED')
    scene = bpy.context.scene
    rigs = [o for o in scene.objects if o.type == 'ARMATURE' and action_of(o)]
    require(len(rigs) == 1, 'FBX_ONE_ANIMATED_RIG_REQUIRED')
    rig = rigs[0]
    require(1 <= len(rig.pose.bones) <= 512, 'FBX_RIG_BONE_LIMIT')
    # The FBX clip can include animated ancestors/root motion or shape keys.
    # Include those tracks in the same clip interval without counting a second
    # action-object as an independent animation.
    related = {rig, *rig.children_recursive}
    parent = rig.parent
    while parent is not None:
        related.add(parent)
        parent = parent.parent
    meshes = [o for o in scene.objects if o.type == 'MESH' and
              any(m.type == 'ARMATURE' and m.object == rig for m in o.modifiers)]
    related.update(meshes)
    actions = [a for o in related if (a := action_of(o))]
    actions.extend(a for o in meshes if o.data.shape_keys and (a := action_of(o.data.shape_keys)))
    ranges = [tuple(a.frame_range) for a in actions]
    start, end = min(a for a, _ in ranges), max(b for _, b in ranges)
    source_fps = scene.render.fps / scene.render.fps_base
    require(all(map(math.isfinite, (start, end, source_fps))) and
            1 <= source_fps <= 240 and end > start and abs(start) <= 100000 and abs(end) <= 100000,
            'FBX_CLIP_TIMING')
    seconds = (end - start) / source_fps
    require(0 < seconds <= MAX_SECONDS, 'FBX_CLIP_TOO_LONG')
    fps = min(30, max(1, round(source_fps)))
    count = min(240, 10 * fps, max(2, round(seconds * fps) + 1))
    require(count / fps <= MAX_SECONDS, 'FBX_CLIP_TIMING')
    require(sum(len(m.data.vertices) for m in meshes) <= 120000 and
            sum(len(m.data.polygons) for m in meshes) <= 160000, 'FBX_MESH_LIMIT')
    frames = [start + (end-start)*i/(count-1) for i in range(count)]
    return scene, rig, meshes, fps, frames


def pose(scene, frame):
    whole = math.floor(frame)
    scene.frame_set(whole, subframe=frame-whole)


def bone_label(bone):
    return re.sub(r'[^a-z0-9]', '', bone.name.lower().rsplit(':', 1)[-1])


def visible_bones(rig):
    for bone in rig.pose.bones:
        name = bone_label(bone)
        if name.endswith('end') or name.startswith(('ik', 'target', 'pole')):
            continue
        if bone.parent is None and bone.children and name in ('root', 'armature', 'rootmotion'):
            continue
        yield bone


def points(scene, rig, meshes, frame):
    pose(scene, frame)
    if meshes:
        deps = bpy.context.evaluated_depsgraph_get()
        for m in meshes:
            evaluated = m.evaluated_get(deps)
            for corner in evaluated.bound_box:
                yield evaluated.matrix_world @ Vector(corner)
    else:
        for bone in visible_bones(rig):
            yield rig.matrix_world @ bone.head
            yield rig.matrix_world @ bone.tail


def framing(scene, rig, meshes, frames):
    low = Vector((math.inf,)*3)
    high = Vector((-math.inf,)*3)
    for frame in frames:
        for p in points(scene, rig, meshes, frame):
            require(all(map(math.isfinite, p)) and all(abs(v) <= 100000 for v in p),
                    'FBX_INVALID_GEOMETRY')
            for idx, val in enumerate(p):
                low[idx] = min(low[idx], val)
                high[idx] = max(high[idx], val)
    diameter = (high-low).length
    require(math.isfinite(diameter) and diameter > 1e-5, 'FBX_INVALID_GEOMETRY')
    return (low + high) / 2, diameter


def configure(scene, meshes, diameter):
    for obj in list(scene.objects):
        obj.hide_render = obj not in meshes
    for obj in meshes:
        obj.color = (0.65, 0.65, 0.65, 1)
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    # Workbench never evaluates imported material nodes, images, light or cameras.
    scene.render.engine = 'BLENDER_WORKBENCH'
    shade = scene.display.shading
    shade.light = 'STUDIO'
    shade.studiolight_rotate_z = 0
    shade.color_type = 'OBJECT'
    shade.show_shadows = False
    shade.show_cavity = True
    shade.cavity_type = 'BOTH'
    shade.show_object_outline = True
    shade.background_type = 'WORLD'
    scene.world = bpy.data.worlds.new('Motion background')
    scene.world.color = (0.035, 0.035, 0.035)
    scene.view_settings.view_transform = 'Standard'
    scene.render.film_transparent = False
    scene.render.resolution_x = scene.render.resolution_y = SIZE
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.color_depth = '8'
    scene.render.image_settings.compression = 10
    cam = bpy.data.objects.new('Motion camera', bpy.data.cameras.new('Motion camera'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = 'ORTHO'
    # One scale for all views/frames avoids per-direction or per-frame pulsing.
    cam.data.ortho_scale = diameter * 1.18
    cam.data.clip_start = max(1e-5, diameter * 0.01)
    cam.data.clip_end = diameter * 8
    return cam


def mannequin(scene, rig, diameter):
    """Make armature-only motion readable without guessing a humanoid asset."""
    bones = list(visible_bones(rig))
    by_name = {bone_label(b): b for b in bones}
    pelvis = next((b for n,b in by_name.items() if n.startswith(('pelvis', 'hips'))), None)
    neck = next((b for n,b in by_name.items() if n.startswith('neck')), None)
    head = next((b for n,b in by_name.items() if n.startswith('head')), None)
    humanoid = pelvis is not None and neck is not None
    items = []
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10)
    template = bpy.context.object
    unit = template.data
    for face in unit.polygons:
        face.use_smooth = True

    def orb(color):
        o = bpy.data.objects.new('Motion mannequin', unit)
        o.color = color
        scene.collection.objects.link(o)
        return o

    torso_color = (0.37, 0.48, 0.54, 1)
    limb_color = (0.52, 0.6, 0.63, 1)
    end_color = (0.74, 0.77, 0.78, 1)
    leg_color = (0.26, 0.33, 0.40, 1)
    for bone in bones:
        name = bone_label(bone)
        if humanoid and (name.startswith(('pelvis','hips','spine','clavicle','neck','head',
                'thumb','index','middle','ring','pinky','little','ball','toe'))):
            continue
        if 'thigh' in name or 'upleg' in name:
            radius, color = 0.045, leg_color
        elif any(n in name for n in ('calf','leg','shin')):
            radius, color = 0.034, leg_color
        elif any(n in name for n in ('foot','ankle')):
            radius, color = 0.031, leg_color
        elif 'arm' in name:
            radius, color = 0.030, limb_color
        elif 'hand' in name:
            radius, color = 0.027, end_color
        elif 'head' in name:
            radius, color = 0.058, end_color
        else:
            radius, color = 0.029, torso_color
        items.append((bone, orb(color), diameter * radius))
    require(bool(items) or humanoid, 'FBX_INVALID_GEOMETRY')
    if humanoid:
        body, hip, skull = orb(torso_color), orb(leg_color), orb(end_color)
        nose = orb((0.56, 0.62, 0.66, 1))
        anchor = head if head is not None else neck
        rest_rotation = (rig.matrix_world @ anchor.matrix).to_quaternion()
    bpy.data.objects.remove(template, do_unlink=True)

    def aim(obj, a, b, width, depth=None, along=0.62):
        axis = b-a
        obj.location = (a+b) / 2
        obj.rotation_mode = 'QUATERNION'
        if axis.length > 1e-8:
            obj.rotation_quaternion = axis.to_track_quat('Z', 'Y')
        obj.scale = (width, width if depth is None else depth, max(axis.length * along, width))

    def update():
        world = rig.matrix_world
        for bone, obj, radius in items:
            aim(obj, world @ bone.head, world @ bone.tail, radius)
        if humanoid:
            a, b = world @ pelvis.head, world @ neck.head
            aim(body, a.lerp(b, .12), b, diameter*.112, diameter*.065)
            aim(hip, a, a.lerp(b, .27), diameter*.084, diameter*.058)
            h = world @ (head.head if head is not None else neck.tail)
            rotation = (world @ anchor.matrix).to_quaternion() @ rest_rotation.inverted()
            skull.location = h + rotation @ Vector((0,0,diameter*.045))
            skull.rotation_mode = 'QUATERNION'
            skull.rotation_quaternion = rotation
            skull.scale = tuple(diameter*r for r in (.063,.054,.076))
            # A neutral nose silhouette makes the front/back readable without
            # inventing features, textures, or outfit from the input clip.
            nose.location = skull.location + rotation @ Vector((0,-diameter*.052,0))
            nose.rotation_mode = 'QUATERNION'
            nose.rotation_quaternion = rotation
            nose.scale = tuple(diameter*r for r in (.017,.028,.020))
    return update


def render_scene(scene, camera, center, diameter, fps, frames, output, update):
    render = scene.render
    # Pin media parameters. PNGs are discarded immediately after encoding a view.
    for i, direction in enumerate(DIRECTIONS):
        angle = i * math.pi / 4
        camera.location = center + diameter * 2.6 * Vector((-math.sin(angle), math.cos(angle), 0.27))
        camera.rotation_euler = (center-camera.location).to_track_quat('-Z', 'Y').to_euler()
        with tempfile.TemporaryDirectory(prefix='motion-view-', dir=output) as folder:
            root = Path(folder)
            for index, frame in enumerate(frames):
                pose(scene, frame)
                update()
                render.filepath = str(root / f'{index:04d}.png')
                bpy.ops.render.render(write_still=True)
            try:
                result = subprocess.run([FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error',
                    '-framerate', str(fps), '-i', str(root / '%04d.png'), '-an', '-frames:v',
                    str(len(frames)), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
                    '-crf', '23', '-maxrate', '1000k', '-bufsize', '1000k', '-threads', '2',
                    '-movflags', '+faststart', '-metadata', 'comment=motion-preset-'+direction,
                    str(root / 'clip.mp4')], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE, check=False)
            except OSError:
                raise Rejected('FBX_ENCODER_UNAVAILABLE') from None
            require(result.returncode == 0, 'FBX_VIDEO_ENCODE_FAILED')
            clip = root / 'clip.mp4'
            require(12 < clip.stat().st_size <= MAX_CLIP, 'FBX_VIDEO_SIZE')
            os.replace(clip, output / (direction+'.mp4'))


def main():
    args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
    require(len(args) == 2, 'FBX_RENDER_ARGUMENTS')
    source, output = map(Path, args)
    require(output.is_dir() and not output.is_symlink() and not any(output.iterdir()),
            'FBX_OUTPUT_NOT_EMPTY')
    inspect_binary(source)
    scene, rig, meshes, fps, frames = read_motion(source)
    center, diameter = framing(scene, rig, meshes, frames)
    camera = configure(scene, meshes, diameter)
    pose(scene, frames[0])
    update = (lambda: None) if meshes else mannequin(scene, rig, diameter)
    render_scene(scene, camera, center, diameter, fps, frames, output, update)


if __name__ == '__main__':
    try:
        main()
    except Rejected as rejection:
        print('MOTION_FBX_RENDER_ERROR:' + str(rejection), file=sys.stderr, flush=True)
        raise
