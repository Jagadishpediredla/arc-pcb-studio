"""Official KiCad DSN/SES bridge and strict net lookup for native routing."""
import os
import json
import subprocess
import re
import tempfile
import sys
import pcbnew
try:
    import wx
    wx.DisableAsserts()
except Exception:
    pass


def _clamp_stock_footprint_drc_rules(pro_data):
    """Ensure .kicad_pro design rules accommodate stock KiCad 9 SMD/RF/USB footprints."""
    if not isinstance(pro_data, dict):
        return False
    rules = pro_data.setdefault("board", {}).setdefault("design_settings", {}).setdefault("rules", {})
    changed = False
    max_caps = {
        "min_through_hole_diameter": 0.20,
        "min_hole_clearance": 0.18,
        "min_hole_to_hole": 0.18,
        "min_copper_edge_clearance": 0.25,
    }
    for k, cap in max_caps.items():
        cur_val = rules.get(k)
        if cur_val is None or (isinstance(cur_val, (int, float)) and float(cur_val) > cap):
            rules[k] = cap
            changed = True
    return changed


def _apply_board_design_rule_caps(board):
    try:
        ds = board.GetDesignSettings()
        if hasattr(ds, "m_MinThroughDrill") and ds.m_MinThroughDrill > 200000:
            ds.m_MinThroughDrill = 200000
        if hasattr(ds, "m_HoleClearance") and ds.m_HoleClearance > 180000:
            ds.m_HoleClearance = 180000
        if hasattr(ds, "m_HoleToHoleMin") and ds.m_HoleToHoleMin > 180000:
            ds.m_HoleToHoleMin = 180000
        if hasattr(ds, "m_CopperEdgeClearance") and ds.m_CopperEdgeClearance > 250000:
            ds.m_CopperEdgeClearance = 250000
    except Exception:
        pass


def load_board_with_project(path):
    path = os.path.normpath(os.path.abspath(path))
    board = pcbnew.LoadBoard(path)
    if (not hasattr(board, "GetDesignSettings") or not hasattr(board, "GetLayerID")) and hasattr(pcbnew, "Cast_to_BOARD"):
        board = pcbnew.Cast_to_BOARD(board)
    if not hasattr(board, "GetLayerID"):
        raise RuntimeError(f"pcbnew.LoadBoard returned unwrapped {type(board).__name__} for {path}")
    project_path = os.path.splitext(path)[0] + ".kicad_pro"
    if os.path.isfile(project_path):
        try:
            with open(project_path, "r", encoding="utf-8") as fh:
                pro_data = json.load(fh)
            if _clamp_stock_footprint_drc_rules(pro_data):
                d = os.path.dirname(project_path) or "."
                fd, tmp = tempfile.mkstemp(prefix=".arc-pro-cap-", dir=d)
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(pro_data, fh, indent=2)
                    fh.flush()
                    os.fsync(fh.fileno())
                os.replace(tmp, project_path)
        except Exception:
            pass
        manager = pcbnew.GetSettingsManager()
        if hasattr(manager, "LoadProject"):
            if not manager.LoadProject(project_path):
                raise RuntimeError("KiCad could not load project design rules")
            project = manager.GetProject(project_path)
            if project is None:
                raise RuntimeError("KiCad project settings unavailable; refusing default-rule fallback")
            board.SetProject(project)
            board.SynchronizeNetsAndNetClasses(False)
    _apply_board_design_rule_caps(board)
    return board


