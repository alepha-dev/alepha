"""The pictures of the 1.0 post's launch scene (`public/blog/v1/`), from Blender.

    blender -b -P blog-launch-render.py -- <mode> <out.png> <width> <samples> [haze]

modes: pad, padlit (1600 wide, 320 samples, haze 0.002), rocket, rocketlit
(1280, 320), button_up, button_down (640, 256), full (a preview of it all).

It reads `logo.png` beside it: `public/logo.svg` rasterized 1200 pixels wide on
a transparent background, then trimmed. Each launch mode also writes a `.json`
with where things are in the frame: `BlogLaunch.tsx` holds those numbers. The
PNGs are then converted with `cwebp`; the two buttons are first cropped to
their common box.
"""

import json
import math
import os
import random
import sys

import bmesh
import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :]
MODE, OUT, WIDTH, SAMPLES = argv[0], argv[1], int(argv[2]), int(argv[3])
HAZE = float(argv[4]) if len(argv) > 4 else 0.0
HERE = os.path.dirname(os.path.abspath(__file__))

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
random.seed(4)


# ----------------------------------------------------------------------------
# helpers


def link(name, bm, mats, smooth=False):
    if smooth:
        for face in bm.faces:
            face.smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    for mat in mats:
        mesh.materials.append(mat)
    scene.collection.objects.link(obj)
    return obj


def principled(name, color, rough=0.5, metal=0.0, coat=0.0, emit=None, strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if coat:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.08
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1)
        bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def lathe(bm, profile, seg=96, mat_of=None):
    rings = []
    for r, z in profile:
        if r < 1e-6:
            rings.append([bm.verts.new((0, 0, z))])
        else:
            rings.append(
                [
                    bm.verts.new(
                        (
                            r * math.cos(2 * math.pi * i / seg),
                            r * math.sin(2 * math.pi * i / seg),
                            z,
                        )
                    )
                    for i in range(seg)
                ]
            )
    for index in range(len(rings) - 1):
        a, b = rings[index], rings[index + 1]
        mid = (profile[index][1] + profile[index + 1][1]) / 2
        for i in range(seg):
            j = (i + 1) % seg
            if len(a) == 1 and len(b) == 1:
                continue
            if len(a) == 1:
                face = bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1:
                face = bm.faces.new((a[i], a[j], b[0]))
            else:
                face = bm.faces.new((a[i], a[j], b[j], b[i]))
            face.material_index = mat_of(mid, (i + 0.5) / seg) if mat_of else 0


def beam(bm, p1, p2, radius, seg=8, mat=0):
    p1, p2 = Vector(p1), Vector(p2)
    axis = p2 - p1
    length = axis.length
    rot = Vector((0, 0, 1)).rotation_difference(axis).to_matrix().to_4x4()
    matrix = Matrix.Translation((p1 + p2) / 2) @ rot
    made = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        segments=seg,
        radius1=radius,
        radius2=radius,
        depth=length,
        matrix=matrix,
    )
    for vert in made["verts"]:
        for face in vert.link_faces:
            face.material_index = mat


def box(bm, center, size, mat=0):
    made = bmesh.ops.create_cube(bm, size=1.0)
    scale = Matrix.Diagonal((*size, 1))
    for vert in made["verts"]:
        vert.co = scale @ vert.co
        vert.co += Vector(center)
        for face in vert.link_faces:
            face.material_index = mat


def aim(obj, target):
    direction = Vector(target) - obj.location
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def spot(name, location, target, energy, color, size=0.5, blend=0.6, radius=1.0):
    data = bpy.data.lights.new(name, "SPOT")
    data.energy = energy
    data.color = color
    data.spot_size = size
    data.spot_blend = blend
    data.shadow_soft_size = radius
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    scene.collection.objects.link(obj)
    aim(obj, target)
    return obj


def point(name, location, energy, color, radius=0.5):
    data = bpy.data.lights.new(name, "POINT")
    data.energy = energy
    data.color = color
    data.shadow_soft_size = radius
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    scene.collection.objects.link(obj)
    return obj


def frame_box(camera, points):
    """The frame rectangle (0..1, y up) around world points."""
    xs, ys = [], []
    for co in points:
        view = world_to_camera_view(scene, camera, Vector(co))
        xs.append(view.x)
        ys.append(view.y)
    return min(xs), max(xs), min(ys), max(ys)


