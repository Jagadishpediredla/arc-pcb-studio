"""
Zero-pip KiCad bundled Python (`pcbnew`) worker invoked as one-shot JSON subprocesses
from `arc-kicad-mcp`. Uses ONLY Python standard library + KiCad's built-in `pcbnew`.
"""

import json
import time
import math
import os
import re
import sys
import subprocess
import tempfile
import xml.etree.ElementTree as ET

_WORKER_DIR = os.path.dirname(os.path.abspath(__file__))
if _WORKER_DIR and _WORKER_DIR not in sys.path:
    sys.path.insert(0, _WORKER_DIR)

_PROTO_PREFIX = "<<<ARC_PCB_JSON>>>"
try:
    _PROTO_FD = os.dup(1)
    os.dup2(2, 1)
    _PROTO_OUT = os.fdopen(_PROTO_FD, "w", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr
except Exception:
    _PROTO_OUT = sys.stdout


def _emit_json(payload):
    _PROTO_OUT.write("\n" + _PROTO_PREFIX + json.dumps(payload) + "\n")
    _PROTO_OUT.flush()


import pcbnew
try:
    import wx
    wx.DisableAsserts()
except Exception:
    pass
from pcbnew_interop import require_net, set_library_id, export_specctra, import_specctra, persist_design_rules, load_board_with_project, save_board_guarded, resolve_footprint_from_lib_tables
from pcbnew_text_and_align import (
    add_board_text_items,
    align_footprints,
    delete_board_text_items,
    edit_board_text_items,
    inspect_layer_items,
    nudge_or_flip_footprint,
)
from pcbnew_layout_helpers import (
    BoardTransaction, audit_courtyards_and_bounds, apply_silkscreen_refs,
    choose_free_board_label_pos, collect_silk_obstacles, configure_keepout_zone, apply_routed_copper,
)


def ok(data=None):
    _emit_json({"ok": True, "data": data or {}})


def err(msg):
    _emit_json({"ok": False, "error": str(msg)})


def load_board(pcb_path):
    if not pcb_path or not os.path.exists(pcb_path):
        raise FileNotFoundError(f"PCB file not found: {pcb_path}")
    return load_board_with_project(pcb_path)


def _apply_rounded_outline_and_mounting_holes(board, ox, oy, wf, hf, params):
    scale = 1000000
    edge_id = board.GetLayerID("Edge.Cuts")
    for dwg in list(board.GetDrawings()):
        if dwg.GetLayer() == edge_id:
            board.Delete(dwg)

    raw_r = float(params.get("corner_radius_mm", 2.0))
    r = max(0.0, min(raw_r, min(wf, hf) * 0.22))
    width_nm = int(0.12 * scale)

    def _add_seg(x1, y1, x2, y2):
        seg = pcbnew.PCB_SHAPE(board)
        seg.SetShape(pcbnew.SHAPE_T_SEGMENT)
        seg.SetLayer(edge_id)
        seg.SetWidth(width_nm)
        seg.SetStart(pcbnew.VECTOR2I(int(round(x1 * scale)), int(round(y1 * scale))))
        seg.SetEnd(pcbnew.VECTOR2I(int(round(x2 * scale)), int(round(y2 * scale))))
        board.Add(seg)

    def _add_arc(sx, sy, mx, my, ex, ey):
        arc = pcbnew.PCB_SHAPE(board)
        arc.SetShape(pcbnew.SHAPE_T_ARC)
        arc.SetLayer(edge_id)
        arc.SetWidth(width_nm)
        arc.SetArcGeometry(
            pcbnew.VECTOR2I(int(round(sx * scale)), int(round(sy * scale))),
            pcbnew.VECTOR2I(int(round(mx * scale)), int(round(my * scale))),
            pcbnew.VECTOR2I(int(round(ex * scale)), int(round(ey * scale))),
        )
        board.Add(arc)

    if r < 0.25:
        pts = [(ox, oy), (ox + wf, oy), (ox + wf, oy + hf), (ox, oy + hf)]
        for i in range(4):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % 4]
            _add_seg(x1, y1, x2, y2)
    else:
        k = r * (1.0 - math.sqrt(0.5))  # ~0.292893 * r
        # 4 straight segments clockwise
        _add_seg(ox + r, oy, ox + wf - r, oy)
        _add_seg(ox + wf, oy + r, ox + wf, oy + hf - r)
        _add_seg(ox + wf - r, oy + hf, ox + r, oy + hf)
        _add_seg(ox, oy + hf - r, ox, oy + r)
        # 4 rounded corner arcs connecting segment endpoints continuously
        _add_arc(ox + wf - r, oy, ox + wf - k, oy + k, ox + wf, oy + r)
        _add_arc(ox + wf, oy + hf - r, ox + wf - k, oy + hf - k, ox + wf - r, oy + hf)
        _add_arc(ox + r, oy + hf, ox + k, oy + hf - k, ox, oy + hf - r)
        _add_arc(ox, oy + r, ox + k, oy + k, ox + r, oy)

    # Mounting holes are NEVER auto-injected unless explicitly requested via params.mounting_holes=true.
    want_mh = bool(params.get("mounting_holes", False))
    if want_mh and wf >= 22.0 and hf >= 18.0:
        inset = float(params.get("mounting_hole_inset_mm", 2.5))
        mh_name = str(params.get("mounting_hole_footprint", "MountingHole_2.2mm_M2"))
        corners = [
            ("H1", ox + inset, oy + inset),
            ("H2", ox + wf - inset, oy + inset),
            ("H3", ox + wf - inset, oy + hf - inset),
            ("H4", ox + inset, oy + hf - inset),
        ]
        footprints_dir = _resolve_footprints_dir(params)
        mh_lib = os.path.join(footprints_dir, "MountingHole.pretty") if footprints_dir else ""
        io = pcbnew.PCB_IO_KICAD_SEXPR() if (mh_lib and os.path.isdir(mh_lib)) else None
        for ref, cx, cy in corners:
            fp = board.FindFootprintByReference(ref)
            if fp is None and io is not None:
                try:
                    fp = io.FootprintLoad(mh_lib, mh_name)
                except Exception:
                    fp = None
                if fp is not None:
                    fp.SetReference(ref)
                    fp.SetValue("MountingHole")
                    set_library_id(fp, f"MountingHole:{mh_name}")
                    board.Add(fp)
            if fp is not None:
                if hasattr(fp, "SetBoardOnly"):
                    fp.SetBoardOnly(True)
                if hasattr(fp, "SetExcludedFromBOM"):
                    fp.SetExcludedFromBOM(True)
                if hasattr(fp, "SetExcludedFromPosFiles"):
                    fp.SetExcludedFromPosFiles(True)
                if hasattr(fp, "SetLocked"):
                    fp.SetLocked(True)
                fp.Reference().SetVisible(False)
                fp.Value().SetVisible(False)
                fp.SetPosition(pcbnew.VECTOR2I(int(round(cx * scale)), int(round(cy * scale))))