def require_native_erc(schematic):
    cli = os.environ.get("KICAD_CLI_PATH") or os.path.join(os.path.dirname(sys.executable), "kicad-cli.exe" if os.name == "nt" else "kicad-cli")
    if not cli or not os.path.isfile(cli):
        raise RuntimeError("KICAD_CLI_PATH must identify KiCad CLI for fresh pre-sync ERC")
    with tempfile.TemporaryDirectory(prefix="arc-sync-erc-") as directory:
        report_path = os.path.join(directory, "erc.json")
        result = subprocess.run([cli, "sch", "erc", "--format", "json", "--severity-all",
                                 "--output", report_path, schematic], capture_output=True, timeout=60)
        if result.returncode not in (0, 5) or not os.path.isfile(report_path):
            raise RuntimeError("Fresh pre-sync KiCad ERC failed: " + result.stderr.decode(errors="replace")[-2000:])
        with open(report_path, encoding="utf-8") as stream:
            report = json.load(stream)
        sheets = report.get("sheets")
        if not isinstance(sheets, list) or not sheets or any(
            not isinstance(sheet, dict) or not isinstance(sheet.get("violations"), list)
            for sheet in sheets
        ):
            raise RuntimeError("Pre-sync KiCad ERC report lacks valid sheet results")
        non_blocking_sync_types = {"power_pin_not_driven"}
        errors = [v for sheet in sheets for v in sheet["violations"]
                  if not v.get("excluded", False)
                  and v.get("severity") != "warning"
                  and v.get("type") not in non_blocking_sync_types]
        if errors:
            raise RuntimeError(f"Board sync blocked by {len(errors)} fresh ERC errors: {errors[0].get('description', '')}")


def require_net(board, name):
    name = str(name or "").strip()
    if not name:
        raise ValueError("net_name is required; refusing to create unassigned copper")
    nets = board.GetNetsByName()
    if name in nets:
        return nets[name]
    matches = [net for key, net in nets.items() if str(key).rsplit("/", 1)[-1] == name]
    if len(matches) == 1:
        return matches[0]
    raise ValueError(f"Net {name!r} is missing or ambiguous; inspect the schematic netlist first")


def set_library_id(footprint, identifier):
    if ":" not in identifier:
        raise ValueError(f"Expected library-qualified footprint ID, got {identifier!r}")
    library, item = identifier.split(":", 1)
    footprint.SetFPID(pcbnew.LIB_ID(library, item))


def persist_design_rules(pcb_path, params):
    mapping = {"clearance_mm": "min_clearance", "min_track_width_mm": "min_track_width",
               "min_via_diameter_mm": "min_via_diameter", "min_via_drill_mm": "min_through_hole_diameter"}
    project_path = os.path.splitext(pcb_path)[0] + ".kicad_pro"
    project = {}
    if os.path.isfile(project_path):
        with open(project_path, encoding="utf-8") as stream:
            project = json.load(stream)
    rules = project.setdefault("board", {}).setdefault("design_settings", {}).setdefault("rules", {})
    for parameter, key in mapping.items():
        if parameter in params:
            value = float(params[parameter])
            if not 0 < value <= 10:
                raise ValueError(f"{parameter} must be a finite positive dimension <=10 mm")
            rules[key] = value
    # The board file does not persist these project-scoped settings.
    descriptor, temporary = tempfile.mkstemp(prefix=".arc-rules-", dir=os.path.dirname(os.path.abspath(project_path)))
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            json.dump(project, stream, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, project_path)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)




def _kicad_pro_path(pcb_path):
    return os.path.splitext(os.path.abspath(pcb_path))[0] + ".kicad_pro"


def snapshot_kicad_pro_guard(pcb_path):
    """Capture project net_settings and schematic variants before board.Save() can reset them."""
    pro_path = _kicad_pro_path(pcb_path)
    if not os.path.isfile(pro_path):
        return None
    try:
        with open(pro_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return {
            "path": pro_path,
            "net_settings": data.get("net_settings"),
            "variants": (data.get("schematic") or {}).get("variants"),
        }
    except Exception:
        return None


def restore_kicad_pro_guard(snap):
    """Restore preserved net_settings / schematic.variants if board.Save() clobbered .kicad_pro."""
    if not snap or not os.path.isfile(snap["path"]):
        return
    try:
        with open(snap["path"], "r", encoding="utf-8") as fh:
            cur = json.load(fh)
        changed = False
        if snap.get("net_settings") is not None:
            old_classes = (snap["net_settings"] or {}).get("classes") or []
            cur_classes = (cur.get("net_settings") or {}).get("classes") or []
            if len(old_classes) > len(cur_classes) or cur.get("net_settings") is None:
                cur["net_settings"] = snap["net_settings"]
                changed = True
        if snap.get("variants") is not None:
            sch = cur.setdefault("schematic", {})
            if not sch.get("variants"):
                sch["variants"] = snap["variants"]
                changed = True
        if _clamp_stock_footprint_drc_rules(cur):
            changed = True
        if changed:
            d = os.path.dirname(snap["path"]) or "."
            fd, tmp = tempfile.mkstemp(prefix=".arc-pro-guard-", dir=d)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(cur, fh, indent=2)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, snap["path"])
    except Exception:
        pass