def setup_render(width, height):
    render = scene.render
    render.engine = "CYCLES"
    render.resolution_x = width
    render.resolution_y = height
    render.resolution_percentage = 100
    render.film_transparent = True
    render.image_settings.file_format = "PNG"
    render.image_settings.color_mode = "RGBA"
    render.image_settings.color_depth = "8"
    render.filepath = OUT
    cycles = scene.cycles
    cycles.samples = SAMPLES
    cycles.use_adaptive_sampling = True
    cycles.adaptive_threshold = 0.02
    cycles.use_denoising = True
    cycles.max_bounces = 6
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for device in prefs.devices:
            device.use = True
        cycles.device = "GPU"
    except Exception as error:  # noqa: BLE001
        print("GPU not set:", error)
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception as error:  # noqa: BLE001
        print("look not set:", error)


# ----------------------------------------------------------------------------
# rocket

R = 1.4
NOSE_FROM = 7.5
TOP = 14.0
RHO = (R * R + (TOP - NOSE_FROM) ** 2) / (2 * R)


def hull_radius(z):
    if z <= 4.0:
        return 0.97 + (R - 0.97) * math.sin(math.pi / 2 * (z - 0.5) / 3.5)
    if z <= NOSE_FROM:
        return R
    return max(0.0, math.sqrt(RHO * RHO - (z - NOSE_FROM) ** 2) + R - RHO)


GREEN = (0.012, 0.21, 0.045)


def hull_white():
    mat = bpy.data.materials.new("hull-white")
    mat.use_nodes = True
    tree = mat.node_tree
    nodes, links = tree.nodes, tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.34
    bsdf.inputs["Coat Weight"].default_value = 0.35
    bsdf.inputs["Coat Roughness"].default_value = 0.12

    coord = nodes.new("ShaderNodeTexCoord")
    split = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coord.outputs["Object"], split.inputs[0])

    # the logo, projected on the side that faces the camera
    logo = bpy.data.images.load(os.path.join(HERE, "logo.png"))
    width = 2.25
    height = width * logo.size[1] / logo.size[0]
    bottom = 7.75
    u = nodes.new("ShaderNodeMath")
    u.operation = "MULTIPLY_ADD"
    u.inputs[1].default_value = 1 / width
    u.inputs[2].default_value = 0.5
    links.new(split.outputs["X"], u.inputs[0])
    v = nodes.new("ShaderNodeMath")
    v.operation = "MULTIPLY_ADD"
    v.inputs[1].default_value = 1 / height
    v.inputs[2].default_value = -bottom / height
    links.new(split.outputs["Z"], v.inputs[0])
    uv = nodes.new("ShaderNodeCombineXYZ")
    links.new(u.outputs[0], uv.inputs["X"])
    links.new(v.outputs[0], uv.inputs["Y"])
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = logo
    tex.extension = "CLIP"
    links.new(uv.outputs[0], tex.inputs["Vector"])
    front = nodes.new("ShaderNodeMath")
    front.operation = "LESS_THAN"
    front.inputs[1].default_value = 0.0
    links.new(split.outputs["Y"], front.inputs[0])
    mask = nodes.new("ShaderNodeMath")
    mask.operation = "MULTIPLY"
    links.new(tex.outputs["Alpha"], mask.inputs[0])
    links.new(front.outputs[0], mask.inputs[1])

    # paint: off-white, a little uneven, darker in the seams between panels
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 1.6
    noise.inputs["Detail"].default_value = 6
    links.new(coord.outputs["Object"], noise.inputs["Vector"])
    ramp = nodes.new("ShaderNodeMapRange")
    ramp.inputs["To Min"].default_value = 0.72
    ramp.inputs["To Max"].default_value = 0.86
    links.new(noise.outputs["Fac"], ramp.inputs["Value"])

    seam = nodes.new("ShaderNodeMath")
    seam.operation = "PINGPONG"
    seam.inputs[1].default_value = 0.85
    links.new(split.outputs["Z"], seam.inputs[0])
    seam_line = nodes.new("ShaderNodeMath")
    seam_line.operation = "LESS_THAN"
    seam_line.inputs[1].default_value = 0.018
    links.new(seam.outputs[0], seam_line.inputs[0])
    shade = nodes.new("ShaderNodeMath")
    shade.operation = "MULTIPLY_ADD"
    shade.inputs[1].default_value = -0.45
    shade.inputs[2].default_value = 1.0
    links.new(seam_line.outputs[0], shade.inputs[0])
    value = nodes.new("ShaderNodeMath")
    value.operation = "MULTIPLY"
    links.new(ramp.outputs[0], value.inputs[0])
    links.new(shade.outputs[0], value.inputs[1])
    paint = nodes.new("ShaderNodeCombineColor")
    for name in ("Red", "Green", "Blue"):
        links.new(value.outputs[0], paint.inputs[name])

    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    links.new(mask.outputs[0], mix.inputs[0])
    links.new(paint.outputs[0], mix.inputs[6])
    links.new(tex.outputs["Color"], mix.inputs[7])
    links.new(mix.outputs[2], bsdf.inputs["Base Color"])

    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    bump.inputs["Distance"].default_value = 0.02
    links.new(shade.outputs[0], bump.inputs["Height"])
    links.new(bump.outputs[0], bsdf.inputs["Normal"])
    return mat


