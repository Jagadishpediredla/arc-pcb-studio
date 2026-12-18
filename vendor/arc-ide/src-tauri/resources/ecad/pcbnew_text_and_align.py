"""Modular KiCad pcbnew helpers for arbitrary-layer text/graphics, alignment, nudging, and layer inspection."""

LAYER_ALIASES = {
    "f.cu": "F.Cu",
    "b.cu": "B.Cu",
    "in1.cu": "In1.Cu",
    "in2.cu": "In2.Cu",
    "in3.cu": "In3.Cu",
    "in4.cu": "In4.Cu",
    "f.mask": "F.Mask",
    "b.mask": "B.Mask",
    "f.silks": "F.Silkscreen",
    "f.silkscreen": "F.Silkscreen",
    "b.silks": "B.Silkscreen",
    "b.silkscreen": "B.Silkscreen",
    "f.paste": "F.Paste",
    "b.paste": "B.Paste",
    "f.fab": "F.Fab",
    "b.fab": "B.Fab",
    "f.crtyd": "F.Courtyard",
    "f.courtyard": "F.Courtyard",
    "b.crtyd": "B.Courtyard",
    "b.courtyard": "B.Courtyard",
    "dwgs.user": "User.Drawings",
    "user.drawings": "User.Drawings",
    "cmts.user": "User.Comments",
    "user.comments": "User.Comments",
    "eco1.user": "User.Eco1",
    "user.eco1": "User.Eco1",
    "eco2.user": "User.Eco2",
    "user.eco2": "User.Eco2",
    "edge.cuts": "Edge.Cuts",
}


def resolve_layer(board, pcbnew_mod, raw_layer):
    name = str(raw_layer or "F.Silkscreen").strip()
    low = name.lower()
    if low == "bottom":
        name = "B.Silkscreen"
    elif low == "top":
        name = "F.Silkscreen"
    else:
        name = LAYER_ALIASES.get(low, name)

    lid = board.GetLayerID(name)
    if lid == pcbnew_mod.UNDEFINED_LAYER:
        alt = name.replace("Silkscreen", "SilkS").replace("Courtyard", "CrtYd")
        lid = board.GetLayerID(alt)
        if lid != pcbnew_mod.UNDEFINED_LAYER:
            name = alt
    if lid == pcbnew_mod.UNDEFINED_LAYER:
        raise ValueError(f"Unsupported or unknown KiCad layer '{raw_layer}'")
    canonical = board.GetLayerName(lid) or name
    is_bottom = canonical.startswith("B.")
    return lid, canonical, is_bottom


def collect_copper_obstacles_for_layer(board, target_lid):
    scale = 1_000_000.0
    obs = []
    for fp in board.GetFootprints():
        for pad in fp.Pads():
            if pad.IsOnLayer(target_lid):
                bb = pad.GetBoundingBox()
                obs.append((
                    bb.GetLeft() / scale - 0.30,
                    bb.GetTop() / scale - 0.30,
                    bb.GetRight() / scale + 0.30,
                    bb.GetBottom() / scale + 0.30,
                ))
    for tr in board.GetTracks():
        if tr.IsOnLayer(target_lid):
            bb = tr.GetBoundingBox()
            obs.append((
                bb.GetLeft() / scale - 0.25,
                bb.GetTop() / scale - 0.25,
                bb.GetRight() / scale + 0.25,
                bb.GetBottom() / scale + 0.25,
            ))
    return obs