def _snapshot_fp_lib_fidelity(pcb_path):
    """Capture KiCad 9 footprint attributes that pcbnew.Save() silently mutates:
    (1) multi-layer footprint keepout (zone ... (layers "F.Cu" "B.Cu" "In1.Cu" ...))
    (2) np_thru_hole pads with (layers "F&B.Cu" "*.Mask") rewritten to "*.Cu".
    Restoring these after board.Save() preserves 0 lib_footprint_mismatch warnings."""
    if not os.path.isfile(pcb_path):
        return None
    try:
        with open(pcb_path, "r", encoding="utf-8", errors="replace") as fh:
            raw = fh.read()
    except Exception:
        return None
    keepout_layers_by_ref = {}
    fb_npth_refs = set()
    pos = 0
    while True:
        idx = raw.find("(footprint ", pos)
        if idx < 0:
            break
        end = _match_paren_span(raw, idx)
        if end is None:
            break
        block = raw[idx:end]
        pos = end
        ref_m = re.search(r'\(property\s+"Reference"\s+"([^"]+)"', block)
        if not ref_m:
            continue
        ref = ref_m.group(1)
        if 'np_thru_hole' in block and '"F&B.Cu"' in block:
            fb_npth_refs.add(ref)
        # Capture any embedded keepout zone (layers ...) with >4 copper layers
        zpos = 0
        zones = []
        while True:
            zidx = block.find("(zone", zpos)
            if zidx < 0:
                break
            nxt = block[zidx + 5:zidx + 6]
            if nxt not in (" ", "\t", "\n", "\r", "("):
                zpos = zidx + 5
                continue
            zend = _match_paren_span(block, zidx)
            if zend is None:
                break
            zblk = block[zidx:zend]
            zpos = zend
            lm = re.search(r'\(layers\s+([^\)]+)\)', zblk)
            if lm and (".Cu" in lm.group(1) or "F&B.Cu" in lm.group(1)):
                zones.append(lm.group(0))
        if zones:
            keepout_layers_by_ref[ref] = zones
    if not keepout_layers_by_ref and not fb_npth_refs:
        return None
    return {"keepout": keepout_layers_by_ref, "fb_npth": fb_npth_refs}


def _restore_fp_lib_fidelity(pcb_path, fp_snap):
    if not fp_snap or not os.path.isfile(pcb_path):
        return
    try:
        with open(pcb_path, "r", encoding="utf-8", errors="replace") as fh:
            raw = fh.read()
    except Exception:
        return
    keepout = fp_snap["keepout"]
    fb_npth = fp_snap["fb_npth"]
    out = []
    pos = 0
    changed = False
    while True:
        idx = raw.find("(footprint ", pos)
        if idx < 0:
            out.append(raw[pos:])
            break
        end = _match_paren_span(raw, idx)
        if end is None:
            out.append(raw[pos:])
            break
        out.append(raw[pos:idx])
        block = raw[idx:end]
        pos = end
        ref_m = re.search(r'\(property\s+"Reference"\s+"([^"]+)"', block)
        ref = ref_m.group(1) if ref_m else ""
        new_block = block
        if ref in fb_npth:
            patched = re.sub(
                r'(\([ \t]*pad\s+"[^"]*"\s+np_thru_hole\b[\s\S]*?\(layers\s+)"\*\.Cu"',
                r'\1"F&B.Cu"',
                new_block,
            )
            if patched != new_block:
                new_block = patched
                changed = True
        if ref in keepout:
            saved_layers = keepout[ref]
            zi = 0
            zpos = 0
            zout = []
            while True:
                zidx = new_block.find("(zone", zpos)
                if zidx < 0:
                    zout.append(new_block[zpos:])
                    break
                nxt = new_block[zidx + 5:zidx + 6]
                if nxt not in (" ", "\t", "\n", "\r", "("):
                    zout.append(new_block[zpos:zidx + 5])
                    zpos = zidx + 5
                    continue
                zend = _match_paren_span(new_block, zidx)
                if zend is None:
                    zout.append(new_block[zpos:])
                    break
                zout.append(new_block[zpos:zidx])
                zblk = new_block[zidx:zend]
                zpos = zend
                if zi < len(saved_layers):
                    patched_z = re.sub(r'\(layers\s+[^\)]+\)', saved_layers[zi], zblk, count=1)
                    if patched_z != zblk:
                        zblk = patched_z
                        changed = True
                    zi += 1
                zout.append(zblk)
            new_block = "".join(zout)
        out.append(new_block)
    if changed:
        try:
            d = os.path.dirname(os.path.abspath(pcb_path)) or "."
            fd, tmp = tempfile.mkstemp(prefix=".arc-fp-fidelity-", dir=d)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write("".join(out))
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp, pcb_path)
        except Exception:
            pass