def build_rocket():
    white = hull_white()
    green = principled("hull-green", GREEN, rough=0.3, coat=0.5)
    steel = principled("steel-dark", (0.03, 0.032, 0.035), rough=0.38, metal=1.0)
    glass = principled("glass", (0.01, 0.02, 0.03), rough=0.05, coat=1.0)
    ring = principled("ring", (0.55, 0.56, 0.58), rough=0.25, metal=1.0)

    black = principled("hull-black", (0.012, 0.012, 0.014), rough=0.36, coat=0.3)
    marks = {0.5, 1.15, 4.0, 4.6, 5.1, 5.6, 6.55, 6.95, NOSE_FROM, 11.4, 13.45, TOP}
    zs = sorted(marks | {0.5 + i * (TOP - 0.5) / 160 for i in range(161)})
    profile = [(0.0, 0.5)] + [(hull_radius(z), z) for z in zs]

    def mat_of(z, turn):
        if z > 11.4 or 6.55 < z < 6.95:
            return 1
        if z < 1.15:
            return 2
        if 4.6 < z < 5.6:
            # the roll pattern: black and white quarters, two rows
            return 2 if (int(turn * 4) + (z > 5.1)) % 2 else 0
        return 0

    bm = bmesh.new()
    lathe(bm, profile, seg=128, mat_of=mat_of)
    hull = link("rocket-hull", bm, [white, green, black], smooth=True)

    # a cable raceway and two hatches on the hull
    grey = principled("hull-grey", (0.5, 0.51, 0.52), rough=0.4, coat=0.2)
    bm = bmesh.new()
    turn = math.radians(-58)
    for z0, z1, w, t in ((1.3, 4.0, 0.0, 0.0), (4.0, 7.45, 0.16, 0.06)):
        if not w:
            continue
        made = bmesh.ops.create_cube(bm, size=1.0)
        for vert in made["verts"]:
            vert.co = Vector((vert.co.x * w, vert.co.y * t - (R + t / 2 - 0.01), (z0 + z1) / 2 + vert.co.z * (z1 - z0)))
            vert.co = Matrix.Rotation(turn + math.pi / 2, 4, "Z") @ vert.co
    raceway = link("rocket-raceway", bm, [grey])
    bevel = raceway.modifiers.new("bevel", "BEVEL")
    bevel.width = 0.015

    # nose probe
    bm = bmesh.new()
    lathe(bm, [(0.0, 13.3), (0.035, 13.3), (0.022, 14.9), (0.0, 14.95)], seg=16)
    probe = link("rocket-probe", bm, [ring], smooth=True)

    # engine bell
    bm = bmesh.new()
    lathe(
        bm,
        [(0.0, 0.95), (0.48, 0.95), (0.56, 0.6), (0.86, 0.12), (0.8, 0.12), (0.5, 0.6), (0.0, 0.8)],
        seg=64,
    )
    bell = link("rocket-bell", bm, [steel], smooth=True)

    # fins, at 45 degrees to the camera
    outline = [(1.1, 4.5), (2.9, 1.4), (3.3, 0.85), (3.3, 0.0), (0.85, 0.0), (0.85, 0.6)]
    bm = bmesh.new()
    for quarter in range(4):
        angle = math.pi / 4 + quarter * math.pi / 2
        rot = Matrix.Rotation(angle, 4, "Z")
        front = [bm.verts.new(rot @ Vector((r, 0.035 + 0.03 * (r < 1.5), z))) for r, z in outline]
        back = [bm.verts.new(rot @ Vector((r, -0.035 - 0.03 * (r < 1.5), z))) for r, z in outline]
        bm.faces.new(front)
        bm.faces.new(list(reversed(back)))
        count = len(outline)
        for i in range(count):
            j = (i + 1) % count
            bm.faces.new((front[i], back[i], back[j], front[j]))
    fins = link("rocket-fins", bm, [green])

    # porthole, facing the camera
    z = 10.75
    r = hull_radius(z)
    bm = bmesh.new()
    lathe(bm, [(0.0, 0.0), (0.2, 0.0), (0.2, 0.02), (0.0, 0.03)], seg=48)
    port = link("rocket-port", bm, [glass], smooth=True)
    bm = bmesh.new()
    lathe(bm, [(0.2, -0.02), (0.27, -0.02), (0.275, 0.03), (0.2, 0.05)], seg=48)
    rim = link("rocket-port-rim", bm, [ring], smooth=True)
    slope = math.atan2(hull_radius(z + 0.2) - hull_radius(z - 0.2), 0.4)
    for obj in (port, rim):
        obj.location = (0, -(r - 0.012), z)
        obj.rotation_euler = (math.pi / 2 + slope, 0, 0)

    return [hull, probe, bell, fins, port, rim, raceway]