def add_board_text_items(board, pcbnew_mod, params, collect_silk_obstacles, choose_free_board_label_pos):
    scale = 1_000_000
    edge_bbox = board.GetBoardEdgesBoundingBox()
    bx1 = (edge_bbox.GetLeft() / scale) if edge_bbox.GetWidth() > 0 else 0.0
    by1 = (edge_bbox.GetTop() / scale) if edge_bbox.GetHeight() > 0 else 0.0
    bx2 = (edge_bbox.GetRight() / scale) if edge_bbox.GetWidth() > 0 else 60.0
    by2 = (edge_bbox.GetBottom() / scale) if edge_bbox.GetHeight() > 0 else 40.0
    board_bounds = (bx1, by1, bx2, by2)

    default_layer = str(params.get("layer", "F.SilkS"))
    items = params.get("labels")
    if not isinstance(items, list) or len(items) == 0:
        single_text = params.get("text") or params.get("title")
        if single_text is not None:
            items = [{
                "text": str(single_text),
                "x_mm": params.get("x_mm", (bx1 + bx2) * 0.5),
                "y_mm": params.get("y_mm", by1 + 2.5),
                "layer": default_layer,
                "height_mm": params.get("height_mm", 1.2),
                "thickness_mm": params.get("thickness_mm", 0.18),
                "rotation_deg": params.get("rotation_deg", 0.0),
                "mirrored": params.get("mirrored"),
                "knockout": params.get("knockout", False),
                "exact_position": params.get("exact_position", False),
            }]
        else:
            items = [
                {"text": str(params.get("title") or "ARC HARDWARE").strip(), "x_mm": (bx1 + bx2) * 0.5, "y_mm": by1 + 2.5, "height_mm": 1.2, "thickness_mm": 0.18, "layer": default_layer},
                {"text": str(params.get("rev") or params.get("revision") or "Rev 1.0").strip(), "x_mm": (bx1 + bx2) * 0.5, "y_mm": by2 - 2.5, "height_mm": 0.9, "thickness_mm": 0.15, "layer": default_layer},
            ]

    silk_obs = collect_silk_obstacles(board, pcbnew_mod)
    copper_obs_cache = {}
    placed_items = []
    for it in items:
        txt = str(it.get("text") or "").strip()
        if not txt:
            continue
        lid, canonical_layer, is_bottom = resolve_layer(board, pcbnew_mod, it.get("layer") or default_layer)
        pref_x = float(it.get("x_mm", (bx1 + bx2) * 0.5))
        pref_y = float(it.get("y_mm", by1 + 2.5))
        h = max(0.65 if canonical_layer.endswith(".Cu") or canonical_layer.endswith(".Mask") else 0.85, float(it.get("height_mm", 1.1)))
        th = max(0.14, float(it.get("thickness_mm", 0.18 if canonical_layer.endswith(".Cu") else 0.16)))
        rot = float(it.get("rotation_deg", 0.0))
        mirrored = bool(it["mirrored"]) if it.get("mirrored") is not None else is_bottom
        knockout = bool(it.get("knockout", False))

        if canonical_layer.endswith(".Cu"):
            obs = copper_obs_cache.setdefault(canonical_layer, collect_copper_obstacles_for_layer(board, lid))
        elif "Silk" in canonical_layer:
            obs = silk_obs.get("B.SilkS" if is_bottom else "F.SilkS", [])
        else:
            obs = collect_copper_obstacles_for_layer(board, lid) if canonical_layer.endswith(".Mask") else []

        if bool(it.get("exact_position", False)):
            x, y = pref_x, pref_y
        else:
            x, y, _ = choose_free_board_label_pos(txt, pref_x, pref_y, h, obs, board_bounds)
            tw = max(1.5, len(txt) * h * 0.72)
            obs.append((x - tw * 0.5, y - h * 0.6, x + tw * 0.5, y + h * 0.6))

        t = pcbnew_mod.PCB_TEXT(board)
        t.SetText(txt)
        t.SetLayer(lid)
        t.SetPosition(pcbnew_mod.VECTOR2I(int(x * scale), int(y * scale)))
        t.SetTextSize(pcbnew_mod.VECTOR2I(int(h * scale), int(h * scale)))
        t.SetTextThickness(int(th * scale))
        t.SetMirrored(mirrored)
        if abs(rot) > 1e-4 and hasattr(t, "SetTextAngleDegrees"):
            t.SetTextAngleDegrees(rot)
        if knockout and hasattr(t, "SetIsKnockout"):
            t.SetIsKnockout(True)
        board.Add(t)
        placed_items.append({
            "text": txt,
            "layer": canonical_layer,
            "x_mm": round(x, 3),
            "y_mm": round(y, 3),
            "height_mm": h,
            "mirrored": mirrored,
            "knockout": knockout,
        })
    return placed_items