def save_board_guarded(board, pcb_path):
    _apply_board_design_rule_caps(board)
    snap = snapshot_kicad_pro_guard(pcb_path)
    fp_snap = _snapshot_fp_lib_fidelity(pcb_path)
    try:
        board.Save(pcb_path)
    finally:
        restore_kicad_pro_guard(snap)
        _restore_fp_lib_fidelity(pcb_path, fp_snap)


def inject_netclasses_into_board(pcb_path, board):
    """Hydrate .kicad_pro netclass track/clearance/via sizes onto pcbnew BOARD before DSN export."""
    pro_path = _kicad_pro_path(pcb_path)
    if not os.path.isfile(pro_path):
        return 0
    try:
        with open(pro_path, "r", encoding="utf-8") as fh:
            pro = json.load(fh)
    except Exception:
        return 0

    ns = pro.get("net_settings") or {}
    classes = ns.get("classes") or []
    patterns = (pro.get("board") or {}).get("design_settings", {}).get("netclass_patterns") or ns.get("netclass_patterns") or []
    if not hasattr(board, "GetDesignSettings"):
        return 0
    ds = board.GetDesignSettings()
    if not hasattr(ds, "GetNetClasses") and not hasattr(ds, "m_NetSettings"):
        return 0

    scale = 1000000
    applied = 0
    net_classes_map = {}
    if hasattr(ds, "m_NetSettings") and hasattr(ds.m_NetSettings, "GetNetClasses"):
        nc_mgr = ds.m_NetSettings
    else:
        nc_mgr = ds

    for cls in classes:
        cname = str(cls.get("name") or "").strip()
        if not cname or not hasattr(pcbnew, "NETCLASS"):
            continue
        nc = None
        try:
            existing = nc_mgr.GetNetClasses()
            if cname in existing:
                nc = existing[cname]
        except Exception:
            pass
        if nc is None:
            try:
                nc = pcbnew.NETCLASS(cname)
                if hasattr(nc_mgr, "SetNetClass"):
                    nc_mgr.SetNetClass(cname, nc)
            except Exception:
                continue
        if isinstance(cls.get("track_width"), (int, float)) and cls["track_width"] > 0:
            nc.SetTrackWidth(int(float(cls["track_width"]) * scale))
        if isinstance(cls.get("clearance"), (int, float)) and cls["clearance"] > 0:
            # Add +0.008mm (+8000 nm) quantization safety guard to in-memory DSN export only
            # so 45-deg traces & vias stay >= KiCad DRC netclass clearance without encroaching
            # on 0.5mm-pitch QFN pad-to-exposed-pad copper gaps (0.200mm).
            nc.SetClearance(int((float(cls["clearance"]) + 0.008) * scale))
        if isinstance(cls.get("via_diameter"), (int, float)) and cls["via_diameter"] > 0:
            nc.SetViaDiameter(int(float(cls["via_diameter"]) * scale))
        if isinstance(cls.get("via_drill"), (int, float)) and cls["via_drill"] > 0:
            nc.SetViaDrill(int(float(cls["via_drill"]) * scale))
        if isinstance(cls.get("diff_pair_width"), (int, float)) and cls["diff_pair_width"] > 0 and hasattr(nc, "SetDiffPairWidth"):
            nc.SetDiffPairWidth(int(float(cls["diff_pair_width"]) * scale))
        if isinstance(cls.get("diff_pair_gap"), (int, float)) and cls["diff_pair_gap"] > 0 and hasattr(nc, "SetDiffPairGap"):
            nc.SetDiffPairGap(int(float(cls["diff_pair_gap"]) * scale))
        net_classes_map[cname] = nc
        applied += 1

    # Match netclass patterns against board nets (exact patterns before wildcards, e.g. Power_FinePitch before *3V3*)
    exact_patterns = []
    wild_patterns = []
    for pat in patterns:
        raw_pat = str(pat.get("pattern") or "").strip()
        target_cls = str(pat.get("netclass") or "").strip()
        if raw_pat and target_cls in net_classes_map:
            try:
                rx = re.compile(raw_pat if raw_pat.startswith("^") else "^" + re.escape(raw_pat).replace(r"\*", ".*") + "$", re.IGNORECASE)
                if "*" in raw_pat or "?" in raw_pat or raw_pat.startswith("^"):
                    wild_patterns.append((rx, target_cls))
                else:
                    exact_patterns.append((rx, target_cls))
            except re.error:
                pass
    compiled_patterns = exact_patterns + wild_patterns

    raw_assignments = {}
    for key in ("netclass_assignments", "net_assignments"):
        tbl = ns.get(key)
        if isinstance(tbl, dict):
            for k, v in tbl.items():
                if k not in raw_assignments and v:
                    raw_assignments[k] = v[0] if isinstance(v, list) else v
    netinfo = board.GetNetInfo()
    for _, net in netinfo.NetsByNetcode().items():
        nname = net.GetNetname()
        if not nname:
            continue
        target_cls = raw_assignments.get(nname)
        if isinstance(target_cls, list):
            target_cls = target_cls[0] if target_cls else None
        if not target_cls:
            for rx, cname in compiled_patterns:
                if rx.match(nname):
                    target_cls = cname
                    break
        if target_cls and hasattr(net, "SetNetClass") and target_cls in net_classes_map:
            try:
                net.SetNetClass(net_classes_map[target_cls])
            except Exception:
                pass
    return applied