# ----------------------------------------------------------------------------
# pad

GROUND = -1.6
BEACON = []


def concrete(name, base, scale):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    nodes, links = tree.nodes, tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.82
    coord = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = scale
    noise.inputs["Detail"].default_value = 10
    noise.inputs["Roughness"].default_value = 0.65
    links.new(coord.outputs["Object"], noise.inputs["Vector"])
    ramp = nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0.3
    ramp.inputs["From Max"].default_value = 0.75
    ramp.inputs["To Min"].default_value = base * 0.55
    ramp.inputs["To Max"].default_value = base * 1.25
    links.new(noise.outputs["Fac"], ramp.inputs["Value"])
    color = nodes.new("ShaderNodeCombineColor")
    for socket in ("Red", "Green", "Blue"):
        links.new(ramp.outputs[0], color.inputs[socket])
    links.new(color.outputs[0], bsdf.inputs["Base Color"])
    fine = nodes.new("ShaderNodeTexNoise")
    fine.inputs["Scale"].default_value = scale * 14
    fine.inputs["Detail"].default_value = 4
    links.new(coord.outputs["Object"], fine.inputs["Vector"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.25
    links.new(fine.outputs["Fac"], bump.inputs["Height"])
    links.new(bump.outputs[0], bsdf.inputs["Normal"])
    return mat


def apron():
    mat = concrete("slab-mat", 0.3, 0.3)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes["Principled BSDF"]
    source = bsdf.inputs["Base Color"].links[0].from_socket
    coord = nodes.new("ShaderNodeTexCoord")
    split = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coord.outputs["Object"], split.inputs[0])
    lines = []
    for axis in ("X", "Y"):
        fold = nodes.new("ShaderNodeMath")
        fold.operation = "PINGPONG"
        fold.inputs[1].default_value = 3.0
        links.new(split.outputs[axis], fold.inputs[0])
        line = nodes.new("ShaderNodeMath")
        line.operation = "LESS_THAN"
        line.inputs[1].default_value = 0.035
        links.new(fold.outputs[0], line.inputs[0])
        lines.append(line)
    joint = nodes.new("ShaderNodeMath")
    joint.operation = "MAXIMUM"
    links.new(lines[0].outputs[0], joint.inputs[0])
    links.new(lines[1].outputs[0], joint.inputs[1])
    # scorched around the table
    length = nodes.new("ShaderNodeVectorMath")
    length.operation = "LENGTH"
    links.new(coord.outputs["Object"], length.inputs[0])
    burn = nodes.new("ShaderNodeMapRange")
    burn.interpolation_type = "SMOOTHSTEP"
    burn.inputs["From Min"].default_value = 3.0
    burn.inputs["From Max"].default_value = 10.5
    burn.inputs["To Min"].default_value = 0.22
    burn.inputs["To Max"].default_value = 1.0
    links.new(length.outputs["Value"], burn.inputs["Value"])
    dim = nodes.new("ShaderNodeMath")
    dim.operation = "MULTIPLY_ADD"
    dim.inputs[1].default_value = -0.6
    dim.inputs[2].default_value = 1.0
    links.new(joint.outputs[0], dim.inputs[0])
    factor = nodes.new("ShaderNodeMath")
    factor.operation = "MULTIPLY"
    links.new(dim.outputs[0], factor.inputs[0])
    links.new(burn.outputs[0], factor.inputs[1])
    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs[0].default_value = 1.0
    links.new(source, mix.inputs[6])
    grey = nodes.new("ShaderNodeCombineColor")
    for socket in ("Red", "Green", "Blue"):
        links.new(factor.outputs[0], grey.inputs[socket])
    links.new(grey.outputs[0], mix.inputs[7])
    links.new(mix.outputs[2], bsdf.inputs["Base Color"])
    return mat


def build_pad():
    objs = []
    steel = principled("pad-steel", (0.16, 0.17, 0.18), rough=0.5, metal=0.85)
    red = principled("tower-red", (0.42, 0.045, 0.02), rough=0.5, metal=0.2)
    white = principled("tower-white", (0.62, 0.62, 0.6), rough=0.5, metal=0.2)
    yellow = principled("rail", (0.75, 0.48, 0.02), rough=0.5)
    lamp = principled("lamp", (1, 1, 1), emit=(1.0, 0.93, 0.82), strength=45)
    beacon = principled("beacon", (1, 0.05, 0.02), emit=(1.0, 0.04, 0.02), strength=30)
    dark = principled("treeline", (0.004, 0.006, 0.006), rough=1.0)

    # ground, a lighter slab under the table, the far treeline
    bm = bmesh.new()
    box(bm, (0, 1400, GROUND - 0.25), (3000, 3000, 0.5))
    objs.append(link("ground", bm, [concrete("ground-mat", 0.085, 0.09)]))
    bm = bmesh.new()
    box(bm, (2.5, 4, GROUND + 0.03), (54, 42, 0.06))
    slab = link("slab", bm, [apron()])
    objs.append(slab)

    bm = bmesh.new()
    x = -420.0
    while x < 420:
        w = random.uniform(3, 7)
        h = random.uniform(5, 9) * (0.75 + 0.25 * math.sin(x / 55))
        y = 330 + random.uniform(-8, 8)
        verts = [
            bm.verts.new((x - w, y, GROUND)),
            bm.verts.new((x + w, y, GROUND)),
            bm.verts.new((x + w * 0.35, y, GROUND + h)),
            bm.verts.new((x - w * 0.35, y, GROUND + h * random.uniform(0.85, 1.0))),
        ]
        bm.faces.new(verts)
        x += w * random.uniform(0.5, 0.9)
    objs.append(link("treeline", bm, [dark]))

    # the launch table: a ring on four legs, a deflector under the hole
    bm = bmesh.new()
    lathe(bm, [(1.75, -0.45), (4.1, -0.45), (4.1, 0.0), (1.75, 0.0), (1.75, -0.45)], seg=72)
    lathe(bm, [(0.0, -0.75), (1.9, GROUND)], seg=48)
    for quarter in range(4):
        angle = quarter * math.pi / 2
        cx, cy = 3.65 * math.cos(angle), 3.65 * math.sin(angle)
        box(bm, (cx, cy, (GROUND - 0.45) / 2), (0.34, 0.34, -GROUND - 0.45))
        nx, ny = 3.65 * math.cos(angle + math.pi / 2), 3.65 * math.sin(angle + math.pi / 2)
        beam(bm, (cx, cy, -0.5), (nx, ny, GROUND + 0.1), 0.05)
        beam(bm, (cx, cy, GROUND + 0.1), (nx, ny, -0.5), 0.05)
    objs.append(link("table", bm, [steel]))

    # the service tower
    tx, ty, half = 6.9, 1.2, 1.0
    top = 14.9
    bm = bmesh.new()
    corners = [(tx - half, ty - half), (tx + half, ty - half), (tx + half, ty + half), (tx - half, ty + half)]
    step = 1.8
    levels = [GROUND + i * step for i in range(int((top - GROUND) / step) + 1)]

    def band(z):
        return int((z - GROUND) / 3.6) % 2

    for cx, cy in corners:
        for low, high in zip(levels, levels[1:]):
            beam(bm, (cx, cy, low), (cx, cy, high), 0.085, mat=band(low))
    for index, z in enumerate(levels):
        for i in range(4):
            a, b = corners[i], corners[(i + 1) % 4]
            beam(bm, (*a, z), (*b, z), 0.05, mat=band(z))
            if index < len(levels) - 1:
                up = levels[index + 1]
                if (index + i) % 2:
                    beam(bm, (*a, z), (*b, up), 0.04, mat=band(z))
                else:
                    beam(bm, (*b, z), (*a, up), 0.04, mat=band(z))
    last = levels[-1]
    beam(bm, (tx, ty, last), (tx, ty, last + 2.6), 0.045, mat=1)
    for cx, cy in corners:
        beam(bm, (cx, cy, last), (tx, ty, last + 1.1), 0.04, mat=1)
    objs.append(link("tower", bm, [red, white]))

    # decks, railings and the two arms that reach for the rocket
    bm = bmesh.new()
    for z, reach in ((9.6, 1.85), (5.2, 2.1)):
        box(bm, (tx, ty, z), (2.5, 2.5, 0.08), mat=0)
        box(bm, ((tx - half + reach) / 2, ty, z), (tx - half - reach, 0.9, 0.08), mat=0)
        for side in (-0.45, 0.45):
            beam(bm, (tx - half, ty + side, z + 1.0), (reach, ty + side, z + 1.0), 0.03, mat=1)
            beam(bm, (tx - half, ty + side, z - 0.9), (reach + 1.2, ty + side, z), 0.045, mat=0)
            steps = int((tx - half - reach) / 0.9)
            for k in range(steps + 1):
                px = reach + k * (tx - half - reach) / steps
                beam(bm, (px, ty + side, z), (px, ty + side, z + 1.0), 0.022, mat=1)
    objs.append(link("decks", bm, [steel, yellow]))

    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=0.16)
    ball = link("beacon", bm, [beacon], smooth=True)
    ball.location = (tx, ty, last + 2.7)
    BEACON.append(tuple(ball.location))
    objs.append(ball)

    # floodlight masts in the background
    for name, (mx, my), height, target in (
        ("mast-left", (-11.5, 16), 14.0, (0, 0, 8)),
        ("mast-right", (18.0, 22), 15.5, (0, 0, 8)),
    ):
        bm = bmesh.new()
        beam(bm, (mx, my, GROUND), (mx, my, GROUND + height), 0.16, mat=0)
        box(bm, (mx, my - 0.1, GROUND + height + 0.5), (2.6, 0.25, 1.5), mat=0)
        for col in range(4):
            for row in range(2):
                box(
                    bm,
                    (mx - 0.9 + col * 0.6, my - 0.24, GROUND + height + 0.15 + row * 0.7),
                    (0.42, 0.06, 0.5),
                    mat=1,
                )
        objs.append(link(name, bm, [steel, lamp]))
        spot(name + "-light", (mx, my - 0.6, GROUND + height + 0.5), target, 9000, (1.0, 0.93, 0.82), size=0.75, radius=0.6)
    return objs


