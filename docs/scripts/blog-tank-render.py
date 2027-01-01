"""The pictures of the multi-tenant post's aquarium (`public/blog/multi-tenant/`), from Blender.

    blender -b -P blog-tank-render.py -- <mode> <out.png> <width> <samples>

modes: back (1440 wide, 256 samples), weeds_left, weeds_right and pipe (1440,
128). Every mode is the same frame from the same camera; the last three have a
transparent background and are cropped to what they show, and print their box
as fractions of the frame: `BlogTenantTank.tsx` holds those numbers. The PNGs
are then converted with `cwebp`.
"""

import math
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector, noise

argv = sys.argv[sys.argv.index("--") + 1 :]
MODE, OUT, WIDTH, SAMPLES = argv[0], argv[1], int(argv[2]), int(argv[3])

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
random.seed(7)

# The frame is 16 units wide where the decor stands (y = 0).
FRAME_W, FRAME_H = 16.0, 16.0 * 7 / 12
CAM = Vector((0, -22, 4.6))
LOOK_Z = 3.75
DEEP = (0.004, 0.045, 0.105)
LIGHT = (0.03, 0.33, 0.5)


def link(name, bm, mat, smooth=True):
    for face in bm.faces:
        face.smooth = smooth
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj


def principled(name, color, rough=0.6, metal=0.0, emit=None, strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1)
        bsdf.inputs["Emission Strength"].default_value = strength
    return mat


def aim(obj, target):
    obj.rotation_euler = (
        (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    )


def area(name, location, target, energy, color, size):
    data = bpy.data.lights.new(name, "AREA")
    data.energy, data.color, data.size = energy, color, size
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    scene.collection.objects.link(obj)
    aim(obj, target)


# ----------------------------------------------------------------------------
# water, sand


def ground(x, y):
    """The sand's height: dunes, and a rise at the back."""
    dune = noise.noise(Vector((x * 0.22, y * 0.3, 3.1))) * 0.75
    ripple = math.sin(x * 2.6 + y * 5.0 + noise.noise(Vector((x, y, 0))) * 3) * 0.03
    return dune + ripple + max(0, y - 2) * 0.05


def backdrop():
    mat = bpy.data.materials.new("water")
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    geo = tree.nodes.new("ShaderNodeNewGeometry")
    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    ramp = tree.nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0
    ramp.inputs["From Max"].default_value = 15
    mix = tree.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.inputs[6].default_value = (*DEEP, 1)
    mix.inputs[7].default_value = (*LIGHT, 1)
    emit = tree.nodes.new("ShaderNodeEmission")
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(geo.outputs["Position"], split.inputs[0])
    tree.links.new(split.outputs["Z"], ramp.inputs["Value"])
    tree.links.new(ramp.outputs["Result"], mix.inputs[0])
    tree.links.new(mix.outputs[2], emit.inputs["Color"])
    tree.links.new(emit.outputs[0], out.inputs["Surface"])
    bm = bmesh.new()
    bm.faces.new(
        [bm.verts.new(v) for v in ((-40, 22, -5), (40, 22, -5), (40, 22, 30), (-40, 22, 30))]
    )
    return link("water", bm, mat, False)


def sand():
    """Sand with the light's net on it, lost in the water with the distance."""
    mat = principled("sand", (0.62, 0.43, 0.23), 0.95)
    tree = mat.node_tree
    bsdf = tree.nodes["Principled BSDF"]
    out = tree.nodes["Material Output"]
    geo = tree.nodes.new("ShaderNodeNewGeometry")
    warp = tree.nodes.new("ShaderNodeTexNoise")
    warp.inputs["Scale"].default_value = 0.7
    add = tree.nodes.new("ShaderNodeVectorMath")
    add.operation = "ADD"
    net = tree.nodes.new("ShaderNodeTexVoronoi")
    net.feature = "DISTANCE_TO_EDGE"
    net.inputs["Scale"].default_value = 0.75
    edge = tree.nodes.new("ShaderNodeMapRange")
    edge.inputs["From Min"].default_value = 0.0
    edge.inputs["From Max"].default_value = 0.16
    edge.inputs["To Min"].default_value = 0.2
    edge.inputs["To Max"].default_value = 0.0
    edge.interpolation_type = "SMOOTHERSTEP"
    tree.links.new(geo.outputs["Position"], warp.inputs["Vector"])
    tree.links.new(geo.outputs["Position"], add.inputs[0])
    tree.links.new(warp.outputs["Color"], add.inputs[1])
    tree.links.new(add.outputs[0], net.inputs["Vector"])
    tree.links.new(net.outputs["Distance"], edge.inputs["Value"])
    bsdf.inputs["Emission Color"].default_value = (0.75, 0.9, 0.8, 1)
    tree.links.new(edge.outputs["Result"], bsdf.inputs["Emission Strength"])

    grain = tree.nodes.new("ShaderNodeTexNoise")
    grain.inputs["Scale"].default_value = 26
    bump = tree.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    bump.inputs["Distance"].default_value = 0.05
    tree.links.new(geo.outputs["Position"], grain.inputs["Vector"])
    tree.links.new(grain.outputs[0], bump.inputs["Height"])
    tree.links.new(bump.outputs[0], bsdf.inputs["Normal"])

    split = tree.nodes.new("ShaderNodeSeparateXYZ")
    fog = tree.nodes.new("ShaderNodeMapRange")
    fog.interpolation_type = "SMOOTHSTEP"
    fog.inputs["From Min"].default_value = 0
    fog.inputs["From Max"].default_value = 17
    far = tree.nodes.new("ShaderNodeEmission")
    far.inputs["Color"].default_value = (0.006, 0.072, 0.145, 1)
    mix = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(geo.outputs["Position"], split.inputs[0])
    tree.links.new(split.outputs["Y"], fog.inputs["Value"])
    tree.links.new(fog.outputs["Result"], mix.inputs[0])
    tree.links.new(bsdf.outputs[0], mix.inputs[1])
    tree.links.new(far.outputs[0], mix.inputs[2])
    tree.links.new(mix.outputs[0], out.inputs["Surface"])

    bm = bmesh.new()
    nx, ny = 260, 200
    grid = []
    for j in range(ny + 1):
        y = -12 + 33 * j / ny
        grid.append(
            [
                bm.verts.new((x, y, ground(x, y)))
                for x in (-22 + 44 * i / nx for i in range(nx + 1))
            ]
        )
    for j in range(ny):
        for i in range(nx):
            bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
    return link("sand", bm, mat)


# ----------------------------------------------------------------------------
# decor


def rock(x, y, size, seed, mat):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=5, radius=1)
    for vert in bm.verts:
        p = vert.co.copy()
        big = noise.noise(p * 1.1 + Vector((seed, 0, 0)))
        small = noise.noise(p * 4.5 + Vector((0, seed, 0)))
        vert.co = p * (1 + big * 0.55 + small * 0.09)
        vert.co.z *= 0.72
    bmesh.ops.scale(bm, vec=(size, size * 0.9, size), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(x, y, ground(x, y) + size * 0.18), verts=bm.verts)
    return link("rock", bm, mat)