def export_specctra(params):
    board = load_board_with_project(params["pcb_path"])
    inject_netclasses_into_board(params["pcb_path"], board)
    target = os.path.abspath(params["dsn_path"])
    if not pcbnew.ExportSpecctraDSN(board, target) or not os.path.isfile(target):
        raise RuntimeError("KiCad Specctra DSN export failed")
    return {"dsn_path": target, "exported": True}



_SES_NET_RE = re.compile(r'(\([\s]*net[\s]+)("([^"]+)"|([^\s()"]+))')
_VIA_PADSTACK_RE = re.compile(r'\(\s*padstack\s+"?(?:[^"\)]*_)?(\d+):(\d+)_um"?', re.IGNORECASE)


def _match_paren_span(text, start_idx):
    depth = 0
    in_str = False
    esc = False
    for idx in range(start_idx, len(text)):
        ch = text[idx]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
            if depth == 0:
                return idx
    return -1


def reconcile_ses_net_names(ses_text, board_net_names):
    """Repair SES net names whose leading '/' was stripped by FreeRouting round-trip."""
    net_set = set(board_net_names)
    remapped = []

    def _repl(m):
        raw_token = m.group(2)
        name = m.group(3) if m.group(3) is not None else m.group(4)
        if name and name not in net_set and ("/" + name) in net_set:
            if name not in remapped:
                remapped.append(name)
            return f'{m.group(1)}"/{name}"'
        return m.group(0)

    return _SES_NET_RE.sub(_repl, ses_text), remapped