def build_lights():
    # the floodlights that are not in the frame
    spot("key", (-40, -38, 22), (0, 0, 6.5), 70000, (0.86, 0.92, 1.0), size=0.5, radius=1.2)
    spot("fill", (30, -52, 9), (1, 0, 5.5), 7000, (1.0, 0.9, 0.78), size=0.55, radius=1.5)
    spot("rim", (34, 36, 16), (0, 0, 7.5), 60000, (1.0, 0.86, 0.7), size=0.5, radius=1.0)
    spot("pool", (4, -40, 26), (3, 2, GROUND), 22000, (0.9, 0.94, 1.0), size=0.85, blend=0.9, radius=2.0)
    world = bpy.data.worlds.new("night")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = (0.012, 0.02, 0.045, 1)
    background.inputs["Strength"].default_value = 1.0
    if HAZE:
        tree = world.node_tree
        volume = tree.nodes.new("ShaderNodeVolumeScatter")
        volume.inputs["Density"].default_value = HAZE
        volume.inputs["Anisotropy"].default_value = 0.55
        tree.links.new(volume.outputs[0], tree.nodes["World Output"].inputs["Volume"])
    scene.world = world


def build_camera():
    data = bpy.data.cameras.new("camera")
    data.lens = 58
    data.sensor_width = 36
    data.shift_y = 0.113
    data.clip_end = 5000
    obj = bpy.data.objects.new("camera", data)
    obj.location = (3.6, -60, 3.0)
    obj.rotation_euler = (math.pi / 2, 0, 0)
    scene.collection.objects.link(obj)
    scene.camera = obj
    return obj


