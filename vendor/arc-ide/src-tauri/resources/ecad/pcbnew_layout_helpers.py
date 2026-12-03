"""
Production layout helpers for `pcbnew_worker.py` (zero-pip, Python stdlib + optional KiCad `pcbnew`).
Provides:
  1. `BoardTransaction`: atomic snapshot + fsync save + automatic rollback + forensic sidecar on error.
  2. True `CrtYd` courtyard extraction + cross-side THT collision + `Edge.Cuts` containment audit.
  3. Collision-free RefDes & board-level silkscreen placement solver (rotated-footprint & pad aware).
  4. KiCad Rule-Area keepout zone builder (`SetIsRuleArea`) and PathFinder copper applicator.
"""

import math
import os
import shutil
import tempfile
import time


class BoardTransaction:
    """Atomic file transaction around mutating `.kicad_pcb` worker operations."""

    def __init__(self, pcb_path: str):
        self.pcb_path = pcb_path
        self._backup_bytes = None
        self._existed = False

    def __enter__(self):
        if self.pcb_path and os.path.isfile(self.pcb_path):
            self._existed = True
            with open(self.pcb_path, "rb") as fh:
                self._backup_bytes = fh.read()
        return self

    def save_board(self, board) -> None:
        """Atomically save a pcbnew.BOARD via temp file + fsync + os.replace."""
        from pcbnew_interop import snapshot_kicad_pro_guard, restore_kicad_pro_guard
        pro_snap = snapshot_kicad_pro_guard(self.pcb_path)
        directory = os.path.dirname(os.path.abspath(self.pcb_path)) or "."
        os.makedirs(directory, exist_ok=True)
        fd, tmp_path = tempfile.mkstemp(prefix=".arc_pcb_", suffix=".kicad_pcb", dir=directory)
        os.close(fd)
        try:
            board.Save(tmp_path)
            with open(tmp_path, "rb") as rf:
                data = rf.read()
            if len(data) < 20 or b"(kicad_pcb" not in data[:128]:
                raise RuntimeError("Refusing to commit invalid/truncated KiCad PCB output")
            with open(tmp_path, "rb+") as wf:
                wf.flush()
                os.fsync(wf.fileno())
            os.replace(tmp_path, self.pcb_path)
            restore_kicad_pro_guard(pro_snap)
        finally:
            tmp_stem = os.path.splitext(tmp_path)[0]
            for sidecar in (tmp_path, f"{tmp_stem}.kicad_pro", f"{tmp_stem}.kicad_prl"):
                if os.path.exists(sidecar):
                    try:
                        os.remove(sidecar)
                    except OSError:
                        pass

    def __exit__(self, exc_type, exc_val, exc_tb):
        if exc_type is not None and self._existed and self._backup_bytes is not None:
            # Preserve a forensic sidecar if the target file changed before failing
            try:
                if os.path.isfile(self.pcb_path):
                    with open(self.pcb_path, "rb") as fh:
                        cur = fh.read()
                    if cur != self._backup_bytes:
                        sidecar = f"{self.pcb_path}.failed-{int(time.time())}"
                        shutil.copy2(self.pcb_path, sidecar)
                directory = os.path.dirname(os.path.abspath(self.pcb_path)) or "."
                fd, tmp_path = tempfile.mkstemp(prefix=".arc_rollback_", suffix=".kicad_pcb", dir=directory)
                try:
                    with os.fdopen(fd, "wb") as wf:
                        wf.write(self._backup_bytes)
                        wf.flush()
                        os.fsync(wf.fileno())
                    os.replace(tmp_path, self.pcb_path)
                finally:
                    if os.path.exists(tmp_path):
                        os.remove(tmp_path)
            except OSError:
                pass
        return False


def boxes_overlap_area(a, b) -> float:
    ox = min(a[2], b[2]) - max(a[0], b[0])
    oy = min(a[3], b[3]) - max(a[1], b[1])
    return max(0.0, ox) * max(0.0, oy)


def box_inside_board(box, board_bounds, margin=0.25) -> bool:
    bx0, by0, bx1, by1 = board_bounds
    return (
        box[0] >= bx0 + margin
        and box[2] <= bx1 - margin
        and box[1] >= by0 + margin
        and box[3] <= by1 - margin
    )