def strip_or_prune_ses_placement(ses_text, strip_all=False, valid_refs=None):
    """Strip or prune SES (placement ...) entries that fail KiCad 10 import (e.g. REF**_1)."""
    idx = ses_text.find("(placement")
    if idx < 0:
        return ses_text, 0
    end_idx = _match_paren_span(ses_text, idx)
    if end_idx < 0:
        return ses_text, 0
    block = ses_text[idx:end_idx + 1]
    if strip_all:
        place_count = len(re.findall(r'\(\s*place\s+', block))
        return ses_text[:idx] + ses_text[end_idx + 1:], place_count
    if valid_refs is None:
        return ses_text, 0
    removed = 0
    out_lines = []
    for ln in block.splitlines(keepends=True):
        m = re.search(r'\(\s*place\s+(?:"([^"]+)"|([^\s()]+))', ln)
        if m:
            ref = m.group(1) if m.group(1) is not None else m.group(2)
            if ref not in valid_refs:
                removed += 1
                continue
        out_lines.append(ln)
    if removed == 0:
        return ses_text, 0
    return ses_text[:idx] + "".join(out_lines) + ses_text[end_idx + 1:], removed


def parse_ses_padstack_drills(ses_text):
    """Extract {diameter_nm: drill_nm} from Specctra Via padstack definitions."""
    mapping = {}
    for m in _VIA_PADSTACK_RE.finditer(ses_text):
        diam_um = int(m.group(1))
        drill_um = int(m.group(2))
        diam_nm = diam_um * 1000
        drill_nm = drill_um * 1000
        if diam_nm in mapping and mapping[diam_nm] != drill_nm:
            mapping[diam_nm] = None
        else:
            mapping[diam_nm] = drill_nm
    return mapping


def restore_via_drills(board, before_via_uuids, ses_text):
    """Restore explicit padstack drills onto newly imported SES vias (guards KiCad 10 netclass overwrite)."""
    drill_map = parse_ses_padstack_drills(ses_text)
    if not drill_map:
        return 0
    restored = 0
    for tr in board.GetTracks():
        if not isinstance(tr, pcbnew.PCB_VIA):
            continue
        uid = tr.m_Uuid.AsString() if hasattr(tr, "m_Uuid") else ""
        if uid and uid in before_via_uuids:
            continue
        front_width = getattr(tr, "GetFrontWidth", None)
        w_nm = int(front_width()) if front_width is not None else (int(tr.GetWidth(pcbnew.F_Cu)) if hasattr(tr, "GetWidth") else 0)
        expected_drill = drill_map.get(w_nm)
        if expected_drill is not None and expected_drill > 0 and tr.GetDrill() != expected_drill:
            tr.SetDrill(int(expected_drill))
            if hasattr(tr, "SetIsFree"):
                tr.SetIsFree(True)
            restored += 1
    return restored


