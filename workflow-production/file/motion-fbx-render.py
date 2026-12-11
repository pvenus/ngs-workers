"""Retarget one FBX clip to the private Walk · Unlit guide and render eight views."""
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
from mathutils import Matrix, Vector
from bpy_extras.object_utils import world_to_camera_view

MAX_INPUT = 768 * 1024
MAX_CLIP = 2 * 1024 * 1024
MAX_DECOMPRESSED = 24 * 1024 * 1024
MAX_SECONDS = 10
FPS = 24
SIZE = 432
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
    # needed: the independent guide supplies the entire rendered appearance.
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
    count = min(240, FPS * MAX_SECONDS, max(2, round(seconds * FPS) + 1))
    require(count / FPS <= MAX_SECONDS, 'FBX_CLIP_TIMING')
    require(sum(len(m.data.vertices) for m in meshes) <= 120000 and
            sum(len(m.data.polygons) for m in meshes) <= 160000, 'FBX_MESH_LIMIT')
    frames = [start + (end-start)*i/(count-1) for i in range(count)]
    return scene, rig, frames


def pose(scene, frame):
    whole = math.floor(frame)
    scene.frame_set(whole, subframe=frame-whole)


def normalized(name):
    return re.sub(r'[^a-z0-9]', '', name.lower().rsplit(':', 1)[-1])


def bindings(rig):
    # Mixamo and the guide's native humanoid names use the same target rig.
    names = {}
    for bone in rig.pose.bones:
        names.setdefault(normalized(bone.name), []).append(bone)
    aliases = {
        'pelvis': ('Hips', 'Pelvis'), 'spine_01': ('Spine', 'Spine01'),
        'spine_02': ('Spine1', 'Spine02'), 'spine_03': ('Spine2', 'Spine03'),
        'neck_01': ('Neck', 'Neck01'), 'Head': ('Head',),
    }
    optional = {'spine_02', 'spine_03'}
    for side, src in (('l','Left'), ('r','Right')):
        for dst,label in (('clavicle','Shoulder'), ('upperarm','Arm'), ('lowerarm','ForeArm'),
                          ('hand','Hand'), ('thigh','UpLeg'), ('calf','Leg'), ('foot','Foot'), ('ball','ToeBase')):
            key = f'{dst}_{side}'
            aliases[key] = (src+label, key, label+src)
            if dst in ('clavicle','ball'):
                optional.add(key)
        for name in ('thumb','index','middle','ring','pinky'):
            for i in range(1,4):
                key = f'{name}_{i:02d}_{side}'
                aliases[key] = (f'{src}Hand{name.title()}{i}', key)
                optional.add(key)
    result = {}
    for key, candidates in aliases.items():
        for candidate in candidates:
            matches = names.get(normalized(candidate))
            if matches is not None:
                require(len(matches)==1, 'FBX_HUMANOID_BONE_AMBIGUOUS')
                result[key] = matches[0]
                break
        else:
            require(key in optional, 'FBX_HUMANOID_RIG_UNSUPPORTED')
    require(len({bone.name for bone in result.values()})==len(result), 'FBX_HUMANOID_BONE_AMBIGUOUS')
    return result


def sample(scene, rig, frames):
    select = bindings(rig)
    pose(scene, frames[0])
    rest = {name:rig.matrix_world @ bone.bone.matrix_local for name,bone in select.items()}
    rotations = {name:mat.to_quaternion().inverted() for name,mat in rest.items()}
    left, right = rest['foot_l'].translation, rest['foot_r'].translation
    hip_height = rest['pelvis'].translation.z - (left.z+right.z)/2
    require(math.isfinite(hip_height) and hip_height>1e-5, 'FBX_INVALID_GEOMETRY')
    result = []
    for f in frames:
        pose(scene, f)
        matrices = {name:rig.matrix_world @ bone.matrix for name,bone in select.items()}
        require(all(math.isfinite(v) and abs(v)<=100000 for m in matrices.values()
                    for row in m for v in row),'FBX_INVALID_GEOMETRY')
        root = matrices['pelvis'].translation-rest['pelvis'].translation
        result.append((root, {name:m.to_quaternion() @ rotations[name] for name,m in matrices.items()}))
    return result,hip_height


