use super::sch_ast::{publish_schematic_text, serialize_schematic_ast};
use super::sym_lib::{arg_str, head_name, list_items};
use lexpr::Value;
use serde::Deserialize;
use serde_json::{json, Value as Json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, path::Path};
use uuid::Uuid;

pub(super) async fn verify_edit(cli: &str, path: &Path, source: &str, draft: &str, allow_net_changes: bool) -> Result<(), String> {
    use std::collections::BTreeMap;
    let file = fs::canonicalize(path).map_err(|err| err.to_string())?;
    let parent = file.parent().ok_or("Missing project directory.")?;
    let candidate = tempfile::Builder::new().prefix(".arc-draft-").suffix(".kicad_sch")
        .tempfile_in(parent).map_err(|err| err.to_string())?.into_temp_path();
    let candidate_path: &Path = candidate.as_ref();
    let xml = tempfile::tempdir().map_err(|err| err.to_string())?;
    // KiCad resolves relative child sheets and symbol tables from this directory.
    // Both ERC runs use the same scratch filename and rule context.
    let mut reports = Vec::new();
    let mut partitions = Vec::new();
    for (name, data) in [("source", source), ("draft", draft)] {
        fs::write(candidate_path, data).map_err(|err| err.to_string())?;
        let report = super::validation::run_erc(cli, parent, candidate_path).await
            .map_err(|err| format!("KiCad could not validate the {name} schematic: {err}"))?;
        reports.push(report);
        if !allow_net_changes {
            let netlist = super::project::extract_netlist(cli, candidate_path, &xml.path().join(format!("{name}.xml"))).await?;
            let mut groups: Vec<_> = netlist.nets.into_iter().map(|net| {
                let mut pins: Vec<_> = net.nodes.into_iter().map(|node| (node.ref_des, node.pin)).collect();
                pins.sort_unstable();
                pins
            }).filter(|pins| !pins.is_empty()).collect();
            groups.sort_unstable();
            partitions.push(groups);
        }
    }
    if !allow_net_changes && partitions[0] != partitions[1] {
        return Err("KiCad reports changed pin connectivity. Adjust the full connected geometry in one batch. No changes saved.".into());
    }
    let fingerprint = |violation: &super::validation::EcadViolation| {
        let mut items: Vec<_> = violation.items.iter().map(|item| item.description.as_str()).collect();
        items.sort_unstable();
        (violation.rule_type.clone(), violation.description.clone(), items.join("\n"))
    };
    let mut counts = BTreeMap::new();
    for error in reports[0].violations.iter().filter(|violation| violation.severity.eq_ignore_ascii_case("error") && !violation.excluded) {
        *counts.entry(fingerprint(error)).or_insert(0usize) += 1;
    }
    for error in reports[1].violations.iter().filter(|violation| violation.severity.eq_ignore_ascii_case("error") && !violation.excluded) {
        let seen = counts.entry(fingerprint(error)).or_default();
        if *seen == 0 {
            return Err(format!("KiCad ERC rejected the draft: {}. No changes saved.", error.description));
        }
        *seen -= 1;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum SchematicEdit {
    Add { expression: String },
    Replace { uuid: String, expression: String },
    Remove { uuid: String },
}

fn digest(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}

fn node_id(node: &Value) -> Option<Uuid> {
    list_items(node)?.into_iter().find_map(|field| {
        matches!(head_name(field), Some("uuid" | "tstamp"))
            .then(|| Uuid::parse_str(arg_str(field, 1)?).ok()).flatten()
    })
}

fn editable(node: &Value) -> bool {
    matches!(head_name(node), Some("symbol" | "wire" | "junction" | "no_connect" |
        "label" | "global_label" | "hierarchical_label" | "text" | "text_box" | "rectangle" |
        "polyline" | "bus" | "bus_entry" | "sheet" | "netclass_flag"))
}

pub(super) fn candidate(source: &str, edits: &[SchematicEdit]) -> Result<String, String> {
    if edits.is_empty() || edits.len() > 40 {
        return Err("Supply 1–40 node edits in one transaction.".into());
    }
    let tree = lexpr::from_str(source).map_err(|err| format!("Input schematic cannot be parsed: {err}"))?;
    if head_name(&tree) != Some("kicad_sch") {
        return Err("Expected one KiCad schematic tree.".into());
    }
    let mut nodes: Vec<_> = tree.list_iter().ok_or("Invalid schematic root.")?.cloned().collect();
    let mut changed = HashSet::new();
    for edit in edits {
        let (target, expression) = match edit {
            SchematicEdit::Add { expression } => (None, Some(expression)),
            SchematicEdit::Replace { uuid, expression } => (Some(uuid), Some(expression)),
            SchematicEdit::Remove { uuid } => (Some(uuid), None),
        };
        let replacement = expression.map(|expression| {
            let node = lexpr::from_str(expression).map_err(|err| format!("Invalid node expression: {err}"))?;
            if !editable(&node) || node_id(&node).is_none() {
                return Err("Each expression must be one editable schematic node with a UUID.".to_string());
            }
            Ok(node)
        }).transpose()?;
        let id = match target {
            Some(uuid) => Uuid::parse_str(uuid).map_err(|_| format!("Invalid UUID: {uuid}"))?,
            None => replacement.as_ref().and_then(node_id).ok_or("Missing new node UUID.")?,
        };
        if !changed.insert(id) {
            return Err(format!("Node {id} is targeted more than once."));
        }
        let matches: Vec<_> = nodes.iter().enumerate().filter_map(|(index, node)|
            (node_id(node) == Some(id)).then_some(index)).collect();
        if target.is_none() {
            if !matches.is_empty() { return Err(format!("Node {id} already exists.")); }
            let slot = nodes.iter().position(|node| head_name(node) == Some("sheet_instances")).unwrap_or(nodes.len());
            nodes.insert(slot, replacement.ok_or("Missing new node.")?);
        } else {
            let [index] = matches.as_slice() else {
                return Err(format!("Expected exactly one node with UUID {id}."));
            };
            let existing = &nodes[*index];
            if !editable(existing) { return Err(format!("Node {id} is protected.")); }
            if let Some(node) = replacement {
                if node_id(&node) != Some(id) || head_name(&node) != head_name(existing) {
                    return Err(format!("Replacement for {id} must keep its UUID and node type."));
                }
                nodes[*index] = node;
            } else {
                nodes.remove(*index);
            }
        }
    }
    Ok(serialize_schematic_ast(&nodes))
}

pub(super) fn edit(
    file: &Path,
    mode: &str,
    edits: &[SchematicEdit],
    expected_revision: Option<&str>,
    undo_token: Option<&str>,
    reference: Option<&str>,
) -> Result<Json, String> {
    if !file.extension().and_then(|value| value.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("kicad_sch")) {
        return Err("The target must be a .kicad_sch file.".into());
    }
    let file = fs::canonicalize(file).map_err(|err| err.to_string())?;
    let source = fs::read_to_string(&file).map_err(|err| err.to_string())?;
    let before = digest(&source);
    if mode == "inspect" {
        let reference = reference.filter(|value| !value.trim().is_empty()).ok_or("Inspect requires ref.")?;
        let tree = lexpr::from_str(&source).map_err(|err| err.to_string())?;
        let nodes = tree.list_iter().ok_or("Invalid schematic root.")?;
        let matching: Vec<_> = nodes.filter(|node| {
            head_name(node) == Some("symbol") && list_items(node).unwrap_or_default().iter().any(|field| {
                head_name(field) == Some("property") && arg_str(field, 1) == Some("Reference")
                    && arg_str(field, 2).is_some_and(|found| found.eq_ignore_ascii_case(reference))
            })
        }).collect();
        let [node] = matching.as_slice() else {
            return Err(format!("Expected one symbol for '{reference}' on this sheet; found {}.", matching.len()));
        };
        return Ok(json!({"ok":true,"mode":"inspect","revision":before,
            "uuid":node_id(node).ok_or("The symbol has no UUID.")?,"expression":node.to_string()}));
    }
    let name = file.file_name().ok_or("Missing schematic file name.")?;
    let revisions = file.parent().ok_or("Missing project directory.")?.join(".arc-schematic-revisions").join(name);
    if mode == "revert" {
        let token = undo_token.ok_or("Revert requires the undo token from the apply receipt.")?;
        let (old, applied) = token.split_once('.').ok_or("Invalid undo token.")?;
        if [old, applied].iter().any(|hash| hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit())) {
            return Err("Invalid undo token.".into());
        }
        if applied != before { return Err("The schematic has changed since this edit. Revert cancelled.".into()); }
        let snapshot = fs::read_to_string(revisions.join(token)).map_err(|err| format!("Cannot read undo snapshot: {err}"))?;
        if digest(&snapshot) != old { return Err("Undo snapshot does not match the recorded revision.".into()); }
        publish_schematic_text(&file, &snapshot, Some(&source))?;
        return Ok(json!({"ok":true,"mode":"revert","revision":old}));
    }
    if !matches!(mode, "preview" | "apply") { return Err("Expected preview, apply, or revert.".into()); }
    if mode == "apply" && expected_revision != Some(before.as_str()) {
        return Err("The schematic changed after preview. Preview the edits again.".into());
    }
    let draft = candidate(&source, edits)?;
    let after = digest(&draft);
    if mode == "preview" {
        return Ok(json!({"ok":true,"mode":"preview","revision":before,"proposed_revision":after,"source":source,"draft":draft}));
    }
    let token = format!("{before}.{after}");
    fs::create_dir_all(&revisions).map_err(|err| err.to_string())?;
    publish_schematic_text(&revisions.join(&token), &source, None)?;
    publish_schematic_text(&file, &draft, Some(&source))?;
    Ok(json!({"ok":true,"mode":"apply","revision":after,"undo_token":token,"edits":edits.len()}))
}