def hide(objs):
    for obj in objs:
        obj.visible_camera = False


def remove(objs):
    for obj in objs:
        bpy.data.objects.remove(obj, do_unlink=True)


def launch_scene():
    rocket = build_rocket()
    pad = build_pad()
    build_lights()
    camera = build_camera()
    height = round(WIDTH * 3 / 4)
    # the frame is 4:3, taller than the 16:9 scene: the extra is sky, so the
    # ground must sit where it does in a 16:9 frame, 7.7% above its bottom edge
    scene.render.resolution_x = WIDTH
    scene.render.resolution_y = height
    probe = Vector((0, 0, GROUND))
    target = 0.0773 * 0.75
    bpy.context.view_layer.update()
    first = world_to_camera_view(scene, camera, probe).y
    camera.data.shift_y += 0.05
    bpy.context.view_layer.update()
    second = world_to_camera_view(scene, camera, probe).y
    camera.data.shift_y += (target - second) / ((second - first) / 0.05)
    bpy.context.view_layer.update()

    corners = []
    for obj in rocket:
        corners += [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
    box_ = frame_box(camera, corners)
    info = {
        "rocket": {"x0": box_[0], "x1": box_[1], "y0": box_[2], "y1": box_[3]},
        "engine": list(world_to_camera_view(scene, camera, Vector((0, 0, 0.12))))[:2],
        "table": list(world_to_camera_view(scene, camera, Vector((0, 0, 0))))[:2],
        "ground": list(world_to_camera_view(scene, camera, Vector((0, 0, GROUND))))[:2],
        "beacon": list(world_to_camera_view(scene, camera, Vector(BEACON[0])))[:2],
        "lamps": [
            list(world_to_camera_view(scene, camera, Vector((-11.5, 15.7, GROUND + 14.5))))[:2],
            list(world_to_camera_view(scene, camera, Vector((18.0, 21.7, GROUND + 16.0))))[:2],
        ],
        "unitsPerMeter": world_to_camera_view(scene, camera, Vector((0, 0, 1))).y
        - world_to_camera_view(scene, camera, Vector((0, 0, 0))).y,
    }

    if MODE in ("padlit", "rocketlit", "fulllit"):
        point("flame", (0, 0, -0.7), 40000, (1.0, 0.42, 0.1), radius=0.7)
        point("flame-up", (0, -2.4, -0.2), 7000, (1.0, 0.5, 0.16), radius=0.5)
    if MODE == "rocketlit":
        # in flight: the pad's floodlights are far below
        for name in ("key", "fill", "rim", "pool", "mast-left-light", "mast-right-light"):
            bpy.data.objects[name].data.energy *= 0.12

    if MODE in ("pad", "padlit"):
        remove(rocket)
        setup_render(WIDTH, height)
    elif MODE in ("rocket", "rocketlit"):
        hide(pad)
        setup_render(WIDTH * 2, height * 2)
        margin = 0.004
        scene.render.use_border = True
        scene.render.use_crop_to_border = True
        scene.render.border_min_x = box_[0] - margin
        scene.render.border_max_x = box_[1] + margin
        scene.render.border_min_y = box_[2] - margin
        scene.render.border_max_y = box_[3] + margin
        info["rocket"] = {
            "x0": box_[0] - margin,
            "x1": box_[1] + margin,
            "y0": box_[2] - margin,
            "y1": box_[3] + margin,
        }
    else:
        setup_render(WIDTH, height)

    with open(os.path.splitext(OUT)[0] + ".json", "w") as handle:
        json.dump(info, handle, indent=2)


# ----------------------------------------------------------------------------
# button


def button_scene():
    body = principled("console", (0.13, 0.14, 0.16), rough=0.5, metal=0.85)
    collar = principled("collar", (0.012, 0.012, 0.014), rough=0.35)
    chrome = principled("chrome", (0.7, 0.71, 0.73), rough=0.14, metal=1.0)
    red = principled("button-red", (0.62, 0.006, 0.006), rough=0.16, coat=1.0)

    # hazard stripes on the top plate
    plate = bpy.data.materials.new("plate")
    plate.use_nodes = True
    nodes, links = plate.node_tree.nodes, plate.node_tree.links
    bsdf = nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.45
    coord = nodes.new("ShaderNodeTexCoord")
    split = nodes.new("ShaderNodeSeparateXYZ")
    links.new(coord.outputs["Object"], split.inputs[0])
    diagonal = nodes.new("ShaderNodeMath")
    diagonal.operation = "ADD"
    links.new(split.outputs["X"], diagonal.inputs[0])
    links.new(split.outputs["Y"], diagonal.inputs[1])
    wave = nodes.new("ShaderNodeMath")
    wave.operation = "PINGPONG"
    wave.inputs[1].default_value = 0.34
    links.new(diagonal.outputs[0], wave.inputs[0])
    stripe = nodes.new("ShaderNodeMath")
    stripe.operation = "GREATER_THAN"
    stripe.inputs[1].default_value = 0.17
    links.new(wave.outputs[0], stripe.inputs[0])
    mix = nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs[6].default_value = (0.015, 0.015, 0.017, 1)
    mix.inputs[7].default_value = (0.78, 0.47, 0.0, 1)
    links.new(stripe.outputs[0], mix.inputs[0])
    links.new(mix.outputs[2], bsdf.inputs["Base Color"])

    bm = bmesh.new()
    box(bm, (0, 0, -0.8), (3.3, 3.3, 1.6))
    console = link("console", bm, [body])
    bevel = console.modifiers.new("bevel", "BEVEL")
    bevel.width = 0.12
    bevel.segments = 4

    bm = bmesh.new()
    box(bm, (0, 0, 0.02), (2.9, 2.9, 0.04))
    top = link("plate", bm, [plate])
    bevel = top.modifiers.new("bevel", "BEVEL")
    bevel.width = 0.015
    bevel.segments = 2

    bm = bmesh.new()
    lathe(bm, [(0.0, 0.04), (1.12, 0.04), (1.12, 0.26), (1.05, 0.34), (0.0, 0.34)], seg=96)
    link("collar", bm, [collar], smooth=True)
    bm = bmesh.new()
    lathe(bm, [(1.12, 0.04), (1.2, 0.04), (1.2, 0.2), (1.12, 0.26)], seg=96)
    link("collar-ring", bm, [chrome], smooth=True)

    # the mushroom head
    down = 0.24 if MODE == "button_down" else 0.0
    profile = [(0.0, 0.3), (0.93, 0.3), (0.93, 0.62)]
    for i in range(1, 25):
        angle = math.pi / 2 * i / 24
        profile.append((0.93 * math.cos(angle) ** 0.75, 0.62 + 0.36 * math.sin(angle)))
    bm = bmesh.new()
    lathe(bm, profile, seg=128)
    head = link("head", bm, [red], smooth=True)
    head.location.z = -down

    for name, location, energy, color, size in (
        ("key", (-4.5, -4.0, 6.5), 900, (0.95, 0.97, 1.0), 4.0),
        ("rim", (5.0, 3.5, 3.5), 700, (1.0, 0.75, 0.5), 3.0),
        ("front", (1.5, -6.0, 2.0), 160, (1.0, 1.0, 1.0), 5.0),
    ):
        data = bpy.data.lights.new(name, "AREA")
        data.energy = energy
        data.color = color
        data.size = size
        obj = bpy.data.objects.new(name, data)
        obj.location = location
        scene.collection.objects.link(obj)
        aim(obj, (0, 0, 0.3))

    world = bpy.data.worlds.new("dim")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.02, 0.025, 0.04, 1)
    scene.world = world

    data = bpy.data.cameras.new("camera")
    data.lens = 85
    obj = bpy.data.objects.new("camera", data)
    obj.location = (0, -11.5, 8.2)
    scene.collection.objects.link(obj)
    aim(obj, (0, 0, -0.25))
    scene.camera = obj
    setup_render(WIDTH, WIDTH)


if MODE.startswith("button"):
    button_scene()
else:
    launch_scene()

bpy.ops.render.render(write_still=True)
print("DONE", OUT)