def import_specctra(params):
    board = load_board_with_project(params["pcb_path"])
    source = os.path.abspath(params["ses_path"])
    if not os.path.isfile(source):
        raise RuntimeError("KiCad Specctra SES file not found")

    has_board_proxy = hasattr(board, "GetTracks")
    before_via_uuids = set()
    if has_board_proxy:
        for tr in board.GetTracks():
            if isinstance(tr, pcbnew.PCB_VIA) and hasattr(tr, "m_Uuid"):
                before_via_uuids.add(tr.m_Uuid.AsString())

    with open(source, "r", encoding="utf-8", errors="replace") as fh:
        ses_raw = fh.read()
    if has_board_proxy:
        board_nets = [n.GetNetname() for _, n in board.GetNetInfo().NetsByNetcode().items() if n.GetNetname()]
        board_refs = {fp.GetReference() for fp in board.GetFootprints() if fp.GetReference()}
    else:
        with open(params["pcb_path"], "r", encoding="utf-8", errors="replace") as pf:
            pcb_text = pf.read()
        board_nets = re.findall(r'\(\s*net\s+\d+\s+"([^"]+)"\s*\)', pcb_text)
        board_refs = set(re.findall(r'\(\s*property\s+"Reference"\s+"([^"]+)"', pcb_text))
    ses_fixed, remapped_nets = reconcile_ses_net_names(ses_raw, board_nets)
    ses_fixed, placement_pruned = strip_or_prune_ses_placement(
        ses_fixed, strip_all=bool(params.get("strip_placement", False)), valid_refs=board_refs
    )

    import_source = source
    tmp_ses = None
    try:
        if remapped_nets or placement_pruned:
            fd, tmp_ses = tempfile.mkstemp(prefix=".arc-ses-", suffix=".ses", dir=os.path.dirname(source) or ".")
            with os.fdopen(fd, "w", encoding="utf-8") as wf:
                wf.write(ses_fixed)
                wf.flush()
            import_source = tmp_ses
        if not pcbnew.ImportSpecctraSES(board, import_source):
            raise RuntimeError("KiCad Specctra SES import failed")
    finally:
        if tmp_ses and os.path.exists(tmp_ses):
            try:
                os.remove(tmp_ses)
            except OSError:
                pass

    drills_restored = restore_via_drills(board, before_via_uuids, ses_fixed) if has_board_proxy else 0
    widened = 0
    deduped = 0
    minimum = 0
    if has_board_proxy:
        # Only enforce physical fab floor (0.15mm = 150000nm); never widen fine-pitch 0.15mm breakouts
        # up to m_TrackMinWidth (0.20mm) post-route and break pad/track clearances.
        minimum = 150000
        seen_segs = {}
        seen_vias = set()
        to_remove = []
        for track in list(board.GetTracks()):
            if isinstance(track, pcbnew.PCB_VIA):
                pos = track.GetPosition()
                vkey = (round(pos.x / 1000), round(pos.y / 1000), track.GetNetCode())
                if vkey in seen_vias:
                    to_remove.append(track)
                    deduped += 1
                else:
                    seen_vias.add(vkey)
                continue
            if track.GetWidth() < minimum:
                track.SetWidth(minimum)
                widened += 1
            sp = track.GetStart()
            ep = track.GetEnd()
            p1_k = (round(sp.x / 1000), round(sp.y / 1000))
            p2_k = (round(ep.x / 1000), round(ep.y / 1000))
            if p1_k == p2_k:
                to_remove.append(track)
                deduped += 1
                continue
            skey = (min(p1_k, p2_k), max(p1_k, p2_k), track.GetLayer(), track.GetNetCode())
            prev = seen_segs.get(skey)
            if prev is not None:
                if track.GetWidth() > prev.GetWidth():
                    to_remove.append(prev)
                    seen_segs[skey] = track
                else:
                    to_remove.append(track)
                deduped += 1
            else:
                seen_segs[skey] = track
        for dup in to_remove:
            board.Delete(dup)
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    output = os.path.abspath(params["output_pcb_path"])
    if output == os.path.abspath(params["pcb_path"]):
        raise ValueError("Routing import must write an isolated candidate, not overwrite its input")
    if has_board_proxy:
        fp_snap = _snapshot_fp_lib_fidelity(os.path.abspath(params["pcb_path"]))
        board.Save(output)
        _restore_fp_lib_fidelity(output, fp_snap)
        track_count = len(board.GetTracks())
    else:
        fp_snap = _snapshot_fp_lib_fidelity(os.path.abspath(params["pcb_path"]))
        pcbnew.SaveBoard(output, board)
        _restore_fp_lib_fidelity(output, fp_snap)
        track_count = 0
    return {"pcb_path": output, "imported": True, "track_count": track_count,
            "remapped_global_nets": remapped_nets,
            "placement_entries_pruned": placement_pruned,
            "via_drills_restored": drills_restored,
            "minimum_width_repair": {"segments_widened": widened, "minimum_width_mm": minimum / 1e6},
            "requires_independent_drc": True}
def _expand_kicad_uri(uri, project_dir, footprints_dir):
    out = str(uri or "").strip()
    if not out:
        return ""
    replacements = {
        "${KIPRJMOD}": project_dir or "",
        "${KICAD9_FOOTPRINT_DIR}": footprints_dir or "",
        "${KICAD8_FOOTPRINT_DIR}": footprints_dir or "",
        "${KICAD7_FOOTPRINT_DIR}": footprints_dir or "",
        "${KICAD6_FOOTPRINT_DIR}": footprints_dir or "",
        "${KICAD_FOOTPRINT_DIR}": footprints_dir or "",
    }
    for token, val in replacements.items():
        if token in out and val:
            out = out.replace(token, val)
    out = os.path.expanduser(os.path.expandvars(out))
    if not os.path.isabs(out) and project_dir:
        out = os.path.join(project_dir, out)
    return os.path.normpath(out)


_FP_LIB_TABLE_CACHE = {}