def retarget(guide, samples, hip_height):
    bpy.ops.wm.open_mainfile(filepath=str(guide),load_ui=False)
    scene = bpy.context.scene
    rigs = [o for o in scene.objects if o.type=='ARMATURE']
    body = scene.objects.get('Mannequin')
    require(len(rigs)==1 and body is not None and len(scene.objects)==5 and
            all(scene.objects.get(x) is not None for x in ('GuideNose','GuideEyeL','GuideEyeR')),
            'FBX_GUIDE_STRUCTURE')
    rig = rigs[0]
    require(rig.matrix_world==Matrix.Identity(4) and not bpy.data.libraries, 'FBX_GUIDE_STRUCTURE')
    rig.animation_data_clear()
    rest = {p.name:p.bone.matrix_local.copy() for p in rig.pose.bones}
    target_hip = rest['pelvis'].translation
    scale = target_hip.z/hip_height
    require(math.isfinite(scale) and 0<scale<100000, 'FBX_INVALID_GEOMETRY')
    def depth(b):
        d = 0
        while b.parent:
            d += 1
            b = b.parent
        return d
    order = sorted(rig.pose.bones,key=depth)
    prior = {}
    for i,(root, delta) in enumerate(samples,1):
        scene.frame_set(i)
        solved = {}
        for b in order:
            r = rest[b.name]
            base = solved[b.parent.name] @ rest[b.parent.name].inverted() @ r if b.parent else r
            if b.name not in delta:
                solved[b.name] = base
                continue
            p = target_hip+root*scale if b.name=='pelvis' else base.translation
            q = delta[b.name] @ r.to_quaternion()
            solved[b.name] = Matrix.LocRotScale(p,q,None)
            loc,rot,_ = (base.inverted() @ solved[b.name]).decompose()
            if b.name in prior:
                rot.make_compatible(prior[b.name])
            prior[b.name] = rot.copy()
            b.rotation_mode = 'QUATERNION'
            b.rotation_quaternion = rot
            if b.name=='pelvis':
                b.location = loc
                b.keyframe_insert('location',frame=i,group=b.name)
            b.keyframe_insert('rotation_quaternion',frame=i,group=b.name)
    # Ground the complete clip once, never individual frames or directions.
    def bbox(obj,frame):
        scene.frame_set(frame)
        e = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
        return [e.matrix_world @ Vector(p) for p in e.bound_box]
    points = [p for f in range(1,len(samples)+1) for p in bbox(body,f)]
    require(all(math.isfinite(v) for p in points for v in p),'FBX_INVALID_GEOMETRY')
    rig.location.z -= min(p.z for p in points)
    scene.frame_start,scene.frame_end = 1,len(samples)
    scene.render.fps,scene.render.fps_base = FPS,1
    return scene, body, bbox


def configure(scene):
    render = scene.render
    render.engine = 'BLENDER_WORKBENCH'
    scene.display.render_aa = 'FXAA'
    shade = scene.display.shading
    shade.light = 'FLAT'
    shade.color_type = 'MATERIAL'
    shade.show_shadows = shade.show_cavity = shade.show_specular_highlight = shade.show_object_outline = False
    shade.background_type = 'WORLD'
    scene.world = bpy.data.worlds.new('Walk Flat Backdrop')
    scene.world.color = (.791,.838,.88)
    scene.view_settings.view_transform = 'Standard'
    scene.view_settings.look = 'None'
    render.film_transparent = True
    render.resolution_x = render.resolution_y = SIZE
    render.resolution_percentage = 100
    render.pixel_aspect_x = render.pixel_aspect_y = 1
    render.image_settings.file_format = 'PNG'
    render.image_settings.color_mode = 'RGBA'
    render.image_settings.color_depth = '8'
    render.image_settings.compression = 10
    render.threads_mode,render.threads = 'FIXED',4
    cam = bpy.data.objects.new('Walk Unlit Camera', bpy.data.cameras.new('Walk Unlit Camera'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = 'ORTHO'
    cam.data.ortho_scale = 3.2
    return cam


def render_scene(scene, body, bbox, count, output):
    render = scene.render
    camera = configure(scene)
    center = Vector((0,0,.86))
    frames = range(1,count+1)
    for i, direction in enumerate(DIRECTIONS):
        angle = i * math.pi / 4
        camera.location = center + Vector((-math.sin(angle)*7.5, math.cos(angle)*7.5, 2.3))
        camera.rotation_euler = (center-camera.location).to_track_quat('-Z', 'Y').to_euler()
        # The approved camera is fixed; fail rather than publish a cropped clip.
        for frame in frames:
            for point in bbox(body,frame):
                uv = world_to_camera_view(scene,camera,point)
                require(.02<uv.x<.98 and .02<uv.y<.98,'FBX_GUIDE_OUT_OF_FRAME')
        with tempfile.TemporaryDirectory(prefix='motion-view-', dir=output) as folder:
            root = Path(folder)
            for index, frame in enumerate(frames):
                pose(scene, frame)
                render.filepath = str(root / f'{index:04d}.png')
                bpy.ops.render.render(write_still=True)
            try:
                result = subprocess.run([FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error',
                    '-framerate', str(FPS), '-i', str(root / '%04d.png'), '-filter_complex',
                    'color=c=0xE6EDF1:s=768x432:r=24[bg];[bg][0:v]overlay=168:0:shortest=1:format=auto,format=yuv420p',
                    '-an', '-frames:v',
                    str(len(frames)), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
                    '-crf', '20', '-maxrate', '1000k', '-bufsize', '1000k', '-threads', '2',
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
    require(len(args) == 3, 'FBX_RENDER_ARGUMENTS')
    source, output, guide = map(Path, args)
    require(output.is_dir() and not output.is_symlink() and not any(output.iterdir()),
            'FBX_OUTPUT_NOT_EMPTY')
    inspect_binary(source)
    scene, rig, frames = read_motion(source)
    samples, hip_height = sample(scene,rig,frames)
    scene,body,bbox = retarget(guide,samples,hip_height)
    render_scene(scene,body,bbox,len(samples),output)


if __name__ == '__main__':
    try:
        main()
    except Rejected as rejection:
        print('MOTION_FBX_RENDER_ERROR:' + str(rejection), file=sys.stderr, flush=True)
        raise