def solve_silk_ref_positions(footprints, obstacles_by_side, board_bounds, min_height_mm=0.80, min_thickness_mm=0.12):
    """
    Pure-geometry collision-free RefDes placement solver.
    footprints: list of dicts {ref, side, cx, cy, x0, y0, x1, y1, fp_rot_deg}
    obstacles_by_side: {"F.SilkS": [(x0,y0,x1,y1), ...], "B.SilkS": [...]}
    Returns list of placements: {ref, x_mm, y_mm, rot_deg, height_mm, thickness_mm, layer, collision_free}
    """
    placed_silk = {"F.SilkS": [], "B.SilkS": []}
    results = []

    ordered_fps = sorted(
        footprints,
        key=lambda f: ((f["x1"] - f["x0"]) * (f["y1"] - f["y0"]), f["ref"]),
    )
    body_boxes = {
        "F.SilkS": [(f["ref"], (f["x0"], f["y0"], f["x1"], f["y1"])) for f in footprints if f["side"] != "B.Cu"],
        "B.SilkS": [(f["ref"], (f["x0"], f["y0"], f["x1"], f["y1"])) for f in footprints if f["side"] == "B.Cu"],
    }

    for fp in ordered_fps:
        ref = fp["ref"]
        silk_layer = "B.SilkS" if fp["side"] == "B.Cu" else "F.SilkS"
        x0, y0, x1, y1 = fp["x0"], fp["y0"], fp["x1"], fp["y1"]
        cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
        w_fp = max(0.8, x1 - x0)
        h_fp = max(0.8, y1 - y0)
        is_small = (w_fp * h_fp) < 14.0

        height = 0.85 if is_small else max(0.85, min(0.95, min_height_mm))
        thickness = max(0.15, min(0.16, min_thickness_mm))
        text_w = max(0.95, len(ref) * height * 0.85 + 0.28)
        text_h = height * 1.28 + 0.24

        candidates = []
        for ring_idx, gap in enumerate((0.25, 0.55, 0.95, 1.45, 2.05, 2.75, 3.55, 4.40, 5.20)):
            rpen = ring_idx * 0.45
            candidates.extend([
                (cx, y0 - text_h * 0.5 - gap, 0.0, rpen + 0.00),
                (cx, y1 + text_h * 0.5 + gap, 0.0, rpen + 0.05),
                (x0 - text_w * 0.5 - gap, cy, 0.0, rpen + 0.12),
                (x1 + text_w * 0.5 + gap, cy, 0.0, rpen + 0.12),
                (x0 - text_h * 0.5 - gap, cy, 90.0, rpen + 0.20),
                (x1 + text_h * 0.5 + gap, cy, 90.0, rpen + 0.20),
                (cx, y0 - text_w * 0.5 - gap, 90.0, rpen + 0.24),
                (cx, y1 + text_w * 0.5 + gap, 90.0, rpen + 0.24),
                (x0 - text_w * 0.35 - gap * 0.7, y0 - text_h * 0.5 - gap * 0.7, 0.0, rpen + 0.28),
                (x1 + text_w * 0.35 + gap * 0.7, y0 - text_h * 0.5 - gap * 0.7, 0.0, rpen + 0.28),
                (x0 - text_w * 0.35 - gap * 0.7, y1 + text_h * 0.5 + gap * 0.7, 0.0, rpen + 0.30),
                (x1 + text_w * 0.35 + gap * 0.7, y1 + text_h * 0.5 + gap * 0.7, 0.0, rpen + 0.30),
            ])

        obs = obstacles_by_side.get(silk_layer, [])
        existing = placed_silk[silk_layer]
        other_bodies = body_boxes.get(silk_layer, [])
        best = None
        best_score = float("inf")

        for px, py, rot, base_pen in candidates:
            bw, bh = (text_h, text_w) if abs(rot - 90.0) < 1.0 else (text_w, text_h)
            tbox = (px - bw * 0.5, py - bh * 0.5, px + bw * 0.5, py + bh * 0.5)
            score = base_pen
            if board_bounds is not None and not box_inside_board(tbox, board_bounds, 0.35):
                score += 2500.0
            for ob in obs:
                ov = boxes_overlap_area(tbox, ob)
                if ov > 0.0:
                    score += 1200.0 + ov * 500.0
            for ex in existing:
                ov = boxes_overlap_area(tbox, ex)
                if ov > 0.0:
                    score += 1500.0 + ov * 600.0
            for oref, obox in other_bodies:
                if oref == ref:
                    continue
                ov = boxes_overlap_area(tbox, obox)
                if ov > 0.0:
                    score += 180.0 + ov * 100.0
            if score < best_score:
                best_score = score
                best = (px, py, rot, tbox)

        px, py, rot, tbox = best
        placed_silk[silk_layer].append(tbox)
        results.append({
            "ref": ref,
            "x_mm": round(px, 3),
            "y_mm": round(py, 3),
            "rot_deg": rot,
            "height_mm": round(height, 3),
            "thickness_mm": round(thickness, 3),
            "layer": silk_layer,
            "collision_free": best_score < 20.0,
        })

    return results