def handle_create_board(params):
    pcb_path = params["pcb_path"]
    os.makedirs(os.path.dirname(os.path.abspath(pcb_path)), exist_ok=True)
    board = pcbnew.BOARD()
    w = params.get("width_mm")
    h = params.get("height_mm")
    if w is not None and h is not None:
        ox = float(params.get("origin_x_mm", 0.0))
        oy = float(params.get("origin_y_mm", 0.0))
        _apply_rounded_outline_and_mounting_holes(board, ox, oy, float(w), float(h), params)
    save_board_guarded(board, pcb_path)
    return {"pcb_path": pcb_path, "created": True, "width_mm": w, "height_mm": h}


def handle_get_board_info(params):
    board = load_board(params["pcb_path"])
    ds = board.GetDesignSettings()
    bbox = board.GetBoardEdgesBoundingBox()
    scale = 1e6  # nm to mm
    footprints = []
    for fp in board.GetFootprints():
        pos = fp.GetPosition()
        footprints.append(
            {
                "reference": fp.GetReference(),
                "value": fp.GetValue(),
                "footprint": str(fp.GetFPID().GetUniStringLibId()),
                "x_mm": round(pos.x / scale, 4),
                "y_mm": round(pos.y / scale, 4),
                "rotation_deg": fp.GetOrientationDegrees(),
                "layer": board.GetLayerName(fp.GetLayer()),
            }
        )
    tracks = []
    for trk in board.GetTracks():
        s = trk.GetStart()
        e = trk.GetEnd()
        is_via = isinstance(trk, pcbnew.PCB_VIA) or trk.GetClass() == "PCB_VIA"
        layer_id = trk.TopLayer() if is_via else trk.GetLayer()
        width_nm = trk.GetWidth(layer_id) if is_via else trk.GetWidth()
        entry = {
            "type": trk.GetClass(),
            "net": trk.GetNetname(),
            "layer": board.GetLayerName(layer_id),
            "width_mm": round(width_nm / scale, 4),
            "start": [round(s.x / scale, 4), round(s.y / scale, 4)],
            "end": [round(e.x / scale, 4), round(e.y / scale, 4)],
        }
        if is_via:
            entry["drill_mm"] = round(trk.GetDrillValue() / scale, 4)
        tracks.append(entry)
    return {
        "pcb_path": params["pcb_path"],
        "copper_layers": ds.GetCopperLayerCount(),
        "width_mm": round(bbox.GetWidth() / scale, 3) if bbox.GetWidth() > 0 else 0,
        "height_mm": round(bbox.GetHeight() / scale, 3) if bbox.GetHeight() > 0 else 0,
        "footprint_count": len(footprints),
        "track_count": len(tracks),
        "zone_count": len(board.Zones()),
        "copper_zone_count": sum(1 for z in board.Zones() if not z.GetIsRuleArea()),
        "net_count": board.GetNetCount(),
        "footprints": footprints[:200],
        "tracks_sample": tracks[:200],
    }


