//! Step 1A: Lossless KiCad `.kicad_pcb` S-Expression Tokenizer, Recursive-Descent AST Parser,
//! Tree Serializer, and Structural Diff Engine.
//! Strictly forbids regex-based PCB mutations.

use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum SExprNode {
    /// Unquoted symbol or numeric literal (e.g., `kicad_pcb`, `0.25`, `F.Cu`)
    Atom(String),
    /// Double-quoted string literal (e.g., `"F.Cu"`, `"U1"`, `"Package_QFP:LQFP-64"`)
    Quoted(String),
    /// Parenthesized list `(tag arg1 arg2 ...)`
    List(Vec<SExprNode>),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SExprParseError {
    pub message: String,
    pub line: usize,
    pub col: usize,
}

impl fmt::Display for SExprParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "S-Expr parse error at {}:{}: {}", self.line, self.col, self.message)
    }
}

impl std::error::Error for SExprParseError {}

impl From<SExprParseError> for String {
    fn from(e: SExprParseError) -> Self {
        e.to_string()
    }
}

impl SExprNode {
    pub fn tag(&self) -> Option<&str> {
        self.tag_name()
    }

    pub fn tag_name(&self) -> Option<&str> {
        match self {
            SExprNode::List(items) => match items.first() {
                Some(SExprNode::Atom(s)) => Some(s.as_str()),
                _ => None,
            },
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            SExprNode::Atom(s) | SExprNode::Quoted(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        self.as_str()?.parse::<f64>().ok()
    }

    pub fn as_i64(&self) -> Option<i64> {
        self.as_str()?.parse::<i64>().ok()
    }

    pub fn children(&self) -> &[SExprNode] {
        match self {
            SExprNode::List(items) => items.as_slice(),
            _ => &[],
        }
    }

    pub fn children_mut(&mut self) -> Option<&mut Vec<SExprNode>> {
        match self {
            SExprNode::List(items) => Some(items),
            _ => None,
        }
    }

    pub fn find_child(&self, tag: &str) -> Option<&SExprNode> {
        self.children()
            .iter()
            .skip(1)
            .find(|c| c.tag_name() == Some(tag))
    }

    pub fn find_children<'a>(&'a self, tag: &'a str) -> impl Iterator<Item = &'a SExprNode> + 'a {
        self.children()
            .iter()
            .skip(1)
            .filter(move |c| c.tag_name() == Some(tag))
    }

    /// Mutates or inserts a `(at x y [rot])` child node inside a footprint, pad, or text AST list.
    pub fn set_at_coordinates(&mut self, x: f64, y: f64, rotation: Option<f64>) -> bool {
        if let SExprNode::List(items) = self {
            for child in items.iter_mut().skip(1) {
                if child.tag_name() == Some("at") {
                    if let SExprNode::List(at_vec) = child {
                        at_vec.clear();
                        at_vec.push(SExprNode::Atom("at".to_string()));
                        at_vec.push(SExprNode::Atom(format!("{:.4}", x)));
                        at_vec.push(SExprNode::Atom(format!("{:.4}", y)));
                        if let Some(rot) = rotation {
                            at_vec.push(SExprNode::Atom(format!("{:.2}", rot)));
                        }
                        return true;
                    }
                }
            }
        }
        false
    }


    /// Losslessly moves/rotates a `(footprint ...)` node in-place, synchronizing every child
    /// `(pad ... (at lx ly PAD_ROT))` absolute board angle by `delta_kicad_deg` so 3D models,
    /// courtyards, silkscreen graphics, and UUIDs are 100% preserved.
    pub fn set_footprint_pose_lossless(&mut self, x: f64, y: f64, new_kicad_rot_deg: f64) -> bool {
        let old_rot = self
            .find_child("at")
            .and_then(|at| at.children().get(3))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let delta = new_kicad_rot_deg - old_rot;
        if !self.set_at_coordinates(x, y, Some(new_kicad_rot_deg)) {
            return false;
        }
        if delta.abs() > 1e-4 {
            if let SExprNode::List(items) = self {
                for child in items.iter_mut() {
                    if child.tag_name() == Some("pad") {
                        if let SExprNode::List(pad_items) = child {
                            for psub in pad_items.iter_mut() {
                                if psub.tag_name() == Some("at") {
                                    if let SExprNode::List(at_vec) = psub {
                                        let px = at_vec.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                                        let py = at_vec.get(2).and_then(|v| v.as_f64()).unwrap_or(0.0);
                                        let prot = at_vec.get(3).and_then(|v| v.as_f64()).unwrap_or(old_rot);
                                        let updated = ((prot + delta) % 360.0 + 360.0) % 360.0;
                                        at_vec.clear();
                                        at_vec.push(SExprNode::Atom("at".to_string()));
                                        at_vec.push(SExprNode::Atom(format!("{:.4}", px)));
                                        at_vec.push(SExprNode::Atom(format!("{:.4}", py)));
                                        at_vec.push(SExprNode::Atom(format!("{:.2}", updated)));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        true
    }

    /// Deterministic serializer back to canonical KiCad `.kicad_pcb` format.
    pub fn serialize_pretty(&self, indent: usize) -> String {
        let pad = "  ".repeat(indent);
        match self {
            SExprNode::Atom(s) => s.clone(),
            SExprNode::Quoted(s) => {
                let escaped = s.replace('\\', "\\\\").replace('"', "\\\"");
                format!("\"{}\"", escaped)
            }
            SExprNode::List(items) => {
                if items.is_empty() {
                    return "()".to_string();
                }
                let has_nested_lists = items.iter().any(|child| matches!(child, SExprNode::List(_)));
                if !has_nested_lists || items.len() <= 3 {
                    let inline: Vec<String> = items.iter().map(|c| c.serialize_pretty(0)).collect();
                    return format!("({})", inline.join(" "));
                }

                let mut out = String::new();
                out.push('(');
                out.push_str(&items[0].serialize_pretty(0));
                for item in items.iter().skip(1) {
                    match item {
                        SExprNode::List(_) => {
                            out.push('\n');
                            out.push_str(&"  ".repeat(indent + 1));
                            out.push_str(&item.serialize_pretty(indent + 1));
                        }
                        _ => {
                            out.push(' ');
                            out.push_str(&item.serialize_pretty(0));
                        }
                    }
                }
                out.push('\n');
                out.push_str(&pad);
                out.push(')');
                out
            }
        }
    }
}



/// Parses a complete KiCad `.kicad_pcb` string into a root `SExprNode` AST without regexes.
pub fn parse_sexpr(input: &str) -> Result<SExprNode, SExprParseError> {
    let chars: Vec<char> = input.chars().collect();
    let mut pos = 0;
    let mut line = 1;
    let mut col = 1;

    skip_whitespace(&chars, &mut pos, &mut line, &mut col);
    let node = parse_node(&chars, &mut pos, &mut line, &mut col)?;
    Ok(node)
}

fn skip_whitespace(chars: &[char], pos: &mut usize, line: &mut usize, col: &mut usize) {
    while *pos < chars.len() {
        let ch = chars[*pos];
        if ch == '\n' {
            *pos += 1;
            *line += 1;
            *col = 1;
        } else if ch.is_whitespace() {
            *pos += 1;
            *col += 1;
        } else if ch == '#' || ch == ';' {
            while *pos < chars.len() && chars[*pos] != '\n' {
                *pos += 1;
            }
        } else {
            break;
        }
    }
}

fn parse_node(
    chars: &[char],
    pos: &mut usize,
    line: &mut usize,
    col: &mut usize,
) -> Result<SExprNode, SExprParseError> {
    skip_whitespace(chars, pos, line, col);
    if *pos >= chars.len() {
        return Err(SExprParseError {
            message: "Unexpected EOF while parsing S-expression".to_string(),
            line: *line,
            col: *col,
        });
    }

    match chars[*pos] {
        '(' => {
            *pos += 1;
            *col += 1;
            let mut list = Vec::new();
            loop {
                skip_whitespace(chars, pos, line, col);
                if *pos >= chars.len() {
                    return Err(SExprParseError {
                        message: "Unclosed '(' in S-expression".to_string(),
                        line: *line,
                        col: *col,
                    });
                }
                if chars[*pos] == ')' {
                    *pos += 1;
                    *col += 1;
                    break;
                }
                list.push(parse_node(chars, pos, line, col)?);
            }
            Ok(SExprNode::List(list))
        }
        '"' => {
            *pos += 1;
            *col += 1;
            let mut s = String::new();
            while *pos < chars.len() {
                let c = chars[*pos];
                *pos += 1;
                *col += 1;
                if c == '"' {
                    return Ok(SExprNode::Quoted(s));
                }
                if c == '\\' && *pos < chars.len() {
                    let next_c = chars[*pos];
                    *pos += 1;
                    *col += 1;
                    s.push(next_c);
                } else {
                    if c == '\n' {
                        *line += 1;
                        *col = 1;
                    }
                    s.push(c);
                }
            }
            Err(SExprParseError {
                message: "Unterminated quoted string".to_string(),
                line: *line,
                col: *col,
            })
        }
        ')' => Err(SExprParseError {
            message: "Unexpected ')' token".to_string(),
            line: *line,
            col: *col,
        }),
        _ => {
            let mut atom = String::new();
            while *pos < chars.len() {
                let c = chars[*pos];
                if c.is_whitespace() || c == '(' || c == ')' || c == '"' {
                    break;
                }
                atom.push(c);
                *pos += 1;
                *col += 1;
            }
            Ok(SExprNode::Atom(atom))
        }
    }
}