def tube(bm, a, b, ra, rb):
    a, b = Vector(a), Vector(b)
    turn = (b - a).to_track_quat("Z", "Y").to_matrix().to_4x4()
    bmesh.ops.create_cone(
        bm,
        segments=14,
        radius1=ra,
        radius2=rb,
        depth=(b - a).length,
        matrix=Matrix.Translation((a + b) / 2) @ turn,
    )
    bmesh.ops.create_uvsphere(
        bm, u_segments=14, v_segments=10, radius=rb, matrix=Matrix.Translation(b)
    )


def coral(x, y, height, mat):
    bm = bmesh.new()

    def grow(start, heading, length, radius, depth):
        end = start + heading * length
        tube(bm, start, end, radius, radius * 0.82)
        if depth == 0:
            return
        for side in (-1, 1) if depth % 2 else (-1, 0.15, 1):
            lean = Vector(
                (side * random.uniform(0.45, 0.8), random.uniform(-0.45, 0.45), 1)
            )
            grow(
                end,
                (heading * 0.5 + lean).normalized(),
                length * random.uniform(0.66, 0.86),
                radius * 0.78,
                depth - 1,
            )

    base = Vector((x, y, ground(x, y) - 0.1))
    grow(base, Vector((0.05, 0, 1)).normalized(), height * 0.33, height * 0.075, 3)
    return link("coral", bm, mat)


def box(bm, center, size):
    bmesh.ops.create_cube(
        bm, size=1, matrix=Matrix.Translation(center) @ Matrix.Diagonal((*size, 1))
    )