def edit_board_text_items(board, pcbnew_mod, params):
    scale = 1_000_000
    match_text = str(params.get("match_text") or params.get("old_text") or "").strip()
    target_layer = params.get("match_layer") or params.get("layer")
    target_lid = resolve_layer(board, pcbnew_mod, target_layer)[0] if target_layer else None
    updated = []
    for dwg in list(board.GetDrawings()):
        if not isinstance(dwg, pcbnew_mod.PCB_TEXT) and dwg.GetClass() != "PCB_TEXT":
            continue
        cur_txt = dwg.GetText()
        if match_text and cur_txt != match_text:
            continue
        if target_lid is not None and dwg.GetLayer() != target_lid and not params.get("new_layer"):
            continue
        if params.get("new_text") is not None or params.get("text") is not None:
            dwg.SetText(str(params.get("new_text") if params.get("new_text") is not None else params.get("text")))
        if params.get("x_mm") is not None or params.get("y_mm") is not None:
            pos = dwg.GetPosition()
            nx = float(params["x_mm"]) * scale if params.get("x_mm") is not None else pos.x
            ny = float(params["y_mm"]) * scale if params.get("y_mm") is not None else pos.y
            dwg.SetPosition(pcbnew_mod.VECTOR2I(int(nx), int(ny)))
        if params.get("new_layer"):
            nlid, _nc, is_bot = resolve_layer(board, pcbnew_mod, params["new_layer"])
            dwg.SetLayer(nlid)
            if params.get("mirrored") is None:
                dwg.SetMirrored(is_bot)
        if params.get("height_mm") is not None:
            h = float(params["height_mm"])
            dwg.SetTextSize(pcbnew_mod.VECTOR2I(int(h * scale), int(h * scale)))
        if params.get("thickness_mm") is not None:
            dwg.SetTextThickness(int(float(params["thickness_mm"]) * scale))
        if params.get("rotation_deg") is not None and hasattr(dwg, "SetTextAngleDegrees"):
            dwg.SetTextAngleDegrees(float(params["rotation_deg"]))
        if params.get("mirrored") is not None:
            dwg.SetMirrored(bool(params["mirrored"]))
        if params.get("knockout") is not None and hasattr(dwg, "SetIsKnockout"):
            dwg.SetIsKnockout(bool(params["knockout"]))
        p = dwg.GetPosition()
        updated.append({
            "text": dwg.GetText(),
            "layer": board.GetLayerName(dwg.GetLayer()),
            "x_mm": round(p.x / scale, 3),
            "y_mm": round(p.y / scale, 3),
        })
        if match_text:
            break
    return updated


def delete_board_text_items(board, pcbnew_mod, params):
    match_text = str(params.get("match_text") or params.get("text") or "").strip()
    layer = params.get("layer")
    target_lid = resolve_layer(board, pcbnew_mod, layer)[0] if layer else None
    removed = 0
    for dwg in list(board.GetDrawings()):
        if not isinstance(dwg, pcbnew_mod.PCB_TEXT) and dwg.GetClass() != "PCB_TEXT":
            continue
        if match_text and dwg.GetText() != match_text:
            continue
        if target_lid is not None and dwg.GetLayer() != target_lid:
            continue
        board.Delete(dwg)
        removed += 1
    return removed


def inspect_layer_items(board, pcbnew_mod, params):
    scale = 1_000_000.0
    layer_filter = params.get("layer")
    target_lid = resolve_layer(board, pcbnew_mod, layer_filter)[0] if layer_filter else None
    texts = []
    shapes = []
    for dwg in board.GetDrawings():
        lid = dwg.GetLayer()
        if target_lid is not None and lid != target_lid:
            continue
        lname = board.GetLayerName(lid)
        if isinstance(dwg, pcbnew_mod.PCB_TEXT) or dwg.GetClass() == "PCB_TEXT":
            p = dwg.GetPosition()
            sz = dwg.GetTextSize()
            texts.append({
                "text": dwg.GetText(),
                "layer": lname,
                "x_mm": round(p.x / scale, 3),
                "y_mm": round(p.y / scale, 3),
                "height_mm": round(sz.y / scale, 3),
                "mirrored": bool(dwg.IsMirrored()),
            })
        else:
            bb = dwg.GetBoundingBox()
            shapes.append({
                "type": dwg.GetClass(),
                "layer": lname,
                "bbox_mm": [round(bb.GetLeft() / scale, 3), round(bb.GetTop() / scale, 3), round(bb.GetRight() / scale, 3), round(bb.GetBottom() / scale, 3)],
            })
    return {
        "layer_filter": board.GetLayerName(target_lid) if target_lid is not None else "ALL",
        "texts": texts[:200],
        "shapes_count": len(shapes),
        "shapes_sample": shapes[:60],
    }