def choose_free_board_label_pos(text, preferred_x, preferred_y, height_mm, obstacles, board_bounds):
    """Finds a collision-free position near (preferred_x, preferred_y) for board silkscreen text."""
    tw = max(1.5, len(text) * height_mm * 0.72)
    th = height_mm * 1.2
    bx0, by0, bx1, by1 = board_bounds
    candidates = [
        (preferred_x, preferred_y),
        (preferred_x, by0 + 2.2),
        (preferred_x, by1 - 2.2),
        (bx0 + tw * 0.5 + 1.5, by0 + 2.2),
        (bx1 - tw * 0.5 - 1.5, by0 + 2.2),
        (bx0 + tw * 0.5 + 1.5, by1 - 2.2),
        (bx1 - tw * 0.5 - 1.5, by1 - 2.2),
        ((bx0 + bx1) * 0.5, (by0 + by1) * 0.5),
    ]
    best = (preferred_x, preferred_y)
    best_cost = float("inf")
    for cx, cy in candidates:
        tbox = (cx - tw * 0.5, cy - th * 0.5, cx + tw * 0.5, cy + th * 0.5)
        cost = math.hypot(cx - preferred_x, cy - preferred_y) * 0.05
        if not box_inside_board(tbox, board_bounds, 0.4):
            cost += 40.0
        for ob in obstacles:
            ov = boxes_overlap_area(tbox, ob)
            if ov > 0.0:
                cost += 120.0 + ov * 50.0
        if cost < best_cost:
            best_cost = cost
            best = (cx, cy)
    return round(best[0], 3), round(best[1], 3), best_cost < 20.0


def _fp_has_tht(fp, pcbnew_mod) -> bool:
    for pad in fp.Pads():
        attr = pad.GetAttribute()
        if attr in (pcbnew_mod.PAD_ATTRIB_PTH, pcbnew_mod.PAD_ATTRIB_NPTH):
            return True
    return False


def compute_footprint_courtyard_mm(fp, pcbnew_mod):
    """Extracts true F.CrtYd/B.CrtYd bounding box in mm, clamping RF antenna free-air keepout extensions."""
    scale = 1000000.0
    ref_up = (fp.GetReference() or "").strip().upper()
    fpid_up = str(fp.GetFPID().GetUniStringLibId()).upper()
    is_mh = (
        "MOUNTINGHOLE" in fpid_up
        or ref_up.startswith("MH")
        or (ref_up.startswith("H") and len(ref_up) <= 3 and ref_up[1:].isdigit())
    )
    if is_mh:
        pos = fp.GetPosition()
        cx, cy = pos.x / scale, pos.y / scale
        r = 1.25
        for pad in fp.Pads():
            r = max(r, (pad.GetSize().x / scale) * 0.5 + 0.15)
        return cx - r, cy - r, cx + r, cy + r

    crt_xs, crt_ys = [], []
    phys_xs, phys_ys = [], []
    crtyd_layers = {pcbnew_mod.F_CrtYd, pcbnew_mod.B_CrtYd}
    fab_layers = {pcbnew_mod.F_Fab, pcbnew_mod.B_Fab}
    for item in fp.GraphicalItems():
        lay = item.GetLayer()
        if lay in crtyd_layers:
            bb = item.GetBoundingBox()
            crt_xs.extend([bb.GetLeft() / scale, bb.GetRight() / scale])
            crt_ys.extend([bb.GetTop() / scale, bb.GetBottom() / scale])
        elif lay in fab_layers:
            bb = item.GetBoundingBox()
            phys_xs.extend([bb.GetLeft() / scale, bb.GetRight() / scale])
            phys_ys.extend([bb.GetTop() / scale, bb.GetBottom() / scale])
    for pad in fp.Pads():
        bb = pad.GetBoundingBox()
        phys_xs.extend([bb.GetLeft() / scale - 0.25, bb.GetRight() / scale + 0.25])
        phys_ys.extend([bb.GetTop() / scale - 0.25, bb.GetBottom() / scale + 0.25])
    if crt_xs and phys_xs:
        cx0, cy0, cx1, cy1 = min(crt_xs), min(crt_ys), max(crt_xs), max(crt_ys)
        px0, py0, px1, py1 = min(phys_xs), min(phys_ys), max(phys_xs), max(phys_ys)
        if (px0 - cx0) > 1.5:
            cx0 = px0 - 0.25
        if (cx1 - px1) > 1.5:
            cx1 = px1 + 0.25
        if (py0 - cy0) > 1.5:
            cy0 = py0 - 0.15
        if (cy1 - py1) > 1.5:
            cy1 = py1 + 0.25
        return cx0, cy0, cx1, cy1
    if crt_xs:
        return min(crt_xs), min(crt_ys), max(crt_xs), max(crt_ys)
    if phys_xs:
        return min(phys_xs), min(phys_ys), max(phys_xs), max(phys_ys)
    try:
        bb = fp.GetBoundingBox(False, False)
    except TypeError:
        bb = fp.GetBoundingBox()
    return bb.GetLeft() / scale, bb.GetTop() / scale, bb.GetRight() / scale, bb.GetBottom() / scale

