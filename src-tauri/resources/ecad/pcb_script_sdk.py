#!/usr/bin/env python3
"""
High-Level Programmatic PCB Scripting SDK (`PcbScriptApi`) for Arc-IDE Agents.

Built cleanly over `kicad_pcb_ast.KiCadPcbDoc` so AI agents can manipulate `.kicad_pcb`
with Python code: query/set trace widths, net lengths, serpentine length-matching meanders,
relative footprint alignment, 2D top/bottom spatial occupancy visualization, edge-to-edge gaps,
zero-overlap silkscreen placement, and Edge.Cuts shrink compaction.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple, Union

from kicad_pcb_ast import (
    KiCadPcbDoc,
    SExprStr,
    _f,
    _find_child,
    _find_children,
    _fp_ref,
    _r3,
    local_to_world,
)


def _snap(val: float, grid: float) -> float:
    g = max(0.05, float(grid))
    return round(round(val / g) * g, 4)


def _rect_overlaps(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float], margin: float = 0.0) -> bool:
    return (a[2] + margin > b[0]) and (a[0] - margin < b[2]) and (a[3] + margin > b[1]) and (a[1] - margin < b[3])


class PcbScriptApi:
    """Agent-facing Python scripting facade over a real KiCad 5-10 .kicad_pcb AST."""

    def __init__(self, doc: KiCadPcbDoc):
        self.doc = doc

    @classmethod
    def load(cls, path: Union[str, Path]) -> "PcbScriptApi":
        return cls(KiCadPcbDoc.load(path))

    def save(self, path: Union[str, Path]) -> None:
        self.doc.save(path)

    # ── Geometry, Boundaries & Neighbor Gaps ───────────────────────────────────────────

    def board_bounds(self) -> Dict[str, float]:
        x0, y0, x1, y1 = self.doc.board_bbox()
        return {
            "x0": round(x0, 3),
            "y0": round(y0, 3),
            "x1": round(x1, 3),
            "y1": round(y1, 3),
            "w": round(x1 - x0, 3),
            "h": round(y1 - y0, 3),
        }

    def refs(self) -> List[str]:
        return [r for r in (_fp_ref(fp) for fp in self.doc.footprints()) if r]

    def bbox(self, ref: str) -> Dict[str, Any]:
        fp = self.doc.find_footprint(ref)
        if fp is None:
            raise KeyError(f"Footprint {ref!r} not found")
        at = _find_child(fp, "at")
        fx, fy = (_f(at[1]), _f(at[2])) if (at and len(at) >= 3) else (0.0, 0.0)
        rot = _f(at[3], 0.0) if (at and len(at) >= 4) else 0.0
        lay = _find_child(fp, "layer")
        layer = str(lay[1]) if (lay and len(lay) >= 2) else "F.Cu"
        xs: List[float] = []
        ys: List[float] = []
        is_tht = False
        for pad in _find_children(fp, "pad"):
            pat = _find_child(pad, "at")
            psz = _find_child(pad, "size")
            if not (pat and len(pat) >= 3):
                continue
            if len(pad) >= 3 and str(pad[2]) == "thru_hole":
                is_tht = True
            wx, wy = local_to_world(fx, fy, rot, _f(pat[1]), _f(pat[2]))
            pw = _f(psz[1], 0.5) if (psz and len(psz) >= 2) else 0.5
            ph = _f(psz[2], 0.5) if (psz and len(psz) >= 3) else 0.5
            prad = math.radians(_f(pat[3], rot) if len(pat) >= 4 else rot)
            ca, sa = abs(math.cos(prad)), abs(math.sin(prad))
            hw = 0.5 * (pw * ca + ph * sa)
            hh = 0.5 * (pw * sa + ph * ca)
            xs.extend([wx - hw, wx + hw])
            ys.extend([wy - hh, wy + hh])
        crt_xs: List[float] = []
        crt_ys: List[float] = []
        for tag in ("fp_line", "fp_rect"):
            for g in _find_children(fp, tag):
                gl = _find_child(g, "layer")
                gname = str(gl[1]) if (gl and len(gl) >= 2) else ""
                if "Fab" in gname:
                    for key in ("start", "end"):
                        pt = _find_child(g, key)
                        if pt and len(pt) >= 3:
                            wx, wy = local_to_world(fx, fy, rot, _f(pt[1]), _f(pt[2]))
                            xs.append(wx)
                            ys.append(wy)
                elif "CrtYd" in gname:
                    for key in ("start", "end"):
                        pt = _find_child(g, key)
                        if pt and len(pt) >= 3:
                            wx, wy = local_to_world(fx, fy, rot, _f(pt[1]), _f(pt[2]))
                            crt_xs.append(wx)
                            crt_ys.append(wy)
        if xs and crt_xs:
            px0, px1, py0, py1 = min(xs), max(xs), min(ys), max(ys)
            cx0, cx1, cy0, cy1 = min(crt_xs), max(crt_xs), min(crt_ys), max(crt_ys)
            xs.extend([
                px0 - 0.25 if (px0 - cx0) > 1.5 else cx0,
                px1 + 0.25 if (cx1 - px1) > 1.5 else cx1,
            ])
            ys.extend([
                py0 - 0.15 if (py0 - cy0) > 1.5 else cy0,
                py1 + 0.25 if (cy1 - py1) > 1.5 else cy1,
            ])
        elif crt_xs:
            xs.extend(crt_xs)
            ys.extend(crt_ys)
        if not xs:
            xs, ys = [fx - 0.8, fx + 0.8], [fy - 0.8, fy + 0.8]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        return {
            "ref": ref,
            "layer": layer,
            "is_tht": is_tht,
            "x": round(fx, 3),
            "y": round(fy, 3),
            "rot": round(rot, 2),
            "x0": round(x0, 3),
            "y0": round(y0, 3),
            "x1": round(x1, 3),
            "y1": round(y1, 3),
            "w": round(x1 - x0, 3),
            "h": round(y1 - y0, 3),
            "cx": round((x0 + x1) * 0.5, 3),
            "cy": round((y0 + y1) * 0.5, 3),
        }

    def edge_gap(self, ref_a: str, ref_b: str) -> Dict[str, Any]:
        a = self.bbox(ref_a)
        b = self.bbox(ref_b)
        dx = max(a["x0"] - b["x1"], b["x0"] - a["x1"], 0.0)
        dy = max(a["y0"] - b["y1"], b["y0"] - a["y1"], 0.0)
        same_side = (a["layer"] == b["layer"]) or a["is_tht"] or b["is_tht"]
        return {
            "ref_a": ref_a,
            "ref_b": ref_b,
            "dx_mm": round(dx, 3),
            "dy_mm": round(dy, 3),
            "gap_mm": round(math.hypot(dx, dy), 3),
            "overlaps": same_side and dx == 0.0 and dy == 0.0,
            "same_mechanical_plane": same_side,
        }

    def neighbors(self, ref: str, radius_mm: float = 12.0) -> List[Dict[str, Any]]:
        out = []
        for other in self.refs():
            if other == ref:
                continue
            g = self.edge_gap(ref, other)
            if g["gap_mm"] <= radius_mm:
                out.append(g)
        out.sort(key=lambda item: item["gap_mm"])
        return out

    def pad_pos(self, ref: str, pad_num: str) -> Dict[str, Any]:
        fp = self.doc.find_footprint(ref)
        if fp is None:
            raise KeyError(f"Footprint {ref!r} not found")
        at = _find_child(fp, "at")
        fx, fy = (_f(at[1]), _f(at[2])) if (at and len(at) >= 3) else (0.0, 0.0)
        rot = _f(at[3], 0.0) if (at and len(at) >= 4) else 0.0
        for pad in _find_children(fp, "pad"):
            if len(pad) >= 2 and str(pad[1]) == str(pad_num):
                pat = _find_child(pad, "at")
                lx, ly = (_f(pat[1]), _f(pat[2])) if (pat and len(pat) >= 3) else (0.0, 0.0)
                wx, wy = local_to_world(fx, fy, rot, lx, ly)
                _, net_name = self.doc._resolve_pad_net(pad)
                return {"ref": ref, "pad": str(pad_num), "x": round(wx, 3), "y": round(wy, 3), "net": net_name}
        raise KeyError(f"Pad {ref}.{pad_num} not found")

    # ── Placement, Relative Geometry & Grid Alignment ──────────────────────────────────

    def set_pos(self, ref: str, x: float, y: float, rot: Optional[float] = None, grid: float = 0.25) -> Dict[str, Any]:
        gx, gy = _snap(x, grid), _snap(y, grid)
        self.doc.move(ref, gx, gy, rot)
        return self.bbox(ref)

    def move_by(self, ref: str, dx: float, dy: float, d_rot: float = 0.0, grid: float = 0.25) -> Dict[str, Any]:
        cur = self.bbox(ref)
        new_rot = (cur["rot"] + d_rot) % 360.0 if abs(d_rot) > 1e-4 else cur["rot"]
        return self.set_pos(ref, cur["x"] + dx, cur["y"] + dy, new_rot, grid=grid)

    def flip_side(self, ref: str) -> str:
        b = self.bbox(ref)
        if b["is_tht"]:
            raise ValueError(f"Cannot flip through-hole footprint {ref!r} cleanly to B.Cu")
        return self.doc.flip(ref)

    def place_relative(
        self,
        ref: str,
        anchor_ref: str,
        side: str = "right",
        gap_mm: float = 1.2,
        align: str = "center",
        grid: float = 0.5,
    ) -> Dict[str, Any]:
        """Places `ref` adjacent to `anchor_ref`'s exact outer edge with clean gap & axis alignment."""
        anc = self.bbox(anchor_ref)
        cur = self.bbox(ref)
        off_x = cur["cx"] - cur["x"]
        off_y = cur["cy"] - cur["y"]
        s = side.lower().strip()
        a = align.lower().strip()
        if s == "right":
            tcx = anc["x1"] + gap_mm + cur["w"] * 0.5
            tcy = anc["y0"] + cur["h"] * 0.5 if a == "min" else (anc["y1"] - cur["h"] * 0.5 if a == "max" else anc["cy"])
        elif s == "left":
            tcx = anc["x0"] - gap_mm - cur["w"] * 0.5
            tcy = anc["y0"] + cur["h"] * 0.5 if a == "min" else (anc["y1"] - cur["h"] * 0.5 if a == "max" else anc["cy"])
        elif s == "top":
            tcy = anc["y0"] - gap_mm - cur["h"] * 0.5
            tcx = anc["x0"] + cur["w"] * 0.5 if a == "min" else (anc["x1"] - cur["w"] * 0.5 if a == "max" else anc["cx"])
        elif s == "bottom":
            tcy = anc["y1"] + gap_mm + cur["h"] * 0.5
            tcx = anc["x0"] + cur["w"] * 0.5 if a == "min" else (anc["x1"] - cur["w"] * 0.5 if a == "max" else anc["cx"])
        else:
            raise ValueError(f"Unsupported relative side {side!r}; use left/right/top/bottom")
        return self.set_pos(ref, tcx - off_x, tcy - off_y, cur["rot"], grid=grid)

    def align(
        self,
        refs: Sequence[str],
        mode: str = "horizontal",
        spacing_mm: Optional[float] = None,
        grid: float = 0.5,
    ) -> List[Dict[str, Any]]:
        boxes = [self.bbox(r) for r in refs]
        if len(boxes) < 2:
            return boxes
        m = mode.lower().strip()
        out = []
        if m == "horizontal":
            target_cy = _snap(sum(b["cy"] for b in boxes) / len(boxes), grid)
            for b in boxes:
                dy = target_cy - b["cy"]
                out.append(self.move_by(b["ref"], 0.0, dy, grid=grid))
        elif m == "vertical":
            target_cx = _snap(sum(b["cx"] for b in boxes) / len(boxes), grid)
            for b in boxes:
                dx = target_cx - b["cx"]
                out.append(self.move_by(b["ref"], dx, 0.0, grid=grid))
        elif m in ("left", "right", "top", "bottom"):
            target = (
                min(b["x0"] for b in boxes) if m == "left"
                else max(b["x1"] for b in boxes) if m == "right"
                else min(b["y0"] for b in boxes) if m == "top"
                else max(b["y1"] for b in boxes)
            )
            for b in boxes:
                dx = (target - b["x0"]) if m == "left" else ((target - b["x1"]) if m == "right" else 0.0)
                dy = (target - b["y0"]) if m == "top" else ((target - b["y1"]) if m == "bottom" else 0.0)
                out.append(self.move_by(b["ref"], dx, dy, grid=grid))
        elif m in ("distribute_x", "distribute_y"):
            axis = "cx" if m == "distribute_x" else "cy"
            ordered = sorted(boxes, key=lambda b: b[axis])
            step = spacing_mm if spacing_mm is not None else (
                (ordered[-1][axis] - ordered[0][axis]) / max(1, len(ordered) - 1)
            )
            start_v = ordered[0][axis]
            for idx, b in enumerate(ordered):
                t = _snap(start_v + idx * step, grid)
                dx = (t - b["cx"]) if axis == "cx" else 0.0
                dy = (t - b["cy"]) if axis == "cy" else 0.0
                out.append(self.move_by(b["ref"], dx, dy, grid=grid))
        else:
            raise ValueError(f"Unknown align mode {mode!r}")
        return out

    def shrink_outline(self, margin_mm: float = 1.5) -> Dict[str, Any]:
        """Contracts Edge.Cuts rectangle tightly around all placed footprints + margin."""
        boxes = [self.bbox(r) for r in self.refs()]
        if not boxes:
            return {"changed": False}
        old = self.board_bounds()
        nx0 = round(min(b["x0"] for b in boxes) - margin_mm, 2)
        ny0 = round(min(b["y0"] for b in boxes) - margin_mm, 2)
        nx1 = round(max(b["x1"] for b in boxes) + margin_mm, 2)
        ny1 = round(max(b["y1"] for b in boxes) + margin_mm, 2)
        replaced = False
        for tag in ("gr_rect",):
            for g in _find_children(self.doc.root, tag):
                lay = _find_child(g, "layer")
                if lay and len(lay) >= 2 and str(lay[1]) == "Edge.Cuts":
                    st, en = _find_child(g, "start"), _find_child(g, "end")
                    if st and en:
                        st[:] = ["start", _r3(nx0), _r3(ny0)]
                        en[:] = ["end", _r3(nx1), _r3(ny1)]
                        replaced = True
        return {"changed": replaced, "old": old, "new": {"x0": nx0, "y0": ny0, "x1": nx1, "y1": ny1, "w": round(nx1 - nx0, 2), "h": round(ny1 - ny0, 2)}}

    # ── Copper Traces, Widths, Lengths & Meander Tuning ────────────────────────────────

    def segments(self, net: Optional[str] = None, layer: Optional[str] = None) -> List[Dict[str, Any]]:
        out = []
        for s in _find_children(self.doc.root, "segment"):
            st, en = _find_child(s, "start"), _find_child(s, "end")
            lw, ly, nn = _find_child(s, "width"), _find_child(s, "layer"), _find_child(s, "net")
            uid_n = _find_child(s, "uuid")
            if not (st and en and len(st) >= 3 and len(en) >= 3):
                continue
            nid = int(_f(nn[1], 0)) if (nn and len(nn) >= 2 and str(nn[1]).isdigit()) else 0
            nname = self.doc._net_id_to_name.get(nid, str(nn[1]) if (nn and len(nn) >= 2) else "")
            lname = str(ly[1]) if (ly and len(ly) >= 2) else "F.Cu"
            if net and nname.lower() != net.lower():
                continue
            if layer and lname.lower() != layer.lower():
                continue
            x1, y1, x2, y2 = _f(st[1]), _f(st[2]), _f(en[1]), _f(en[2])
            out.append({
                "uuid": str(uid_n[1]) if (uid_n and len(uid_n) >= 2) else "",
                "net": nname,
                "layer": lname,
                "width": round(_f(lw[1], 0.2) if lw else 0.2, 4),
                "start": [round(x1, 4), round(y1, 4)],
                "end": [round(x2, 4), round(y2, 4)],
                "length_mm": round(math.hypot(x2 - x1, y2 - y1), 4),
            })
        return out

    def net_length(self, net_name: str) -> Dict[str, Any]:
        segs = self.segments(net=net_name)
        by_layer: Dict[str, float] = {}
        for s in segs:
            by_layer[s["layer"]] = round(by_layer.get(s["layer"], 0.0) + s["length_mm"], 4)
        vias = [
            v for v in _find_children(self.doc.root, "via")
            if self.doc._net_id_to_name.get(int(_f(_find_child(v, "net")[1], 0)) if _find_child(v, "net") else 0, "").lower() == net_name.lower()
        ]
        widths = [s["width"] for s in segs] or [0.0]
        return {
            "net": net_name,
            "total_length_mm": round(sum(s["length_mm"] for s in segs), 4),
            "segment_count": len(segs),
            "via_count": len(vias),
            "min_width_mm": min(widths),
            "max_width_mm": max(widths),
            "by_layer": by_layer,
        }

    def set_net_width(self, net_name: str, width_mm: float, layer: Optional[str] = None) -> int:
        changed = 0
        for s in _find_children(self.doc.root, "segment"):
            nn, ly, lw = _find_child(s, "net"), _find_child(s, "layer"), _find_child(s, "width")
            nid = int(_f(nn[1], 0)) if (nn and len(nn) >= 2 and str(nn[1]).isdigit()) else 0
            nname = self.doc._net_id_to_name.get(nid, str(nn[1]) if (nn and len(nn) >= 2) else "")
            lname = str(ly[1]) if (ly and len(ly) >= 2) else "F.Cu"
            if nname.lower() != net_name.lower():
                continue
            if layer and lname.lower() != layer.lower():
                continue
            if lw and len(lw) >= 2:
                lw[1] = _r3(width_mm)
                changed += 1
        return changed

    def add_trace(self, net_name: str, points: Sequence[Tuple[float, float]], width_mm: float = 0.25, layer: str = "F.Cu") -> int:
        return self.doc.add_octilinear_route(net_name, points, width=width_mm, layer=layer)

    def add_via(self, x: float, y: float, net_name: str, size: float = 0.6, drill: float = 0.3) -> None:
        self.doc.add_via(x, y, net_name, size=size, drill=drill)

    def length_match_meander(self, net_name: str, target_length_mm: float, amplitude_mm: float = 0.8, pitch_mm: float = 0.6) -> Dict[str, Any]:
        """Replaces longest axis-aligned trace segment on `net_name` with a trombone meander to meet `target_length_mm`."""
        info = self.net_length(net_name)
        deficit = target_length_mm - info["total_length_mm"]
        if deficit <= 0.1:
            return {"tuned": False, "reason": "already_meets_target", "length_mm": info["total_length_mm"]}
        cand_node = None
        cand_len = 0.0
        for s in _find_children(self.doc.root, "segment"):
            nn, st, en = _find_child(s, "net"), _find_child(s, "start"), _find_child(s, "end")
            if not (nn and st and en):
                continue
            nid = int(_f(nn[1], 0)) if str(nn[1]).isdigit() else 0
            if self.doc._net_id_to_name.get(nid, "").lower() != net_name.lower():
                continue
            dx, dy = abs(_f(en[1]) - _f(st[1])), abs(_f(en[2]) - _f(st[2]))
            if (dx < 0.01 or dy < 0.01) and max(dx, dy) > cand_len:
                cand_len = max(dx, dy)
                cand_node = s
        if cand_node is None or cand_len < pitch_mm * 3.0:
            return {"tuned": False, "reason": "no_clear_straight_segment"}
        st, en, lw, ly = _find_child(cand_node, "start"), _find_child(cand_node, "end"), _find_child(cand_node, "width"), _find_child(cand_node, "layer")
        x1, y1, x2, y2 = _f(st[1]), _f(st[2]), _f(en[1]), _f(en[2])
        w_mm = _f(lw[1], 0.2) if lw else 0.2
        layer_s = str(ly[1]) if ly else "F.Cu"
        self.doc.root.remove(cand_node)
        bumps = max(1, int(math.ceil(deficit / max(0.2, 2.0 * amplitude_mm))))
        bumps = min(bumps, max(1, int(cand_len / max(0.4, 2.0 * pitch_mm))))
        pts: List[Tuple[float, float]] = [(x1, y1)]
        horiz = abs(y2 - y1) < 0.01
        dir_s = 1.0 if (x2 >= x1 if horiz else y2 >= y1) else -1.0
        margin = max(0.4, (cand_len - bumps * 2.0 * pitch_mm) * 0.5)
        pos = (x1 if horiz else y1) + dir_s * margin
        for k in range(bumps):
            sgn = amplitude_mm if (k % 2 == 0) else -amplitude_mm
            if horiz:
                pts.extend([(pos, y1), (pos, y1 + sgn), (pos + dir_s * pitch_mm, y1 + sgn), (pos + dir_s * pitch_mm, y1)])
            else:
                pts.extend([(x1, pos), (x1 + sgn, pos), (x1 + sgn, pos + dir_s * pitch_mm), (x1, pos + dir_s * pitch_mm)])
            pos += dir_s * 2.0 * pitch_mm
        pts.append((x2, y2))
        self.add_trace(net_name, pts, width_mm=w_mm, layer=layer_s)
        after = self.net_length(net_name)
        return {"tuned": True, "before_mm": info["total_length_mm"], "after_mm": after["total_length_mm"]}

    def set_silk(self, ref: str, x: float, y: float, rot: float = 0.0, size: float = 0.85) -> None:
        self.doc.set_silk(ref, x, y, rot=rot, size=size)

    def ascii_map(self, layer: str = "F.Cu", step_mm: float = 2.0) -> str:
        """Compact 2D spatial ASCII occupancy grid showing components (U/J/R), THT (T), and tracks (*)."""
        bb = self.board_bounds()
        step = max(0.5, float(step_mm))
        cols = max(4, min(80, int(math.ceil(bb["w"] / step))))
        rows = max(4, min(48, int(math.ceil(bb["h"] / step))))
        grid = [["." for _ in range(cols)] for _ in range(rows)]
        for r in self.refs():
            b = self.bbox(r)
            if not b["is_tht"] and b["layer"] != layer:
                continue
            ch = "T" if b["is_tht"] else ("U" if r.upper().startswith("U") else ("J" if r.upper().startswith(("J", "P")) else "R"))
            c0 = max(0, int((b["x0"] - bb["x0"]) / step))
            c1 = min(cols - 1, int((b["x1"] - bb["x0"]) / step))
            r0 = max(0, int((b["y0"] - bb["y0"]) / step))
            r1 = min(rows - 1, int((b["y1"] - bb["y0"]) / step))
            for rr in range(r0, r1 + 1):
                for cc in range(c0, c1 + 1):
                    grid[rr][cc] = ch
        for seg in self.segments(layer=layer):
            steps = max(2, int(seg["length_mm"] / (step * 0.5)) + 1)
            for k in range(steps + 1):
                t = k / steps
                px = seg["start"][0] + (seg["end"][0] - seg["start"][0]) * t
                py = seg["start"][1] + (seg["end"][1] - seg["start"][1]) * t
                cc = min(cols - 1, max(0, int((px - bb["x0"]) / step)))
                rr = min(rows - 1, max(0, int((py - bb["y0"]) / step)))
                if grid[rr][cc] == ".":
                    grid[rr][cc] = "*"
        lines = [f"[{layer} {bb['w']:.1f}x{bb['h']:.1f}mm step={step}mm | .=free U=IC J=Conn R=Part T=THT *=Track]"]
        lines.extend("".join(row) for row in grid)
        return "\n".join(lines)
