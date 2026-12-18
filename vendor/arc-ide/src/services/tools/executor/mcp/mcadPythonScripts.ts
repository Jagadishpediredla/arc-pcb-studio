/**
 * mcadPythonScripts.ts — Modular build123d / OpenCASCADE Python Runner Templates
 *
 * All scripts accept a Base64 UTF-8 JSON configuration payload so arbitrary file paths,
 * quotes, backslashes, or scripts never cause shell or Python string injection.
 */

import { PYTHON_LOAD_CAD_HELPER } from './mcadScriptSecurity';

export function buildMcadBuildPython(cfgB64: string): string {
  return `
import base64, json, math, os, sys
try:
    import build123d as b3d
    from build123d import *
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {str(e)}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))

scope = {
    "b3d": b3d, "math": math,
    "BuildPart": BuildPart, "BuildSketch": BuildSketch, "BuildLine": BuildLine,
    "Part": Part, "Compound": Compound, "Solid": Solid, "Color": Color,
    "Box": Box, "Cylinder": Cylinder, "Sphere": Sphere, "Cone": Cone, "Torus": Torus, "Wedge": Wedge,
    "Rectangle": Rectangle, "RectangleRounded": RectangleRounded, "Circle": Circle,
    "Ellipse": Ellipse, "RegularPolygon": RegularPolygon, "SlotOverall": SlotOverall,
    "SlotCenterToCenter": SlotCenterToCenter, "Polygon": Polygon, "Polyline": Polyline,
    "Line": Line, "ThreePointArc": ThreePointArc, "RadiusArc": RadiusArc, "Spline": Spline, "Bezier": Bezier,
    "extrude": extrude, "revolve": revolve, "loft": loft, "sweep": sweep,
    "fillet": fillet, "chamfer": chamfer, "offset": offset, "split": split,
    "mirror": mirror, "scale": scale, "section": section,
    "Shell": Shell,
    "Locations": Locations, "GridLocations": GridLocations, "PolarLocations": PolarLocations, "HexLocations": HexLocations,
    "Plane": Plane, "Axis": Axis, "Pos": Pos, "Rot": Rot, "Rotation": Rotation, "Location": Location, "Vector": Vector,
    "Align": Align, "Keep": Keep, "SortBy": SortBy, "Select": Select, "GeomType": GeomType, "Mode": Mode, "Unit": Unit,
    "Hole": Hole, "CounterBoreHole": CounterBoreHole, "CounterSinkHole": CounterSinkHole,
    "import_step": import_step, "import_stl": import_stl, "export_step": export_step, "export_stl": export_stl,
}
if hasattr(b3d, "export_gltf"):
    scope["export_gltf"] = b3d.export_gltf

try:
    exec(cfg["script"], scope)
except Exception as e:
    import traceback
    print(json.dumps({"error": f"Script execution error: {str(e)}", "traceback": traceback.format_exc()}))
    sys.exit(0)

part = scope.get("result") or scope.get("assembly") or scope.get("part") or scope.get("enclosure")
if part is None:
    for k, v in scope.items():
        if isinstance(v, (b3d.Part, b3d.Compound, b3d.Shape)) and not str(k).startswith("_"):
            part = v
            break

if part is None:
    print(json.dumps({"error": "No output solid found. Assign your final model to 'result' or 'assembly'."}))
    sys.exit(0)

solid = part.part if hasattr(part, "part") else part
if hasattr(solid, "wrapped") is False and hasattr(part, "sketch"):
    solid = part.sketch

try:
    bbox = solid.bounding_box()
    size = bbox.size
    volume = float(solid.volume) if hasattr(solid, "volume") else 0.0
    step_out, stl_out, glb_out = cfg["stepPath"], cfg["stlPath"], cfg["glbPath"]

    b3d.export_step(solid, step_out)
    b3d.export_stl(solid, stl_out)

    glb_exported = False
    if cfg.get("exportGlb", True):
        try:
            if hasattr(b3d, "export_gltf"):
                b3d.export_gltf(solid, glb_out, binary=True)
                glb_exported = os.path.exists(glb_out) and os.path.getsize(glb_out) > 0
            elif hasattr(solid, "export_gltf"):
                solid.export_gltf(glb_out, binary=True)
                glb_exported = os.path.exists(glb_out) and os.path.getsize(glb_out) > 0
        except Exception:
            glb_exported = False

    solids_count = len(solid.solids()) if hasattr(solid, "solids") else 1
    is_valid = bool(solid.is_valid()) if callable(getattr(solid, "is_valid", None)) else bool(getattr(solid, "is_valid", True))

    print(json.dumps({
        "status": "success",
        "name": cfg["name"],
        "units": cfg["units"],
        "dimensions_mm": {"x": round(float(size.X), 3), "y": round(float(size.Y), 3), "z": round(float(size.Z), 3)},
        "bounding_box": {
            "min": [round(float(bbox.min.X), 3), round(float(bbox.min.Y), 3), round(float(bbox.min.Z), 3)],
            "max": [round(float(bbox.max.X), 3), round(float(bbox.max.Y), 3), round(float(bbox.max.Z), 3)]
        },
        "volume_mm3": round(volume, 2),
        "is_valid": is_valid,
        "solids_count": solids_count,
        "step_path": step_out,
        "stl_path": stl_out,
        "glb_path": glb_out if glb_exported else None,
        "faces_count": len(solid.faces()) if hasattr(solid, "faces") else 0,
        "edges_count": len(solid.edges()) if hasattr(solid, "edges") else 0
    }))
except Exception as e:
    import traceback
    print(json.dumps({"error": f"Geometry export error: {str(e)}", "traceback": traceback.format_exc()}))
`;
}