def audit_courtyards_and_bounds(board, pcbnew_mod, min_clr_mm=0.25):
    """Exact CrtYd overlap audit (including cross-side THT vs SMD) + Edge.Cuts containment."""
    scale = 1000000.0
    edge_bb = board.GetBoardEdgesBoundingBox()
    has_edges = edge_bb.GetWidth() > 0 and edge_bb.GetHeight() > 0
    board_bounds = (
        edge_bb.GetLeft() / scale, edge_bb.GetTop() / scale,
        edge_bb.GetRight() / scale, edge_bb.GetBottom() / scale,
    ) if has_edges else None

    items = []
    out_of_board = []
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if not ref or ref.startswith("#"):
            continue
        x0, y0, x1, y1 = compute_footprint_courtyard_mm(fp, pcbnew_mod)
        side = "B.Cu" if fp.IsFlipped() else "F.Cu"
        tht = _fp_has_tht(fp, pcbnew_mod)
        items.append((ref, side, tht, x0, y0, x1, y1))
        if board_bounds is not None and not box_inside_board((x0, y0, x1, y1), board_bounds, 0.0):
            out_of_board.append(ref)

    overlaps = []
    for i in range(len(items)):
        ra, sa, tht_a, ax0, ay0, ax1, ay1 = items[i]
        for j in range(i + 1, len(items)):
            rb, sb, tht_b, bx0, by0, bx1, by1 = items[j]
            if sa != sb and not tht_a and not tht_b:
                continue
            dx = max(0.0, max(ax0 - bx1, bx0 - ax1))
            dy = max(0.0, max(ay0 - by1, by0 - ay1))
            if dx < min_clr_mm and dy < min_clr_mm:
                overlaps.append({
                    "ref_a": ra,
                    "ref_b": rb,
                    "side": sa if sa == sb else "THT_CROSS_SIDE",
                    "gap_x_mm": round(dx, 3),
                    "gap_y_mm": round(dy, 3),
                })
    return {
        "min_courtyard_clearance_mm": min_clr_mm,
        "overlap_count": len(overlaps),
        "overlaps": overlaps[:30],
        "out_of_board_count": len(out_of_board),
        "out_of_board_refs": out_of_board[:30],
        "passed": len(overlaps) == 0 and len(out_of_board) == 0,
    }


