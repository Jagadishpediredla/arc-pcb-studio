//! Adapt existing ECAD audit models to the common validation report.
use super::sch_ast::inspect_schematic;
use super::validation::{EcadViolation, EcadViolationItem};
use crate::pcb::{
    model::{PcbBoard, PcbSemanticModel},
    sexpr::parse_sexpr,
    sexpr_linter::{lint_raw_and_semantic_pcb, lint_raw_and_semantic_pcb_with_opts},
};
use std::path::Path;

pub fn schematic_violations(path: &Path) -> Result<Vec<EcadViolation>, String> {
    // inspect_schematic already runs the electrical audit on parsed components,
    // wires and labels; its health digest is the authoritative existing API.
    let health = inspect_schematic(path)?.health;
    let mut out = Vec::new();
    for (rule, severity, messages) in [
        ("ERC-POWER-SHORT", "error", health.power_rail_shorts),
        ("ERC-ELECTRICAL-SAFETY", "error", health.safety_and_rail_errors),
        ("ERC-ELECTRICAL-WARNING", "warning", health.electrical_warnings),
    ] {
        for description in messages {
            out.push(EcadViolation {
                severity: severity.into(), rule_type: rule.into(), description,
                excluded: false, items: Vec::new(),
            });
        }
    }
    Ok(out)
}

pub fn pcb_violations(raw: &str) -> Result<Vec<EcadViolation>, String> {
    let ast = parse_sexpr(raw)?;
    let board = PcbBoard::from_ast(&ast)?;
    pcb_violations_with_board(raw, &board, true)
}

pub fn pcb_violations_with_board(
    raw: &str,
    board: &PcbSemanticModel,
    include_copper_clearance: bool,
) -> Result<Vec<EcadViolation>, String> {
    let lint = if include_copper_clearance {
        lint_raw_and_semantic_pcb(raw, board)
    } else {
        lint_raw_and_semantic_pcb_with_opts(raw, board, false)
    };
    Ok(lint.items.into_iter().filter(|item| item.severity == "error" || item.severity == "warning")
        .map(|item| EcadViolation {
            severity: item.severity,
            rule_type: item.rule_id,
            description: format!("{}: {} — Suggested fix: {}", item.title, item.message, item.suggested_sexpr_fix),
            excluded: false,
            items: vec![EcadViolationItem { description: item.current_sexpr, pos_x: item.x_mm, pos_y: item.y_mm, uuid: None }],
        }).collect())
}