export function buildMcadInspectPython(cfgB64: string): string {
  return `
import base64, json, os, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    shape = _arc_load_solid(b3d, cfg["path"])
    target = shape
    children = []
    if hasattr(shape, "children") and shape.children:
        for idx, ch in enumerate(shape.children):
            c_name = getattr(ch, "label", None) or getattr(ch, "name", None) or f"part_{idx + 1}"
            c_box = ch.bounding_box()
            children.append({
                "name": str(c_name),
                "dimensions_mm": [round(float(c_box.size.X), 3), round(float(c_box.size.Y), 3), round(float(c_box.size.Z), 3)],
                "volume_mm3": round(float(ch.volume), 2) if hasattr(ch, "volume") else 0.0
            })
            if cfg["partName"] and str(c_name) == cfg["partName"]:
                target = ch

    bbox = target.bounding_box()
    size = bbox.size
    com = target.center() if hasattr(target, "center") else bbox.center()
    is_valid = bool(target.is_valid()) if callable(getattr(target, "is_valid", None)) else bool(getattr(target, "is_valid", True))

    print(json.dumps({
        "status": "success",
        "path": cfg["path"],
        "part_name": cfg["partName"] or getattr(target, "label", None) or os.path.basename(cfg["path"]),
        "is_valid": is_valid,
        "dimensions_mm": {"x": round(float(size.X), 3), "y": round(float(size.Y), 3), "z": round(float(size.Z), 3)},
        "center_of_mass_mm": [round(float(com.X), 3), round(float(com.Y), 3), round(float(com.Z), 3)],
        "bounding_box": {
            "min": [round(float(bbox.min.X), 3), round(float(bbox.min.Y), 3), round(float(bbox.min.Z), 3)],
            "max": [round(float(bbox.max.X), 3), round(float(bbox.max.Y), 3), round(float(bbox.max.Z), 3)]
        },
        "volume_mm3": round(float(target.volume), 2) if hasattr(target, "volume") else 0.0,
        "surface_area_mm2": round(float(target.area), 2) if hasattr(target, "area") else 0.0,
        "solids_count": len(target.solids()) if hasattr(target, "solids") else 1,
        "faces_count": len(target.faces()) if hasattr(target, "faces") else 0,
        "edges_count": len(target.edges()) if hasattr(target, "edges") else 0,
        "children": children
    }))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;
}

export function buildMcadClearancePython(cfgB64: string): string {
  return `
import base64, json, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    p1 = _arc_load_solid(b3d, cfg["part1"])
    p2 = _arc_load_solid(b3d, cfg["part2"])

    intersection = p1.intersect(p2)
    parts = intersection if isinstance(intersection, list) else [intersection]
    inter_vol = sum(float(getattr(part, "volume", 0.0) or 0.0) for part in parts)
    has_collision = inter_vol > 0.001

    dist_val = 0.0
    if not has_collision:
        if hasattr(p1, "distance"):
            dist_val = float(p1.distance(p2))
        elif hasattr(p1, "distance_to"):
            dist_val = float(p1.distance_to(p2))

    passed = (not has_collision) and (dist_val >= float(cfg["minClearance"]))

    print(json.dumps({
        "status": "success",
        "part1": cfg["part1"],
        "part2": cfg["part2"],
        "collision_detected": has_collision,
        "collision_volume_mm3": round(inter_vol, 3),
        "distance_mm": round(dist_val, 3),
        "required_min_clearance_mm": cfg["minClearance"],
        "clearance_passed": passed
    }))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;
}