def sunken_server(x, y):
    """The server every customer used to share."""
    case = principled("case", (0.035, 0.045, 0.055), 0.45, 0.6)
    face = principled("face", (0.11, 0.13, 0.15), 0.5, 0.5)
    slot = principled("slot", (0.008, 0.01, 0.012), 0.8)
    green = principled("green", (0, 0.2, 0.05), 0.4, 0, (0.1, 1, 0.35), 9)
    amber = principled("amber", (0.2, 0.1, 0), 0.4, 0, (1, 0.35, 0.05), 9)
    w, d, h = 2.1, 1.7, 3.7
    parts = []
    bm = bmesh.new()
    box(bm, (0, 0, h / 2), (w, d, h))
    bmesh.ops.bevel(bm, geom=bm.edges[:], offset=0.06, segments=3, affect="EDGES")
    parts.append(link("case", bm, case, False))
    faces, slots = bmesh.new(), bmesh.new()
    lights = {"green": bmesh.new(), "amber": bmesh.new()}
    for unit in range(8):
        z = 0.42 + unit * 0.42
        out = 0.3 if unit == 5 else 0
        box(faces, (0, -d / 2 - 0.02 - out / 2, z), (w - 0.26, 0.1 + out, 0.34))
        for i in range(9):
            box(slots, (-0.72 + i * 0.115, -d / 2 - 0.075 - out, z), (0.06, 0.02, 0.22))
        for i in range(3):
            if (unit * 5 + i * 3) % 4 == 0:
                continue
            kind = "amber" if (unit + i) % 5 == 0 else "green"
            box(lights[kind], (0.48 + i * 0.14, -d / 2 - 0.08 - out, z), (0.06, 0.03, 0.06))
    parts.append(link("faces", faces, face, False))
    parts.append(link("slots", slots, slot, False))
    parts.append(link("green", lights["green"], green, False))
    parts.append(link("amber", lights["amber"], amber, False))
    place = (
        Matrix.Translation((x, y, ground(x, y) - 0.75))
        @ Matrix.Rotation(math.radians(15), 4, "Y")
        @ Matrix.Rotation(math.radians(-9), 4, "X")
        @ Matrix.Rotation(math.radians(-24), 4, "Z")
    )
    for part in parts:
        part.matrix_world = place


def blade(bm, x, y, height, width, lean, phase):
    rows = 26
    last = None
    base = ground(x, y) - 0.15
    for i in range(rows + 1):
        t = i / rows
        bend = math.sin(t * 5.2 + phase) * 0.2 * t + lean * t * t
        px = x + bend * height * 0.35
        py = y + math.cos(t * 4 + phase) * 0.12 * t
        half = width * (0.55 + 0.9 * t) * (1 - t**3.2) * 0.5 + 0.004
        angle = math.sin(t * 4.5 + phase * 2) * 0.9
        dx, dy = math.cos(angle) * half, math.sin(angle) * half
        z = base + height * t
        row = [
            bm.verts.new((px - dx, py - dy, z)),
            bm.verts.new((px, py - 0.025, z)),
            bm.verts.new((px + dx, py + dy, z)),
        ]
        if last:
            bm.faces.new((last[0], last[1], row[1], row[0]))
            bm.faces.new((last[1], last[2], row[2], row[1]))
        last = row


def weeds(center, count, spread, tall, seed):
    random.seed(seed)
    greens = [
        principled("weed-a", (0.035, 0.27, 0.09), 0.5),
        principled("weed-b", (0.1, 0.36, 0.07), 0.5),
        principled("weed-c", (0.015, 0.2, 0.13), 0.5),
    ]
    objs = []
    for mat_index, mat in enumerate(greens):
        bm = bmesh.new()
        for index in range(count):
            if index % 3 != mat_index:
                continue
            at = (index + 0.5) / count * 2 - 1
            blade(
                bm,
                center + at * spread + random.uniform(-0.1, 0.1),
                random.uniform(-3.4, -2.2),
                tall * (1 - 0.45 * abs(at)) * random.uniform(0.7, 1.05),
                random.uniform(0.2, 0.34),
                at * 0.8 + random.uniform(-0.3, 0.3),
                random.uniform(0, 6.28),
            )
        objs.append(link("weeds", bm, mat))
    return objs


def pipe():
    """Out of the top of the tank: a brushed steel pipe and its collar."""
    steel = principled("steel", (0.5, 0.54, 0.58), 0.3, 1)
    dark = principled("inside", (0.01, 0.015, 0.02), 0.9)
    x, mouth, top = 5.44, 6.75, 10.5
    bm = bmesh.new()
    profile = [
        (0.5, top),
        (0.5, mouth + 0.62),
        (0.53, mouth + 0.58),
        (0.66, mouth + 0.55),
        (0.69, mouth + 0.5),
        (0.69, mouth + 0.05),
        (0.66, mouth),
        (0.5, mouth),
        (0.47, mouth + 0.04),
    ]
    rings = [
        [
            bm.verts.new((x + r * math.cos(a), -1 + r * math.sin(a), z))
            for a in (2 * math.pi * i / 96 for i in range(96))
        ]
        for r, z in profile
    ]
    for a, b in zip(rings, rings[1:]):
        for i in range(96):
            j = (i + 1) % 96
            bm.faces.new((a[i], a[j], b[j], b[i]))
    for i in range(12):
        a = 2 * math.pi * (i + 0.5) / 12
        bmesh.ops.create_uvsphere(
            bm,
            u_segments=12,
            v_segments=8,
            radius=0.05,
            matrix=Matrix.Translation(
                (x + 0.69 * math.cos(a), -1 + 0.69 * math.sin(a), mouth + 0.28)
            ),
        )
    inner = bmesh.new()
    bmesh.ops.create_cone(
        inner,
        segments=64,
        radius1=0.48,
        radius2=0.48,
        depth=0.02,
        cap_ends=True,
        matrix=Matrix.Translation((x, -1, mouth + 0.2)),
    )
    return [link("pipe", bm, steel), link("mouth", inner, dark, False)]