def collect_silk_obstacles(board, pcbnew_mod):
    """Collects exposed copper pad, footprint silkscreen outlines, & via bounding boxes per silkscreen side (in mm)."""
    scale = 1000000.0
    obs = {"F.SilkS": [], "B.SilkS": []}
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            bb = pad.GetBoundingBox()
            try:
                mask_m = max(0.0, pad.GetSolderMaskMargin() / scale)
            except Exception:
                mask_m = 0.05
            pad_clr = max(0.38, mask_m + 0.24)
            box = (bb.GetLeft() / scale - pad_clr, bb.GetTop() / scale - pad_clr, bb.GetRight() / scale + pad_clr, bb.GetBottom() / scale + pad_clr)
            lset = pad.GetLayerSet()
            if lset.Contains(pcbnew_mod.F_Cu) or lset.Contains(pcbnew_mod.F_Mask) or pad.GetAttribute() in (pcbnew_mod.PAD_ATTRIB_PTH, pcbnew_mod.PAD_ATTRIB_NPTH):
                obs["F.SilkS"].append(box)
            if lset.Contains(pcbnew_mod.B_Cu) or lset.Contains(pcbnew_mod.B_Mask) or pad.GetAttribute() in (pcbnew_mod.PAD_ATTRIB_PTH, pcbnew_mod.PAD_ATTRIB_NPTH):
                obs["B.SilkS"].append(box)
        val_field = fp.Value() if hasattr(fp, "Value") else None
        if val_field is not None and val_field.IsVisible():
            vlay = val_field.GetLayer()
            if vlay in (pcbnew_mod.F_SilkS, pcbnew_mod.B_SilkS):
                vbb = val_field.GetBoundingBox()
                vbox = (vbb.GetLeft() / scale - 0.15, vbb.GetTop() / scale - 0.15, vbb.GetRight() / scale + 0.15, vbb.GetBottom() / scale + 0.15)
                obs["F.SilkS" if vlay == pcbnew_mod.F_SilkS else "B.SilkS"].append(vbox)
        for item in fp.GraphicalItems():
            lay = item.GetLayer()
            if lay in (pcbnew_mod.F_SilkS, pcbnew_mod.B_SilkS):
                bb = item.GetBoundingBox()
                sbox = (bb.GetLeft() / scale - 0.16, bb.GetTop() / scale - 0.16, bb.GetRight() / scale + 0.16, bb.GetBottom() / scale + 0.16)
                if lay == pcbnew_mod.F_SilkS:
                    obs["F.SilkS"].append(sbox)
                else:
                    obs["B.SilkS"].append(sbox)
    for drw in board.GetDrawings():
        dlay = drw.GetLayer()
        if dlay in (pcbnew_mod.F_SilkS, pcbnew_mod.B_SilkS):
            dbb = drw.GetBoundingBox()
            dbox = (dbb.GetLeft() / scale - 0.16, dbb.GetTop() / scale - 0.16, dbb.GetRight() / scale + 0.16, dbb.GetBottom() / scale + 0.16)
            obs["F.SilkS" if dlay == pcbnew_mod.F_SilkS else "B.SilkS"].append(dbox)
    for trk in board.GetTracks():
        if trk.GetClass() == "PCB_VIA":
            p = trk.GetPosition()
            r = (trk.GetWidth(pcbnew_mod.F_Cu) / scale) * 0.5 + 0.24
            vbox = (p.x / scale - r, p.y / scale - r, p.x / scale + r, p.y / scale + r)
            obs["F.SilkS"].append(vbox)
            obs["B.SilkS"].append(vbox)
    return obs

def apply_silkscreen_refs(board, pcbnew_mod, params):
    """Computes & applies collision-free RefDes silkscreen coordinates to every footprint."""
    scale = 1000000.0
    edge_bb = board.GetBoardEdgesBoundingBox()
    board_bounds = (
        edge_bb.GetLeft() / scale, edge_bb.GetTop() / scale,
        edge_bb.GetRight() / scale, edge_bb.GetBottom() / scale,
    ) if (edge_bb.GetWidth() > 0 and edge_bb.GetHeight() > 0) else None
    obstacles = collect_silk_obstacles(board, pcbnew_mod)
    fp_list = []
    fp_map = {}
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        if not ref or ref.startswith("#"):
            continue
        x0, y0, x1, y1 = compute_footprint_courtyard_mm(fp, pcbnew_mod)
        fp_list.append({
            "ref": ref,
            "side": "B.Cu" if fp.IsFlipped() else "F.Cu",
            "cx": (x0 + x1) * 0.5,
            "cy": (y0 + y1) * 0.5,
            "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "fp_rot_deg": fp.GetOrientationDegrees(),
        })
        fp_map[ref] = fp

    placements = solve_silk_ref_positions(
        fp_list, obstacles, board_bounds,
        min_height_mm=float(params.get("height_mm", 0.95)),
        min_thickness_mm=float(params.get("thickness_mm", 0.15)),
    )
    moved = 0
    collision_free = 0
    for pl in placements:
        fp = fp_map[pl["ref"]]
        ref_field = fp.Reference()
        ref_field.SetVisible(True)
        ref_field.SetLayer(pcbnew_mod.B_SilkS if pl["layer"] == "B.SilkS" else pcbnew_mod.F_SilkS)
        ref_field.SetPosition(pcbnew_mod.VECTOR2I(int(pl["x_mm"] * scale), int(pl["y_mm"] * scale)))
        ref_field.SetTextSize(pcbnew_mod.VECTOR2I(int(pl["height_mm"] * scale), int(pl["height_mm"] * scale)))
        ref_field.SetTextThickness(int(pl["thickness_mm"] * scale))
        ref_field.SetMirrored(pl["layer"] == "B.SilkS")
        if hasattr(ref_field, "SetTextAngleDegrees"):
            ref_field.SetTextAngleDegrees(pl["rot_deg"])
        moved += 1
        if pl["collision_free"]:
            collision_free += 1
    return {"placed_refs": moved, "collision_free_count": collision_free, "placements": placements[:30]}