export function buildMcadSectionPython(cfgB64: string): string {
  return `
import base64, json, os, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    solid = _arc_load_solid(b3d, cfg["path"])
    plane_name, off = cfg["plane"], float(cfg["offset"])
    cut_plane = getattr(b3d.Plane, plane_name).offset(off)
    section_shape = b3d.section(solid, section_by=cut_plane)

    faces = section_shape.faces() if hasattr(section_shape, "faces") else []
    wires = section_shape.wires() if hasattr(section_shape, "wires") else []
    edges = section_shape.edges() if hasattr(section_shape, "edges") else []

    total_area = sum(float(f.area) for f in faces) if faces else float(getattr(section_shape, "area", 0.0) or 0.0)
    total_perimeter = sum(float(e.length) for e in edges) if edges else float(getattr(section_shape, "length", 0.0) or 0.0)

    bbox_out = None
    if len(faces) > 0 or len(edges) > 0:
        sb = section_shape.bounding_box()
        bbox_out = {
            "min": [round(float(sb.min.X), 3), round(float(sb.min.Y), 3), round(float(sb.min.Z), 3)],
            "max": [round(float(sb.max.X), 3), round(float(sb.max.Y), 3), round(float(sb.max.Z), 3)],
            "size": [round(float(sb.size.X), 3), round(float(sb.size.Y), 3), round(float(sb.size.Z), 3)],
        }

    svg_written = None
    if cfg.get("sectionSvgPath") and (len(faces) > 0 or len(edges) > 0):
        try:
            exporter = b3d.ExportSVG(scale=1)
            exporter.add_shape(section_shape)
            exporter.write(cfg["sectionSvgPath"])
            if os.path.exists(cfg["sectionSvgPath"]):
                svg_written = cfg["sectionSvgPath"]
        except Exception:
            svg_written = None

    print(json.dumps({
        "status": "success",
        "model_path": cfg["path"],
        "cutting_plane": plane_name,
        "offset_mm": off,
        "slice_type": "cross_section",
        "intersects_geometry": bool(len(faces) > 0 or len(edges) > 0),
        "contour_count": len(wires) if wires else len(faces),
        "section_area_mm2": round(total_area, 3),
        "perimeter_mm": round(total_perimeter, 3),
        "bounding_box": bbox_out,
        "svg_path": svg_written
    }))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;
}

export function buildMcadFeaturesPython(cfgB64: string): string {
  return `
import base64, json, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    solid = _arc_load_solid(b3d, cfg["path"])
    cyl_faces, plane_faces = [], []
    for f in solid.faces():
        gt = str(getattr(f, "geom_type", lambda: "")() if callable(getattr(f, "geom_type", None)) else getattr(f, "geom_type", ""))
        if "CYLINDER" in gt.upper():
            cyl_faces.append(f)
        elif "PLANE" in gt.upper():
            plane_faces.append(f)

    features, seen = [], set()
    for cf in cyl_faces:
        fb = cf.bounding_box()
        sorted_sz = sorted([float(fb.size.X), float(fb.size.Y), float(fb.size.Z)])
        diam = round((sorted_sz[0] + sorted_sz[1]) / 2.0, 2)
        height = round(sorted_sz[2], 2)
        if diam <= 0.2:
            continue
        ctr = fb.center()
        key = (round(ctr.X, 1), round(ctr.Y, 1), round(ctr.Z, 1), round(diam, 1))
        if key in seen:
            continue
        seen.add(key)

        try:
            n = cf.normal_at(cf.center())
            to_ctr = b3d.Vector(ctr.X, ctr.Y, ctr.Z) - b3d.Vector(cf.center().X, cf.center().Y, cf.center().Z)
            is_hole = (n.X * to_ctr.X + n.Y * to_ctr.Y + n.Z * to_ctr.Z) >= 0
        except Exception:
            is_hole = diam < 5.0

        kind = "mounting_hole" if is_hole else ("standoff_boss" if diam <= 12.0 else "cylindrical_body")
        if cfg["featureType"] == "holes" and kind != "mounting_hole":
            continue
        if cfg["featureType"] == "bosses" and kind == "mounting_hole":
            continue
        if cfg["featureType"] == "cutouts":
            continue

        features.append({
            "type": kind,
            "diameter_mm": diam,
            "depth_or_height_mm": height,
            "center_mm": [round(float(ctr.X), 2), round(float(ctr.Y), 2), round(float(ctr.Z), 2)],
        })

    if cfg["featureType"] in ("all", "cutouts"):
        for pf in plane_faces:
            try:
                for w in (pf.inner_wires() if hasattr(pf, "inner_wires") else []):
                    wb = w.bounding_box()
                    dims = sorted([round(float(wb.size.X), 2), round(float(wb.size.Y), 2), round(float(wb.size.Z), 2)])
                    if dims[2] > 0.5 and abs(dims[2] - dims[1]) > 0.5:
                        wc = wb.center()
                        features.append({
                            "type": "port_or_slot_cutout",
                            "width_mm": dims[2],
                            "height_mm": dims[1],
                            "center_mm": [round(float(wc.X), 2), round(float(wc.Y), 2), round(float(wc.Z), 2)],
                        })
            except Exception:
                pass

    print(json.dumps({"status": "success", "model_path": cfg["path"], "feature_count": len(features), "detected_features": features[:60]}))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;
}