def handle_set_board_size(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    w = float(params["width_mm"])
    h = float(params["height_mm"])
    ox = float(params.get("origin_x_mm", 0.0))
    oy = float(params.get("origin_y_mm", 0.0))
    _apply_rounded_outline_and_mounting_holes(board, ox, oy, w, h, params)
    save_board_guarded(board, pcb_path)
    return {"pcb_path": pcb_path, "width_mm": w, "height_mm": h}


def _resolve_footprints_dir(params):
    return (
        params.get("footprints_dir")
        or os.environ.get("KICAD_FOOTPRINTS_DIR")
        or os.path.join(os.path.dirname(os.path.dirname(sys.executable)), "share", "kicad", "footprints")
    )


def _resolve_footprint_source(params):
    fp_lib_path = params.get("footprint_lib_dir")
    fp_name = params.get("footprint_name")
    if fp_lib_path and fp_name:
        return fp_lib_path, fp_name

    fp_spec = params.get("footprint_id") or params.get("footprint") or ""
    if ":" in fp_spec:
        lib_name, name = fp_spec.split(":", 1)
        fp_name = fp_name or name
        if not fp_lib_path:
            footprints_dir = _resolve_footprints_dir(params)
            resolved = resolve_footprint_from_lib_tables(lib_name, fp_name, params.get("pcb_path") or "", footprints_dir)
            if resolved:
                fp_lib_path = resolved
            elif footprints_dir:
                pretty = lib_name if lib_name.endswith(".pretty") else f"{lib_name}.pretty"
                fp_lib_path = os.path.join(footprints_dir, pretty)
            else:
                raise KeyError("Missing 'footprint_lib_dir' or 'footprints_dir' to resolve footprint")

    if not fp_lib_path or not fp_name:
        raise KeyError("Provide 'footprint_id' ('Lib:Name') or 'footprint_lib_dir' + 'footprint_name'")
    if not os.path.isdir(fp_lib_path):
        raise FileNotFoundError(f"Footprint library directory not found: {fp_lib_path}")
    return fp_lib_path, fp_name


def handle_place_footprint(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    fp_lib_path, fp_name = _resolve_footprint_source(params)
    ref = params.get("reference") or params.get("ref") or "U?"
    val = params.get("value", "")
    x = float(params.get("x_mm", 50.0))
    y = float(params.get("y_mm", 50.0))
    rot = float(params.get("rotation_deg", 0.0))
    target_layer = str(params.get("layer", "F.Cu")).strip()
    scale = 1000000

    io = pcbnew.PCB_IO_KICAD_SEXPR()
    fp = io.FootprintLoad(fp_lib_path, fp_name)
    if fp is None:
        raise RuntimeError(f"Could not load footprint {fp_name} from {fp_lib_path}")
    fp.SetReference(ref)
    fp.SetValue(val)
    fp_id = params.get("footprint_id") or params.get("footprint")
    if fp_id:
        set_library_id(fp, fp_id)
    fp.SetPosition(pcbnew.VECTOR2I(int(x * scale), int(y * scale)))
    if target_layer == "B.Cu" and not fp.IsFlipped():
        fp.Flip(fp.GetPosition(), False)
    fp.SetOrientationDegrees(rot)
    board.Add(fp)
    save_board_guarded(board, pcb_path)
    return {"reference": ref, "footprint": fp_name, "x_mm": x, "y_mm": y, "layer": "B.Cu" if fp.IsFlipped() else "F.Cu"}


def handle_move_rotate_footprint(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    ref = params.get("reference") or params.get("ref")
    if not ref:
        raise KeyError("Missing 'reference' or 'ref'")
    scale = 1000000
    target = board.FindFootprintByReference(ref)
    if target is None:
        raise KeyError(f"Footprint {ref} not found on board")
    if "x_mm" in params and "y_mm" in params:
        target.SetPosition(pcbnew.VECTOR2I(int(float(params["x_mm"]) * scale), int(float(params["y_mm"]) * scale)))
    if "layer" in params and params["layer"] is not None:
        target_layer = str(params["layer"]).strip()
        if target_layer == "B.Cu" and not target.IsFlipped():
            target.Flip(target.GetPosition(), False)
        elif target_layer == "F.Cu" and target.IsFlipped():
            target.Flip(target.GetPosition(), False)
    if "rotation_deg" in params:
        target.SetOrientationDegrees(float(params["rotation_deg"]))
    if "hide_value" in params:
        target.Value().SetVisible(not bool(params["hide_value"]))
    if "reference_x_mm" in params and "reference_y_mm" in params:
        target.Reference().SetPosition(pcbnew.VECTOR2I(int(float(params["reference_x_mm"]) * scale), int(float(params["reference_y_mm"]) * scale)))
        target.Reference().SetTextSize(pcbnew.VECTOR2I(1000000, 1000000))
        target.Reference().SetTextThickness(150000)
    save_board_guarded(board, pcb_path)
    return {"reference": ref, "updated": True, "layer": "B.Cu" if target.IsFlipped() else "F.Cu"}


def handle_route_trace(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    scale = 1000000
    x1, y1 = float(params["x1_mm"]), float(params["y1_mm"])
    x2, y2 = float(params["x2_mm"]), float(params["y2_mm"])
    width = float(params.get("width_mm", 0.25))
    layer_name = params.get("layer", "F.Cu")
    net_name = params.get("net_name", "")

    track = pcbnew.PCB_TRACK(board)
    track.SetStart(pcbnew.VECTOR2I(int(x1 * scale), int(y1 * scale)))
    track.SetEnd(pcbnew.VECTOR2I(int(x2 * scale), int(y2 * scale)))
    track.SetWidth(int(width * scale))
    track.SetLayer(board.GetLayerID(layer_name))
    track.SetNet(require_net(board, net_name))
    board.Add(track)
    save_board_guarded(board, pcb_path)
    return {"layer": layer_name, "width_mm": width, "net": net_name}




def handle_delete_traces(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    net_names = set()
    if params.get("net_name"):
        net_names.add(str(params["net_name"]).strip())
    for n in (params.get("net_names") or []):
        if n:
            net_names.add(str(n).strip())
    layer = params.get("layer")
    uuids = set(params.get("uuids") or [])
    bbox = params.get("bbox_mm")
    include_vias = bool(params.get("include_vias", False))
    scale = 1000000.0

    to_delete = []
    for tr in list(board.GetTracks()):
        is_via = isinstance(tr, pcbnew.PCB_VIA)
        if is_via and not include_vias and not uuids:
            continue
        if uuids:
            uid = tr.m_Uuid.AsString() if hasattr(tr, "m_Uuid") else ""
            if uid not in uuids:
                continue
        if net_names and tr.GetNetname() not in net_names:
            continue
        if layer and not is_via and tr.GetLayerName() != layer:
            continue
        if isinstance(bbox, list) and len(bbox) == 4:
            x1, y1, x2, y2 = min(bbox[0], bbox[2]), min(bbox[1], bbox[3]), max(bbox[0], bbox[2]), max(bbox[1], bbox[3])
            pos = tr.GetPosition() if is_via else tr.GetStart()
            px, py = pos.x / scale, pos.y / scale
            if not (x1 <= px <= x2 and y1 <= py <= y2):
                continue
        to_delete.append(tr)

    for tr in to_delete:
        board.Delete(tr)
    if to_delete:
        save_board_guarded(board, pcb_path)
    return {"deleted_count": len(to_delete), "include_vias": include_vias}


def handle_add_via(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    scale = 1000000
    x, y = float(params["x_mm"]), float(params["y_mm"])
    size = float(params.get("diameter_mm", params.get("size_mm", 0.6)))
    drill = float(params.get("drill_mm", 0.3))
    net_name = params.get("net_name", "")

    via = pcbnew.PCB_VIA(board)
    via.SetPosition(pcbnew.VECTOR2I(int(x * scale), int(y * scale)))
    via.SetViaType(pcbnew.VIATYPE_THROUGH)
    via.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
    via.SetWidth(pcbnew.F_Cu, int(size * scale))
    via.SetDrill(int(drill * scale))
    via.SetNet(require_net(board, net_name))
    if hasattr(via, "SetIsFree"):
        via.SetIsFree(True)
    board.Add(via)
    save_board_guarded(board, pcb_path)
    return {"x_mm": x, "y_mm": y, "diameter_mm": size, "drill_mm": drill}


def handle_set_design_rules(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    persist_design_rules(pcb_path, params)
    ds = board.GetDesignSettings()
    scale = 1000000
    if "clearance_mm" in params:
        ds.m_MinClearance = int(float(params["clearance_mm"]) * scale)
    track_w = params.get("min_track_width_mm", params.get("track_width_mm"))
    if track_w is not None:
        ds.m_TrackMinWidth = int(float(track_w) * scale)
    via_d = params.get("min_via_diameter_mm", params.get("via_diameter_mm"))
    if via_d is not None:
        ds.m_ViasMinSize = int(float(via_d) * scale)
    via_drill = params.get("min_via_drill_mm", params.get("via_drill_mm"))
    if via_drill is not None:
        ds.m_MinThroughDrill = int(float(via_drill) * scale)
    save_board_guarded(board, pcb_path)

    dru_path = None
    dru_content = params.get("dru_content")
    if isinstance(dru_content, str) and dru_content.strip():
        dru_path = os.path.splitext(pcb_path)[0] + ".kicad_dru"
        tmp_dru = dru_path + ".tmp"
        with open(tmp_dru, "w", encoding="utf-8") as f:
            f.write(dru_content)
        os.replace(tmp_dru, dru_path)

    return {
        "clearance_mm": ds.m_MinClearance / scale,
        "min_track_width_mm": ds.m_TrackMinWidth / scale,
        "min_via_diameter_mm": ds.m_ViasMinSize / scale,
        "min_via_drill_mm": ds.m_MinThroughDrill / scale,
        "dru_path": dru_path,
    }


def handle_check_courtyards(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    min_clr = float(params.get("min_courtyard_clearance_mm", 0.25))
    res = audit_courtyards_and_bounds(board, pcbnew, min_clr_mm=min_clr)
    res["pcb_path"] = pcb_path
    return res


def _ensure_net(board, net_name):
    if not net_name:
        return None
    net = board.FindNet(net_name)
    if net is None:
        net = pcbnew.NETINFO_ITEM(board, net_name)
        board.Add(net)
    return net


def _board_zone_bounds_mm(board, params):
    if all(k in params for k in ("x1_mm", "y1_mm", "x2_mm", "y2_mm")):
        x1 = float(params["x1_mm"])
        y1 = float(params["y1_mm"])
        x2 = float(params["x2_mm"])
        y2 = float(params["y2_mm"])
        return min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2)

    bbox = board.GetBoardEdgesBoundingBox()
    scale = 1e6
    if bbox.GetWidth() <= 0 or bbox.GetHeight() <= 0:
        raise ValueError("Board has no Edge.Cuts outline and no x1_mm/y1_mm/x2_mm/y2_mm bounds specified")
    inset = float(params.get("edge_inset_mm", 0.3))
    x1 = bbox.GetX() / scale + inset
    y1 = bbox.GetY() / scale + inset
    x2 = (bbox.GetX() + bbox.GetWidth()) / scale - inset
    y2 = (bbox.GetY() + bbox.GetHeight()) / scale - inset
    return x1, y1, max(x1 + 1.0, x2), max(y1 + 1.0, y2)


def handle_add_zone(params):
    pcb_path = params["pcb_path"]
    scale = 1000000
    is_keepout = bool(params.get("keepout", False))
    net_name = params.get("net_name", "" if is_keepout else "GND")
    layer_name = params.get("layer", "F.Cu" if is_keepout else "B.Cu")
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        layer_id = board.GetLayerID(layer_name)
        if layer_id == pcbnew.UNDEFINED_LAYER:
            raise ValueError(f"Invalid layer name: {layer_name}")

        zone = pcbnew.ZONE(board)
        zone.SetLayer(layer_id)
        if is_keepout:
            configure_keepout_zone(board, zone, pcbnew, params)
        else:
            zone.SetNet(require_net(board, net_name))
            zone.SetLocalClearance(int(float(params.get("clearance_mm", 0.25)) * scale))
            zone.SetMinThickness(int(float(params.get("min_thickness_mm", 0.25)) * scale))
            zone.SetAssignedPriority(int(params.get("priority", 0)))
            zone.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
            zone.SetThermalReliefGap(int(float(params.get("thermal_gap_mm", 0.22)) * scale))
            zone.SetThermalReliefSpokeWidth(int(float(params.get("thermal_bridge_mm", 0.25)) * scale))
            pad_conn = str(params.get("pad_connection", "tht_thermal")).lower()
            if pad_conn == "solid":
                zone.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
            elif pad_conn == "thermal":
                zone.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
            else:
                zone.SetPadConnection(
                    getattr(
                        pcbnew,
                        "ZONE_CONNECTION_THT_THERMAL",
                        getattr(pcbnew, "ZONE_CONNECTION_THRU_HOLE_ONLY", pcbnew.ZONE_CONNECTION_THERMAL),
                    )
                )

        outline = zone.Outline()
        outline.NewOutline()
        pts = params.get("points")
        if isinstance(pts, list) and len(pts) >= 3:
            poly = [(float(p[0]), float(p[1])) for p in pts]
            x1 = min(p[0] for p in poly); y1 = min(p[1] for p in poly)
            x2 = max(p[0] for p in poly); y2 = max(p[1] for p in poly)
        else:
            x1, y1, x2, y2 = _board_zone_bounds_mm(board, params)
            poly = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        for px, py in poly:
            outline.Append(int(px * scale), int(py * scale))

        board.Add(zone)
        if params.get("fill", not is_keepout) and len(board.Zones()) > 0:
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        tx.save_board(board)

    return {
        "pcb_path": pcb_path,
        "layer": layer_name,
        "net": net_name,
        "keepout": is_keepout,
        "bounds_mm": [round(x1, 3), round(y1, 3), round(x2, 3), round(y2, 3)],
        "filled": bool(params.get("fill", not is_keepout)),
    }


def handle_add_zones_and_fill(params):
    pcb_path = params["pcb_path"]
    scale = 1000000
    zones_spec = params.get("zones") or []
    vias_spec = params.get("vias") or []
    added_zones = []
    added_vias = 0
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        for zp in zones_spec:
            is_keepout = bool(zp.get("keepout", False))
            net_name = zp.get("net_name", "" if is_keepout else "GND")
            layer_name = zp.get("layer", "F.Cu" if is_keepout else "B.Cu")
            layer_id = board.GetLayerID(layer_name)
            if layer_id == pcbnew.UNDEFINED_LAYER:
                raise ValueError(f"Invalid layer name: {layer_name}")
            zone = pcbnew.ZONE(board)
            zone.SetLayer(layer_id)
            if is_keepout:
                configure_keepout_zone(board, zone, pcbnew, zp)
            else:
                zone.SetNet(require_net(board, net_name))
                zone.SetLocalClearance(int(float(zp.get("clearance_mm", 0.25)) * scale))
                zone.SetMinThickness(int(float(zp.get("min_thickness_mm", 0.25)) * scale))
                zone.SetAssignedPriority(int(zp.get("priority", 0)))
                zone.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
                zone.SetThermalReliefGap(int(float(zp.get("thermal_gap_mm", 0.22)) * scale))
                zone.SetThermalReliefSpokeWidth(int(float(zp.get("thermal_bridge_mm", 0.25)) * scale))
                pad_conn = str(zp.get("pad_connection", "tht_thermal")).lower()
                if pad_conn == "solid":
                    zone.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
                elif pad_conn == "thermal":
                    zone.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
                else:
                    zone.SetPadConnection(
                        getattr(
                            pcbnew,
                            "ZONE_CONNECTION_THT_THERMAL",
                            getattr(pcbnew, "ZONE_CONNECTION_THRU_HOLE_ONLY", pcbnew.ZONE_CONNECTION_THERMAL),
                        )
                    )
            outline = zone.Outline()
            outline.NewOutline()
            pts = zp.get("points")
            if isinstance(pts, list) and len(pts) >= 3:
                poly = [(float(p[0]), float(p[1])) for p in pts]
            else:
                x1, y1, x2, y2 = _board_zone_bounds_mm(board, zp)
                poly = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
            for px, py in poly:
                outline.Append(int(px * scale), int(py * scale))
            board.Add(zone)
            added_zones.append({"layer": layer_name, "net": net_name})

        for vp in vias_spec:
            via = pcbnew.PCB_VIA(board)
            via.SetPosition(pcbnew.VECTOR2I(int(float(vp["x_mm"]) * scale), int(float(vp["y_mm"]) * scale)))
            via.SetViaType(pcbnew.VIATYPE_THROUGH)
            via.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
            via.SetWidth(pcbnew.F_Cu, int(float(vp.get("diameter_mm", 0.6)) * scale))
            via.SetDrill(int(float(vp.get("drill_mm", 0.3)) * scale))
            via.SetNet(require_net(board, vp.get("net_name", "GND")))
            board.Add(via)
            added_vias += 1

        if params.get("fill", True) and len(board.Zones()) > 0:
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        tx.save_board(board)

    return {
        "pcb_path": pcb_path,
        "added_zones": added_zones,
        "added_vias": added_vias,
        "zone_count": len(board.Zones()),
        "filled": bool(params.get("fill", True)),
    }


def handle_fill_zones(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    zones = board.Zones()
    if len(zones) > 0:
        pcbnew.ZONE_FILLER(board).Fill(zones)
    save_board_guarded(board, pcb_path)
    return {"pcb_path": pcb_path, "zone_count": len(zones), "filled": True}


def handle_set_copper_layers(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    count = int(params.get("layers", 2))
    if count < 2 or count > 16 or count % 2 != 0:
        raise ValueError(f"Copper layer count must be an even number between 2 and 16, got {count}")
    board.SetCopperLayerCount(count)
    try:
        lset = board.GetEnabledLayers()
        lset.AddLayer(pcbnew.F_Cu)
        lset.AddLayer(pcbnew.B_Cu)
        for inner_idx in range(1, max(1, count - 1)):
            lid = getattr(pcbnew, f"In{inner_idx}_Cu", None)
            if lid is not None:
                lset.AddLayer(lid)
        board.SetEnabledLayers(lset)
        if hasattr(board, "SetLayerType") and hasattr(pcbnew, "LT_SIGNAL"):
            board.SetLayerType(pcbnew.F_Cu, pcbnew.LT_SIGNAL)
            board.SetLayerType(pcbnew.B_Cu, pcbnew.LT_SIGNAL)
            for inner_idx in range(1, max(1, count - 1)):
                lid = getattr(pcbnew, f"In{inner_idx}_Cu", None)
                if lid is not None:
                    board.SetLayerType(lid, pcbnew.LT_SIGNAL)
    except Exception:
        pass
    save_board_guarded(board, pcb_path)
    return {"pcb_path": pcb_path, "copper_layers": board.GetDesignSettings().GetCopperLayerCount()}


_BOARD_ONLY_REF_RE = re.compile(
    r"^(H\d+|MH\d*|FID\d*|LOGO\w*|G\*+|REF\*+|MP\d*|MECH\w*|SHIELD\w*|TP_?MECH\w*|#.*)$",
    re.IGNORECASE,
)


def _is_board_only_or_mechanical_fp(fp):
    try:
        ref = str(fp.GetReference() or "").strip()
        if not ref or _BOARD_ONLY_REF_RE.match(ref):
            return True
        if hasattr(fp, "GetAttributes") and hasattr(pcbnew, "FP_BOARD_ONLY"):
            if int(fp.GetAttributes()) & int(pcbnew.FP_BOARD_ONLY):
                return True
    except Exception:
        pass
    return False


def _load_structured_from_kicad_json(sch_path):
    """Fast (<1ms) structured component & net loader directly from sibling kicad.json.
    Returns None if kicad.json is absent, stale relative to sch_path, or uses multi-sheet
    inter-sheet port renames (in which case we fall back cleanly to kicad-cli XML)."""
    if not sch_path:
        return None
    proj_dir = os.path.dirname(os.path.abspath(sch_path))
    json_path = os.path.join(proj_dir, "kicad.json")
    if not os.path.isfile(json_path):
        return None
    try:
        # If .kicad_sch was manually modified more than 2s after kicad.json, trust .kicad_sch XML
        if os.path.isfile(sch_path):
            if os.path.getmtime(sch_path) > os.path.getmtime(json_path) + 2.0:
                return None
        with open(json_path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        if not isinstance(doc, dict):
            return None
        # Multi-sheet inter-sheet connections can rename nets across hierarchy; defer to kicad-cli
        if doc.get("inter_sheet_connections"):
            return None
        blocks = list(doc.get("blocks") or [])
        for sh in (doc.get("sheets") or []):
            if isinstance(sh, dict):
                blocks.extend(sh.get("blocks") or [])
        if not blocks:
            return None

        comp_by_ref = {}
        excluded_refs = set()
        nets_map = {}

        for blk in blocks:
            if not isinstance(blk, dict):
                continue
            for c in (blk.get("components") or []):
                if not isinstance(c, dict):
                    continue
                ref = str(c.get("ref") or c.get("reference") or "").strip()
                if not ref or ref.startswith("#"):
                    continue
                fields = c.get("fields") or {}
                is_excluded = False
                if isinstance(fields, dict):
                    for fk, fv in fields.items():
                        fkl = str(fk).strip().lower()
                        fvl = str(fv).strip().lower()
                        if fkl in ("exclude_from_board", "kicad_exclude_from_board") and fvl in ("", "1", "true", "yes"):
                            is_excluded = True
                            break
                if is_excluded:
                    excluded_refs.add(ref)
                    continue

                lib_id = str(c.get("lib") or c.get("lib_id") or "").strip()
                default_val = lib_id.split(":")[-1] if ":" in lib_id else lib_id
                val = str(c.get("val") or c.get("value") or default_val or "").strip()
                fp_id = str(c.get("fp") or c.get("footprint") or "").strip()

                existing_entry = comp_by_ref.get(ref)
                if existing_entry is None:
                    comp_by_ref[ref] = {"ref": ref, "value": val, "footprint": fp_id}
                else:
                    if not existing_entry["footprint"] and fp_id:
                        existing_entry["footprint"] = fp_id
                    if not existing_entry["value"] and val:
                        existing_entry["value"] = val

                pins = c.get("pins") or {}
                if isinstance(pins, dict):
                    for pin_num, raw_net in pins.items():
                        pnum = str(pin_num).strip()
                        nname = str(raw_net or "").strip()
                        if not pnum or not nname or nname.upper() == "NC" or nname.startswith("unconnected-"):
                            continue
                        nodes = nets_map.setdefault(nname, [])
                        pair = (ref, pnum)
                        if pair not in nodes:
                            nodes.append(pair)

        if not comp_by_ref:
            return None
        return {
            "source": "kicad_json",
            "components": list(comp_by_ref.values()),
            "excluded_refs": excluded_refs,
            "nets": nets_map,
        }
    except Exception:
        return None


def _load_structured_from_xml(netlist_xml_path):
    tree = ET.parse(netlist_xml_path)
    root = tree.getroot()
    components = []
    excluded_refs = set()
    for comp in root.findall("./components/comp"):
        ref = (comp.get("ref") or "").strip()
        if not ref or ref.startswith("#"):
            continue
        is_excluded = False
        for prop_el in comp.findall("./property"):
            pname = (prop_el.get("name") or "").strip().lower()
            pval = (prop_el.get("value") or "").strip().lower()
            if pname in ("exclude_from_board", "kicad_exclude_from_board") and pval in ("", "1", "true", "yes"):
                is_excluded = True
                break
        if comp.find("exclude_from_board") is not None:
            is_excluded = True
        if is_excluded:
            excluded_refs.add(ref)
            continue
        val_el = comp.find("value")
        fp_el = comp.find("footprint")
        val = val_el.text.strip() if val_el is not None and val_el.text else ""
        fp_id = fp_el.text.strip() if fp_el is not None and fp_el.text else ""
        components.append({"ref": ref, "value": val, "footprint": fp_id})

    nets_map = {}
    for net_el in root.findall("./nets/net"):
        net_name = (net_el.get("name") or "").strip()
        if not net_name:
            continue
        nodes = nets_map.setdefault(net_name, [])
        for node_el in net_el.findall("node"):
            n_ref = (node_el.get("ref") or "").strip()
            n_pin = (node_el.get("pin") or "").strip()
            if not n_ref or n_ref.startswith("#") or n_ref in excluded_refs:
                continue
            nodes.append((n_ref, n_pin))
    return {
        "source": "kicad_xml",
        "components": components,
        "excluded_refs": excluded_refs,
        "nets": nets_map,
    }


def _extract_sch_bom_dnp_flags(sch_path):
    """Parse per-reference in_bom and dnp flags across a schematic and its sub-sheets."""
    in_bom_map = {}
    dnp_map = {}
    if not sch_path or not os.path.isfile(sch_path):
        return in_bom_map, dnp_map
    visited = set()
    queue = [os.path.abspath(sch_path)]
    while queue:
        cur = queue.pop(0)
        if cur in visited or not os.path.isfile(cur):
            continue
        visited.add(cur)
        try:
            with open(cur, "r", encoding="utf-8", errors="replace") as fh:
                raw = fh.read()
        except Exception:
            continue
        cur_dir = os.path.dirname(cur)
        for sf_m in re.finditer(r'\(property\s+"Sheetfile"\s+"([^"]+)"', raw):
            sub_path = os.path.abspath(os.path.join(cur_dir, sf_m.group(1)))
            if sub_path not in visited and os.path.isfile(sub_path):
                queue.append(sub_path)
        for m in re.finditer(r'\(symbol\s+\(lib_id\s+"[^"]+"', raw):
            start = m.start()
            depth = 0
            i = start
            n = len(raw)
            in_str = False
            esc = False
            end = n
            while i < n:
                ch = raw[i]
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = not in_str
                elif not in_str:
                    if ch == "(":
                        depth += 1
                    elif ch == ")":
                        depth -= 1
                        if depth == 0:
                            end = i + 1
                            break
                i += 1
            block = raw[start:end]
            bom_m = re.search(r'\(in_bom\s+(yes|no)\)', block)
            dnp_m = re.search(r'\(dnp\s+(yes|no)\)', block)
            refs = set(re.findall(r'\(reference\s+"([^"]+)"\)', block))
            if not refs:
                refs = set(re.findall(r'\(property\s+"Reference"\s+"([^"]+)"', block))
            for r in refs:
                r = r.strip()
                if not r or r.startswith("#"):
                    continue
                if bom_m:
                    in_bom_map[r] = (bom_m.group(1) == "yes")
                if dnp_m:
                    dnp_map[r] = (dnp_m.group(1) == "yes")
    return in_bom_map, dnp_map


def handle_sync_from_schematic(params):
    _t_sync_start = time.perf_counter()
    pcb_path = params["pcb_path"]
    skip_erc = bool(params.get("skip_erc", False))
    use_kicad_json = bool(params.get("use_kicad_json", False))

    schematic = params.get("sch_path") or os.path.splitext(pcb_path)[0] + ".kicad_sch"
    if not os.path.isfile(schematic):
        raise ValueError("Board sync requires the source schematic and fresh ERC; a detached netlist is insufficient")

    if not skip_erc:
        from pcbnew_interop import require_native_erc
        require_native_erc(schematic)

    structured = None
    if use_kicad_json:
        structured = _load_structured_from_kicad_json(schematic)

    created_tmp_xml = None
    try:
        if structured is None:
            kicad_cli = os.environ.get("KICAD_CLI_PATH") or os.path.join(
                os.path.dirname(sys.executable), "kicad-cli.exe" if os.name == "nt" else "kicad-cli"
            )
            created_tmp_xml = os.path.join(tempfile.gettempdir(), f"arc_sync_{os.getpid()}_{id(params)}.xml")
            try:
                subprocess.run(
                    [kicad_cli, "sch", "export", "netlist", "--format", "kicadxml", "--output", created_tmp_xml, schematic],
                    check=True,
                    timeout=30,
                    capture_output=True,
                )
            except Exception as e:
                structured = _load_structured_from_kicad_json(schematic)
                if structured is None:
                    raise ValueError(f"kicad-cli netlist export failed: {e}")
            if structured is None:
                structured = _load_structured_from_xml(created_tmp_xml)

        _t_netlist_done = time.perf_counter()
        in_bom_map, dnp_map = _extract_sch_bom_dnp_flags(schematic)
        structured["in_bom_map"] = in_bom_map
        structured["dnp_map"] = dnp_map
        structured["_netlist_ms"] = int((_t_netlist_done - _t_sync_start) * 1000)
        structured["_bom_flags_ms"] = int((time.perf_counter() - _t_netlist_done) * 1000)
        return _sync_structured_into_board(pcb_path, structured, params)
    finally:
        if created_tmp_xml and os.path.exists(created_tmp_xml):
            try:
                os.remove(created_tmp_xml)
            except Exception:
                pass


def _sync_structured_into_board(pcb_path, structured, params):
    _t_b0 = time.perf_counter()
    if os.path.exists(pcb_path):
        board = load_board(pcb_path)
    else:
        os.makedirs(os.path.dirname(os.path.abspath(pcb_path)), exist_ok=True)
        board = pcbnew.BOARD()
    _load_board_ms = int((time.perf_counter() - _t_b0) * 1000)

    scale = 1000000
    footprints_dir = params.get("footprint_lib_dir") or _resolve_footprints_dir(params)
    io = pcbnew.PCB_IO_KICAD_SEXPR()
    replace_changed = bool(params.get("replace_changed_footprints", False))
    remove_orphans = bool(params.get("remove_orphans", False))

    comp_list = structured.get("components") or []
    excluded_refs = set(structured.get("excluded_refs") or ())
    nets_map = structured.get("nets") or {}
    in_bom_map = structured.get("in_bom_map") or {}
    dnp_map = structured.get("dnp_map") or {}

    placed_new = 0
    updated = 0
    replaced = 0
    removed_orphans = 0
    skipped_missing_fp = []

    # Compute actual Edge.Cuts bounding box so ZERO synced footprints ever spawn outside the PCB!
    edge_bbox = board.GetBoardEdgesBoundingBox()
    if edge_bbox.GetWidth() <= 0 or edge_bbox.GetHeight() <= 0:
        n_est = max(1, len(comp_list))
        auto_w = max(32.0, min(140.0, round((math.sqrt(n_est * 75.0) * 1.25) / 5.0) * 5.0))
        auto_h = max(24.0, min(100.0, round((math.sqrt(n_est * 75.0) * 0.85) / 5.0) * 5.0))
        _apply_rounded_outline_and_mounting_holes(board, 0.0, 0.0, auto_w, auto_h, params)
        edge_bbox = board.GetBoardEdgesBoundingBox()
    bx1 = edge_bbox.GetLeft() / scale
    by1 = edge_bbox.GetTop() / scale
    bx2 = edge_bbox.GetRight() / scale
    by2 = edge_bbox.GetBottom() / scale
    usable_w = max(10.0, (bx2 - bx1) - 8.0)
    usable_h = max(10.0, (by2 - by1) - 8.0)
    n_new_est = max(1, len(comp_list))
    cols = max(2, int(math.ceil(math.sqrt(n_new_est * (usable_w / max(1.0, usable_h))))))
    rows = max(1, int(math.ceil(n_new_est / float(cols))))
    pitch_x = min(12.0, usable_w / max(1, cols))
    pitch_y = min(12.0, usable_h / max(1, rows))
    start_x = bx1 + 4.0 + pitch_x * 0.5
    start_y = by1 + 4.0 + pitch_y * 0.5

    _t_fp0 = time.perf_counter()
    _fp_source_cache = {}
    _fp_template_cache = {}
    _existing_by_ref = {}
    for _efp in board.GetFootprints():
        _eref = str(_efp.GetReference() or "").strip()
        if _eref:
            _existing_by_ref[_eref] = _efp

    def _load_cached_fp(target_fp_id):
        src = _fp_source_cache.get(target_fp_id)
        if src is None:
            src = _resolve_footprint_source(
                {"footprint_id": target_fp_id, "footprints_dir": footprints_dir, "pcb_path": pcb_path}
            )
            _fp_source_cache[target_fp_id] = src
        fp_lib_path, fp_name = src
        tmpl = _fp_template_cache.get(src)
        if tmpl is None:
            tmpl = io.FootprintLoad(fp_lib_path, fp_name)
            if tmpl is None:
                raise RuntimeError(f"FootprintLoad returned None for {target_fp_id}")
            _fp_template_cache[src] = tmpl
        cloned = tmpl.Duplicate() if hasattr(tmpl, "Duplicate") else io.FootprintLoad(fp_lib_path, fp_name)
        if hasattr(cloned, "Cast"):
            cloned = cloned.Cast()
        return cloned

    sch_refs = set()
    for comp in comp_list:
        ref = str(comp.get("ref") or "").strip()
        if not ref or ref.startswith("#"):
            continue
        sch_refs.add(ref)
        val = str(comp.get("value") or "").strip()
        fp_id = str(comp.get("footprint") or "").strip()

        existing = _existing_by_ref.get(ref)
        if existing is not None:
            existing_short = str(existing.GetFPID().GetUniStringLibId()).split(":")[-1].strip().lower()
            new_short = fp_id.split(":")[-1].strip().lower()
            if new_short and existing_short and existing_short != new_short:
                if not replace_changed:
                    raise ValueError(f"{ref}: footprint package changed; explicit replacement is required before sync")
                # In-place footprint replacement preserving exact (x, y, rotation, side)!
                try:
                    prev_pos = existing.GetPosition()
                    prev_rot = existing.GetOrientationDegrees()
                    prev_flipped = existing.IsFlipped()
                    fp_lib_path, fp_name = _resolve_footprint_source(
                        {"footprint_id": fp_id, "footprints_dir": footprints_dir, "pcb_path": pcb_path}
                    )
                    new_fp = io.FootprintLoad(fp_lib_path, fp_name)
                    if new_fp is None:
                        raise RuntimeError(f"FootprintLoad returned None for {fp_id}")
                    new_fp.SetReference(ref)
                    new_fp.SetValue(val)
                    set_library_id(new_fp, fp_id)
                    if prev_flipped:
                        new_fp.Flip(prev_pos, False)
                    new_fp.SetPosition(prev_pos)
                    new_fp.SetOrientationDegrees(prev_rot)
                    board.Delete(existing)
                    board.Add(new_fp)
                    replaced += 1
                    continue
                except Exception as exc:
                    skipped_missing_fp.append({"ref": ref, "footprint": fp_id, "reason": str(exc)})
                    continue
            if fp_id:
                set_library_id(existing, fp_id)
            if val:
                existing.SetValue(val)
            updated += 1
            continue

        if not fp_id:
            skipped_missing_fp.append({"ref": ref, "reason": "no footprint property in schematic"})
            continue

        try:
            fp = _load_cached_fp(fp_id)
            fp.SetReference(ref)
            fp.SetValue(val)
            set_library_id(fp, fp_id)
            idx = placed_new
            px = min(bx2 - 3.0, max(bx1 + 3.0, start_x + (idx % cols) * pitch_x))
            py = min(by2 - 3.0, max(by1 + 3.0, start_y + (idx // cols) * pitch_y))
            fp.SetPosition(pcbnew.VECTOR2I(int(px * scale), int(py * scale)))
            board.Add(fp)
            _existing_by_ref[ref] = fp
            placed_new += 1
        except Exception as exc:
            skipped_missing_fp.append({"ref": ref, "footprint": fp_id, "reason": str(exc)})

    for fp in board.GetFootprints():
        fref = str(fp.GetReference() or "").strip()
        if fref in in_bom_map and hasattr(fp, "SetExcludedFromBOM"):
            fp.SetExcludedFromBOM(not in_bom_map[fref])
        if fref in dnp_map and hasattr(fp, "SetDNP"):
            fp.SetDNP(bool(dnp_map[fref]))

    if remove_orphans:
        for fp in list(board.GetFootprints()):
            fref = str(fp.GetReference() or "").strip()
            if not fref or fref in sch_refs or _is_board_only_or_mechanical_fp(fp):
                continue
            board.Delete(fp)
            removed_orphans += 1

    _load_footprints_ms = int((time.perf_counter() - _t_fp0) * 1000)
    _t_net0 = time.perf_counter()
    nets_registered = 0
    pads_bound = 0
    missing_pads = []
    # Rebinding starts from an unassigned in-memory state so removed/changed
    # schematic nets cannot leave stale copper assignments on existing pads.
    _fp_by_ref = {}
    for fp in board.GetFootprints():
        _r = str(fp.GetReference() or "").strip()
        if _r:
            _fp_by_ref[_r] = fp
        for pad in fp.Pads():
            pad.SetNetCode(0)
    for net_name, nodes in nets_map.items():
        if not net_name:
            continue
        net_item = _ensure_net(board, net_name)
        if net_item is None:
            continue
        nets_registered += 1
        for (n_ref, n_pin) in nodes:
            if not n_ref or n_ref.startswith("#") or n_ref in excluded_refs:
                continue
            fp = _fp_by_ref.get(n_ref)
            if fp is None:
                missing_pads.append(f"{n_ref}.{n_pin}: missing footprint")
                continue
            matched = False
            for pad in fp.Pads():
                if pad.GetNumber() == n_pin:
                    pad.SetNet(net_item)
                    pads_bound += 1
                    matched = True
            if not matched:
                missing_pads.append(f"{n_ref}.{n_pin}: pad not present in assigned footprint")

    if skipped_missing_fp or missing_pads:
        raise ValueError(
            "PCB sync incomplete; source board unchanged: "
            + json.dumps({"missing_footprints": skipped_missing_fp, "missing_pads": missing_pads})
        )

    _bind_nets_ms = int((time.perf_counter() - _t_net0) * 1000)
    _t_save0 = time.perf_counter()
    save_board_guarded(board, pcb_path)
    _save_board_ms = int((time.perf_counter() - _t_save0) * 1000)
    return {
        "pcb_path": pcb_path,
        "synced": True,
        "source": structured.get("source", "kicad_xml"),
        "placed_new": placed_new,
        "updated_existing": updated,
        "replaced_footprints": replaced,
        "removed_orphans": removed_orphans,
        "nets_registered": nets_registered,
        "pads_bound": pads_bound,
        "skipped_missing_footprint": skipped_missing_fp[:25],
        "timings_ms": {
            "netlist_ms": int(structured.get("_netlist_ms", 0)),
            "bom_flags_ms": int(structured.get("_bom_flags_ms", 0)),
            "load_board_ms": _load_board_ms,
            "load_footprints_ms": _load_footprints_ms,
            "unique_fps": len(_fp_template_cache),
            "total_fps": placed_new + updated + replaced,
            "bind_nets_ms": _bind_nets_ms,
            "save_board_ms": _save_board_ms,
        },
    }



def handle_apply_placement_plan(params):
    pcb_path = params["pcb_path"]
    scale = 1000000
    moves = params.get("moves") or []
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        applied = 0
        missing = []
        for mv in moves:
            ref = str(mv.get("reference") or mv.get("ref") or "").strip()
            if not ref:
                continue
            fp = board.FindFootprintByReference(ref)
            if fp is None:
                missing.append(ref)
                continue
            x = float(mv.get("x", mv.get("x_mm", 0.0)))
            y = float(mv.get("y", mv.get("y_mm", 0.0)))
            rot = float(mv.get("kicad_rotation_deg", mv.get("rotation", mv.get("rotation_deg", 0.0))))
            layer = str(mv.get("layer", "F.Cu")).strip()
            pos = pcbnew.VECTOR2I(int(x * scale), int(y * scale))
            want_bottom = layer.lower() in ("b.cu", "bottom")
            if want_bottom != fp.IsFlipped():
                fp.Flip(pos, False)
            fp.SetPosition(pos)
            fp.SetOrientationDegrees(rot)
            # Sanitize horizontal board-edge cutout 3D models (e.g. CP_Elec_*_Board_Edge_Mirrored)
            # whose local Z offset sits near 0mm (expecting an Edge.Cuts slot) so their cylinder
            # mounts flush on top/bottom surface instead of slicing half-top/half-bottom through the PCB!
            try:
                fpid_str = str(fp.GetFPID().GetUniStringLibId()).upper()
                if "BOARD_EDGE" in fpid_str or "_CUTOUT" in fpid_str:
                    for m3d in fp.Models():
                        if abs(m3d.m_Offset.z) < 1.5 and (abs(abs(m3d.m_Rotation.x) - 90.0) < 5.0 or abs(abs(m3d.m_Rotation.y) - 90.0) < 5.0):
                            m3d.m_Offset.z = 3.25
            except Exception:
                pass
            applied += 1
        # Unfill stale copper pour zones after moving footprints so old filled_polygon cutouts
        # never leave ghost voids or false clearance DRC errors before routing/zone refill.
        unfilled_zones = 0
        if applied > 0 and params.get("keep_zone_fills") is not True:
            try:
                for z in list(board.Zones()):
                    if not z.GetIsRuleArea():
                        z.UnFill()
                        unfilled_zones += 1
            except Exception:
                pass
        audit = audit_courtyards_and_bounds(board, pcbnew, min_clr_mm=0.25)
        tx.save_board(board)
    return {
        "pcb_path": pcb_path,
        "applied_count": applied,
        "missing_refs": missing[:20],
        "out_of_board_refs": audit["out_of_board_refs"],
        "out_of_board_count": audit["out_of_board_count"],
        "overlap_count": audit["overlap_count"],
    }


def handle_place_silkscreen_refs(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        res = apply_silkscreen_refs(board, pcbnew, params)
        tx.save_board(board)
    res["pcb_path"] = pcb_path
    return res


def handle_apply_routed_copper(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        res = apply_routed_copper(board, pcbnew, params)
        if params.get("refill_zones", True) and len(board.Zones()) > 0:
            pcbnew.ZONE_FILLER(board).Fill(board.Zones())
        tx.save_board(board)
    res["pcb_path"] = pcb_path
    return res


def handle_add_board_text(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        placed = add_board_text_items(board, pcbnew, params, collect_silk_obstacles, choose_free_board_label_pos)
        tx.save_board(board)
    return {
        "pcb_path": pcb_path,
        "layer": str(params.get("layer", "F.SilkS")),
        "added_labels": len(placed),
        "items": placed,
    }


def handle_add_board_silkscreen(params):
    return handle_add_board_text(params)


def handle_edit_board_text(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        updated = edit_board_text_items(board, pcbnew, params)
        tx.save_board(board)
    return {"pcb_path": pcb_path, "updated_count": len(updated), "items": updated}


def handle_delete_board_text(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        removed = delete_board_text_items(board, pcbnew, params)
        tx.save_board(board)
    return {"pcb_path": pcb_path, "removed_count": removed}


def handle_inspect_layer_items(params):
    pcb_path = params["pcb_path"]
    board = load_board(pcb_path)
    res = inspect_layer_items(board, pcbnew, params)
    res["pcb_path"] = pcb_path
    return res


def handle_nudge_footprint(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        res = nudge_or_flip_footprint(board, pcbnew, params, audit_courtyards_and_bounds)
        tx.save_board(board)
    res["pcb_path"] = pcb_path
    return res


def handle_flip_footprint(params):
    p = dict(params)
    if p.get("layer") is None and p.get("flip_side") is None:
        p["flip_side"] = True
    return handle_nudge_footprint(p)


def handle_align_footprints(params):
    pcb_path = params["pcb_path"]
    with BoardTransaction(pcb_path) as tx:
        board = load_board(pcb_path)
        res = align_footprints(board, pcbnew, params, audit_courtyards_and_bounds)
        tx.save_board(board)
    res["pcb_path"] = pcb_path
    return res


def _build_handlers():
    return {
        "create_board": handle_create_board,
        "get_board_info": handle_get_board_info,
        "set_board_size": handle_set_board_size,
        "place_footprint": handle_place_footprint,
        "move_rotate_footprint": handle_move_rotate_footprint,
        "route_trace": handle_route_trace,
        "delete_traces": handle_delete_traces,
        "add_via": handle_add_via,
        "set_design_rules": handle_set_design_rules,
        "add_zone": handle_add_zone,
        "add_zones_and_fill": handle_add_zones_and_fill,
        "fill_zones": handle_fill_zones,
        "set_copper_layers": handle_set_copper_layers,
        "sync_from_schematic": handle_sync_from_schematic,
        "check_courtyards": handle_check_courtyards,
        "apply_placement_plan": handle_apply_placement_plan,
        "add_board_silkscreen": handle_add_board_silkscreen,
        "add_board_text": handle_add_board_text,
        "edit_board_text": handle_edit_board_text,
        "delete_board_text": handle_delete_board_text,
        "inspect_layer_items": handle_inspect_layer_items,
        "nudge_footprint": handle_nudge_footprint,
        "flip_footprint": handle_flip_footprint,
        "align_footprints": handle_align_footprints,
        "place_silkscreen_refs": handle_place_silkscreen_refs,
        "apply_routed_copper": handle_apply_routed_copper,
        "export_specctra": export_specctra,
        "import_specctra": import_specctra,
    }


def _dispatch_request(handlers, payload):
    action = payload.get("action", "")
    params = payload.get("params", {})
    if action == "__ping__":
        return {"ok": True, "data": {"pong": True, "pid": os.getpid()}}
    if action not in handlers:
        return {"ok": False, "error": f"Unknown pcbnew worker action: {action}"}
    try:
        return {"ok": True, "data": handlers[action](params) or {}}
    except Exception as exc:
        import traceback
        tb = traceback.extract_tb(exc.__traceback__)
        loc = f"{os.path.basename(tb[-1].filename)}:{tb[-1].lineno}" if tb else "?"
        return {"ok": False, "error": f"[{action} @ {loc}] {exc}"}


def main():
    handlers = _build_handlers()
    if "--daemon" in sys.argv[1:]:
        # Persistent warm NDJSON daemon: keeps pcbnew + wx loaded in memory across calls.
        while True:
            raw_line = sys.stdin.readline()
            if not raw_line:
                break
            line = raw_line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
                resp = _dispatch_request(handlers, payload)
            except Exception as exc:
                resp = {"ok": False, "error": str(exc)}
            _emit_json(resp)
        return

    try:
        payload = json.loads(sys.stdin.read())
        resp = _dispatch_request(handlers, payload)
        _emit_json(resp)
    except Exception as exc:
        err(str(exc))


if __name__ == "__main__":
    main()