def configure_keepout_zone(board, zone, pcbnew_mod, params):
    """Configures a KiCad ZONE as a Rule Area (keepout) for RF antennas / HV barriers."""
    zone.SetIsRuleArea(True)
    if hasattr(zone, "SetDoNotAllowCopperPour"):
        zone.SetDoNotAllowCopperPour(bool(params.get("no_pour", True)))
    if hasattr(zone, "SetDoNotAllowTracks"):
        zone.SetDoNotAllowTracks(bool(params.get("no_tracks", True)))
    if hasattr(zone, "SetDoNotAllowVias"):
        zone.SetDoNotAllowVias(bool(params.get("no_vias", True)))
    if hasattr(zone, "SetDoNotAllowPads"):
        zone.SetDoNotAllowPads(bool(params.get("no_pads", False)))
    if hasattr(zone, "SetDoNotAllowFootprints"):
        zone.SetDoNotAllowFootprints(bool(params.get("no_footprints", False)))
    layers = params.get("layers")
    if isinstance(layers, list) and len(layers) > 0:
        lset = pcbnew_mod.LSET()
        for lname in layers:
            lid = board.GetLayerID(str(lname))
            if lid != pcbnew_mod.UNDEFINED_LAYER:
                lset.AddLayer(lid)
        if lset.Count() > 0:
            zone.SetLayerSet(lset)


def apply_routed_copper(board, pcbnew_mod, params):
    """Injects tracks and vias computed by ARC's native Rust PathFinder router into a KiCad board."""
    scale = 1000000
    ripup_ids = set()
    if params.get("ripup_net_id") is not None:
        ripup_ids.add(int(params["ripup_net_id"]))
    for rid in (params.get("ripup_net_ids") or []):
        if rid is not None:
            ripup_ids.add(int(rid))
    removed = 0
    if params.get("replace_all_segments"):
        to_remove = [
            t for t in board.GetTracks()
            if not (isinstance(t, pcbnew_mod.PCB_VIA) or t.GetClass() == "PCB_VIA")
        ]
        for t in to_remove:
            board.Delete(t)
            removed += 1
    elif ripup_ids:
        to_remove = [t for t in board.GetTracks() if t.GetNetCode() in ripup_ids]
        for t in to_remove:
            board.Delete(t)
            removed += 1

    added_segs = 0
    for seg in (params.get("segments") or []):
        layer_name = str(seg.get("layer", "F.Cu"))
        layer_id = board.GetLayerID(layer_name)
        if layer_id == pcbnew_mod.UNDEFINED_LAYER:
            continue
        tr = pcbnew_mod.PCB_TRACK(board)
        tr.SetStart(pcbnew_mod.VECTOR2I(int(float(seg["start_x"]) * scale), int(float(seg["start_y"]) * scale)))
        tr.SetEnd(pcbnew_mod.VECTOR2I(int(float(seg["end_x"]) * scale), int(float(seg["end_y"]) * scale)))
        tr.SetWidth(int(float(seg.get("width", 0.25)) * scale))
        tr.SetLayer(layer_id)
        tr.SetNetCode(int(seg.get("net_id", 0)))
        board.Add(tr)
        added_segs += 1

    added_vias = 0
    for v in (params.get("vias") or []):
        via = pcbnew_mod.PCB_VIA(board)
        via.SetPosition(pcbnew_mod.VECTOR2I(int(float(v["x"]) * scale), int(float(v["y"]) * scale)))
        via.SetViaType(pcbnew_mod.VIATYPE_THROUGH)
        via.SetLayerPair(pcbnew_mod.F_Cu, pcbnew_mod.B_Cu)
        via.SetWidth(pcbnew_mod.F_Cu, int(float(v.get("size", 0.60)) * scale))
        via.SetDrill(int(float(v.get("drill", 0.30)) * scale))
        via.SetNetCode(int(v.get("net_id", 0)))
        board.Add(via)
        added_vias += 1

    return {"removed_tracks": removed, "added_segments": added_segs, "added_vias": added_vias}