# ----------------------------------------------------------------------------
# scene

stone = principled("stone", (0.12, 0.14, 0.17), 0.9)
pink = principled("pink", (0.62, 0.1, 0.27), 0.55)
violet = principled("violet", (0.25, 0.1, 0.5), 0.55)

base = [backdrop(), sand()]
for x, y, size, seed in (
    (-4.3, 1.2, 1.35, 2),
    (-2.9, 0.1, 0.72, 9),
    (-5.9, 2.4, 1.0, 5),
    (1.1, 1.8, 0.6, 4),
    (5.6, 1.5, 0.95, 13),
    (6.9, 0.4, 0.6, 21),
    (0.2, -3.6, 0.22, 31),
    (2.3, -4.2, 0.16, 35),
):
    base.append(rock(x, y, size, seed, stone))
base.append(coral(-3.4, -0.9, 2.0, pink))
base.append(coral(6.1, -0.8, 1.6, violet))
before = set(scene.objects)
sunken_server(2.9, 0.6)
base += [obj for obj in scene.objects if obj not in before]

left = weeds(-6.1, 15, 1.1, 4.3, 3)
right = weeds(6.95, 9, 0.6, 2.9, 12)
tube_ = pipe()

groups = {"back": base, "weeds_left": left, "weeds_right": right, "pipe": tube_}
for name, objs in groups.items():
    for obj in objs:
        if name == MODE:
            continue
        # What is not in the picture still lights it and throws its shadow.
        if MODE == "back" and name != "pipe":
            obj.visible_camera = False
        elif name == "back":
            obj.visible_camera = False
        else:
            obj.hide_render = True

area("sun", (-3, -5, 15), (0, 0, 0), 2300, (0.72, 0.95, 1.0), 5)
area("front", (4, -18, 9), (0, 0, 2), 520, (0.55, 0.85, 1.0), 9)
area("rim", (7, 9, 10), (0, 0, 2), 700, (0.2, 0.65, 1.0), 6)
world = bpy.data.worlds.new("world")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.25, 0.4, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.55

data = bpy.data.cameras.new("camera")
camera = bpy.data.objects.new("camera", data)
camera.location = CAM
aim(camera, (0, 0, LOOK_Z))
distance = (Vector((0, 0, LOOK_Z)) - CAM).length
data.sensor_width = 36
data.lens = 36 * distance / FRAME_W
scene.collection.objects.link(camera)
scene.camera = camera

render = scene.render
render.engine = "CYCLES"
render.resolution_x = WIDTH
render.resolution_y = round(WIDTH * FRAME_H / FRAME_W)
render.film_transparent = MODE != "back"
render.image_settings.file_format = "PNG"
render.image_settings.color_mode = "RGB" if MODE == "back" else "RGBA"
render.filepath = OUT
cycles = scene.cycles
cycles.samples = SAMPLES
cycles.use_denoising = True
cycles.max_bounces = 5
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for device in prefs.devices:
    device.use = True
cycles.device = "GPU"
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"

if MODE != "back":
    from bpy_extras.object_utils import world_to_camera_view

    bpy.context.view_layer.update()
    seen = [
        world_to_camera_view(scene, camera, obj.matrix_world @ vert.co)
        for obj in groups[MODE]
        for vert in obj.data.vertices
    ]
    x0 = max(0, min(p.x for p in seen) - 0.004)
    x1 = min(1, max(p.x for p in seen) + 0.004)
    y0 = max(0, min(p.y for p in seen) - 0.004)
    y1 = min(1, max(p.y for p in seen) + 0.004)
    render.use_border = True
    render.use_crop_to_border = True
    render.border_min_x, render.border_max_x = x0, x1
    render.border_min_y, render.border_max_y = y0, y1
    print(
        f"BOX {MODE} left={x0:.4f} top={1 - y1:.4f} width={x1 - x0:.4f} height={y1 - y0:.4f}"
    )

bpy.ops.render.render(write_still=True)