def nudge_or_flip_footprint(board, pcbnew_mod, params, audit_courtyards_fn):
    scale = 1_000_000
    ref = str(params.get("reference") or params.get("ref") or "").strip()
    if not ref:
        raise ValueError("nudge_footprint/flip_footprint requires 'ref' or 'reference'")
    fp = board.FindFootprintByReference(ref)
    if fp is None:
        raise ValueError(f"Footprint {ref} not found on board")
    pos = fp.GetPosition()
    x = float(params["x_mm"]) if params.get("x_mm") is not None else (pos.x / scale + float(params.get("dx_mm", 0.0)))
    y = float(params["y_mm"]) if params.get("y_mm") is not None else (pos.y / scale + float(params.get("dy_mm", 0.0)))
    new_pos = pcbnew_mod.VECTOR2I(int(x * scale), int(y * scale))
    if params.get("flip_side") is True or params.get("flip") is True:
        fp.Flip(new_pos, False)
    elif params.get("layer") is not None:
        want_bot = str(params["layer"]).strip().lower() in ("b.cu", "bottom")
        if want_bot != fp.IsFlipped():
            fp.Flip(new_pos, False)
    fp.SetPosition(new_pos)
    if params.get("rotation_deg") is not None:
        fp.SetOrientationDegrees(float(params["rotation_deg"]))
    elif params.get("delta_rot_deg") is not None:
        fp.SetOrientationDegrees(fp.GetOrientationDegrees() + float(params["delta_rot_deg"]))
    audit = audit_courtyards_fn(board, pcbnew_mod, min_clr_mm=0.25)
    return {
        "ref": ref,
        "x_mm": round(x, 3),
        "y_mm": round(y, 3),
        "rotation_deg": fp.GetOrientationDegrees(),
        "layer": "B.Cu" if fp.IsFlipped() else "F.Cu",
        "out_of_board_count": audit["out_of_board_count"],
        "overlap_count": audit["overlap_count"],
    }


def align_footprints(board, pcbnew_mod, params, audit_courtyards_fn):
    scale = 1_000_000
    refs = [str(r).strip() for r in (params.get("refs") or []) if str(r).strip()]
    if len(refs) < 2:
        raise ValueError("align_footprints requires at least 2 refs in params.refs")
    mode = str(params.get("mode", "row")).strip().lower()
    fps = []
    for r in refs:
        fp = board.FindFootprintByReference(r)
        if fp is None:
            raise ValueError(f"Footprint {r} not found")
        fps.append(fp)

    xs = [fp.GetPosition().x / scale for fp in fps]
    ys = [fp.GetPosition().y / scale for fp in fps]
    spacing = float(params.get("spacing_mm", 4.0))
    cols = max(1, int(params.get("cols", 4)))
    anchor_x = float(params["align_x_mm"]) if params.get("align_x_mm") is not None else (sum(xs) / len(xs))
    anchor_y = float(params["align_y_mm"]) if params.get("align_y_mm") is not None else (sum(ys) / len(ys))
    start_x = float(params["start_x_mm"]) if params.get("start_x_mm") is not None else min(xs)
    start_y = float(params["start_y_mm"]) if params.get("start_y_mm") is not None else min(ys)

    moved = []
    for idx, fp in enumerate(fps):
        cur_x = fp.GetPosition().x / scale
        cur_y = fp.GetPosition().y / scale
        if mode in ("row", "horizontal", "distribute_x"):
            nx = start_x + idx * spacing
            ny = anchor_y
        elif mode in ("column", "col", "vertical", "distribute_y"):
            nx = anchor_x
            ny = start_y + idx * spacing
        elif mode == "grid":
            nx = start_x + (idx % cols) * spacing
            ny = start_y + (idx // cols) * spacing
        elif mode == "match_y":
            nx, ny = cur_x, anchor_y
        elif mode == "match_x":
            nx, ny = anchor_x, cur_y
        else:
            nx, ny = start_x + idx * spacing, anchor_y
        npos = pcbnew_mod.VECTOR2I(int(nx * scale), int(ny * scale))
        if params.get("layer") is not None:
            want_bot = str(params["layer"]).strip().lower() in ("b.cu", "bottom")
            if want_bot != fp.IsFlipped():
                fp.Flip(npos, False)
        fp.SetPosition(npos)
        if params.get("rotation_deg") is not None:
            fp.SetOrientationDegrees(float(params["rotation_deg"]))
        moved.append({
            "ref": fp.GetReference(),
            "x_mm": round(nx, 3),
            "y_mm": round(ny, 3),
            "rotation_deg": fp.GetOrientationDegrees(),
            "layer": "B.Cu" if fp.IsFlipped() else "F.Cu",
        })
    audit = audit_courtyards_fn(board, pcbnew_mod, min_clr_mm=0.25)
    return {
        "mode": mode,
        "aligned_count": len(moved),
        "footprints": moved,
        "out_of_board_count": audit["out_of_board_count"],
        "overlap_count": audit["overlap_count"],
    }