export function buildMcadExportPython(cfgB64: string): string {
  return `
import base64, json, os, sys
try:
    import build123d as b3d
except Exception as e:
    print(json.dumps({"error": f"Failed to import build123d: {e}"}))
    sys.exit(1)

cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
${PYTHON_LOAD_CAD_HELPER}
try:
    solid = _arc_load_solid(b3d, cfg["inputPath"])
    fmt, out = cfg["format"], cfg["outputPath"]
    out_dir = os.path.dirname(out)
    if out_dir and not os.path.exists(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    if fmt in ("step", "stp"):
        b3d.export_step(solid, out)
    elif fmt == "stl":
        b3d.export_stl(solid, out)
    elif fmt in ("glb", "gltf"):
        binary = (fmt == "glb")
        if hasattr(b3d, "export_gltf"):
            b3d.export_gltf(solid, out, binary=binary)
        elif hasattr(solid, "export_gltf"):
            solid.export_gltf(out, binary=binary)
        else:
            raise RuntimeError("build123d export_gltf not available in installed version")
    elif fmt == "svg":
        exp = b3d.ExportSVG(scale=1)
        visible, _ = solid.project_to_viewport((0, -100, 80))
        exp.add_shape(visible)
        exp.write(out)
    elif fmt == "dxf":
        exp = b3d.ExportDXF()
        exp.add_shape(b3d.section(solid, section_by=b3d.Plane.XY))
        exp.write(out)
    elif fmt == "obj":
        verts, tris = solid.tessellate(0.05)
        with open(out, "w", encoding="utf-8") as f:
            for v in verts:
                f.write(f"v {v.X} {v.Y} {v.Z}\\n")
            for t in tris:
                f.write(f"f {t[0]+1} {t[1]+1} {t[2]+1}\\n")
    else:
        raise ValueError(f"Unsupported format: {fmt}")

    if not os.path.exists(out) or os.path.getsize(out) == 0:
        raise RuntimeError(f"Export completed without creating non-empty output file: {out}")

    print(json.dumps({"status": "success", "exported_file": out, "format": fmt, "units": "mm", "file_size_bytes": int(os.path.getsize(out))}))
except Exception as e:
    import traceback
    print(json.dumps({"error": str(e), "traceback": traceback.format_exc()}))
`;
}