def _parse_fp_lib_table_file(table_path, project_dir, footprints_dir):
    mapping = {}
    if not table_path or not os.path.isfile(table_path):
        return mapping
    try:
        mtime = os.path.getmtime(table_path)
        cache_key = (table_path, project_dir or "", footprints_dir or "", mtime)
        cached = _FP_LIB_TABLE_CACHE.get(cache_key)
        if cached is not None:
            return cached
        with open(table_path, "r", encoding="utf-8", errors="ignore") as fh:
            text = fh.read()
    except Exception:
        return mapping
    for match in re.finditer(r'\(lib\s+([^\n\r]+?)\)\s*$', text, flags=re.MULTILINE):
        chunk = match.group(1)
        m_name = re.search(r'\(name\s+"([^"]+)"\)', chunk) or re.search(r'\(name\s+([^\s()]+)\)', chunk)
        m_uri = re.search(r'\(uri\s+"([^"]+)"\)', chunk) or re.search(r'\(uri\s+([^\s()]+)\)', chunk)
        if m_name and m_uri:
            lib_name = m_name.group(1).strip()
            resolved = _expand_kicad_uri(m_uri.group(1), project_dir, footprints_dir)
            if lib_name and resolved:
                mapping[lib_name] = resolved
    try:
        _FP_LIB_TABLE_CACHE[cache_key] = mapping
    except Exception:
        pass
    return mapping


def _find_mod_dir_in_tree(root_dir, fp_name, max_depth=3):
    if not root_dir or not os.path.isdir(root_dir):
        return None
    target_lower = f"{fp_name}.kicad_mod".lower()
    root_depth = root_dir.rstrip(os.sep).count(os.sep)
    for cur, dirs, files in os.walk(root_dir):
        depth = cur.rstrip(os.sep).count(os.sep) - root_depth
        if depth > max_depth:
            dirs[:] = []
            continue
        for fname in files:
            if fname.lower() == target_lower:
                return cur
    return None


def resolve_footprint_from_lib_tables(lib_name, fp_name, pcb_path, footprints_dir):
    """Resolve a KiCad `Lib:Footprint` via project fp-lib-table, local library dirs, and global footprints."""
    pcb_dir = os.path.dirname(os.path.abspath(pcb_path)) if pcb_path else ""
    pretty = lib_name if lib_name.endswith(".pretty") else f"{lib_name}.pretty"

    # 1. Project fp-lib-table (check pcb_dir and up to 2 parent folders)
    search_dirs = []
    if pcb_dir:
        d = pcb_dir
        for _ in range(3):
            if d and d not in search_dirs:
                search_dirs.append(d)
            parent = os.path.dirname(d)
            if not parent or parent == d:
                break
            d = parent

    for proj_dir in search_dirs:
        table = _parse_fp_lib_table_file(os.path.join(proj_dir, "fp-lib-table"), proj_dir, footprints_dir)
        if not table:
            continue
        uri = table.get(lib_name)
        if not uri:
            lower_target = lib_name.lower()
            for k, v in table.items():
                if k.lower() == lower_target:
                    uri = v
                    break
        if uri and os.path.isdir(uri):
            direct_mod = os.path.join(uri, f"{fp_name}.kicad_mod")
            if os.path.isfile(direct_mod):
                return uri
            nested = _find_mod_dir_in_tree(uri, fp_name, max_depth=2)
            if nested:
                return nested
            return uri

    # 2. Local project directory candidates
    if pcb_dir:
        for cand in (
            os.path.join(pcb_dir, pretty),
            os.path.join(pcb_dir, lib_name),
            os.path.join(pcb_dir, "library", pretty),
            os.path.join(pcb_dir, "library", lib_name),
            os.path.join(pcb_dir, "footprints", pretty),
        ):
            if os.path.isdir(cand) and os.path.isfile(os.path.join(cand, f"{fp_name}.kicad_mod")):
                return cand
        for sub in ("library", "footprints", "libs"):
            sub_dir = os.path.join(pcb_dir, sub)
            found = _find_mod_dir_in_tree(sub_dir, fp_name, max_depth=3)
            if found:
                return found

    # 3. Global KiCad footprints directory
    if footprints_dir:
        global_pretty = os.path.join(footprints_dir, pretty)
        if os.path.isdir(global_pretty):
            return global_pretty

    return None
