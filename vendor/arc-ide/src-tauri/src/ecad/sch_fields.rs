//! Reuse library-authored field anchors instead of placing all fields at symbol center.
use lexpr::Value;

pub fn hide_power_annotations(node: &Value) -> Value {
    let Some(items) = node.list_iter() else { return node.clone() };
    Value::list(items.map(|item| {
        let Some(mut property) = item.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) else { return item.clone() };
        if property.first().and_then(Value::as_symbol) != Some("property") ||
            !matches!(property.get(1).and_then(Value::as_str), Some("Reference" | "Value")) { return item.clone(); }
        for child in &mut property {
            let Some(mut effects) = child.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) else { continue };
            if effects.first().and_then(Value::as_symbol) == Some("effects") {
                effects.push(Value::list([Value::symbol("hide"), Value::symbol("yes")]));
                *child = Value::list(effects);
            }
        }
        Value::list(property)
    }))
}

pub fn field_position(entries: &[String], key: &str, x: f64, y: f64, angle: f64) -> (f64, f64) {
    for entry in entries.iter().rev() {
        let Ok(node) = lexpr::from_str(entry) else { continue };
        let Some(items) = node.list_iter() else { continue };
        for item in items {
            let Some(values) = item.list_iter().map(|it| it.collect::<Vec<_>>()) else { continue };
            if values.first().and_then(|v| v.as_symbol()) != Some("property") || values.get(1).and_then(|v| v.as_str()) != Some(key) { continue; }
            for child in values.iter().skip(3) {
                let Some(at) = child.list_iter().map(|it| it.collect::<Vec<_>>()) else { continue };
                if at.first().and_then(|v| v.as_symbol()) != Some("at") { continue; }
                if let (Some(px), Some(py)) = (at.get(1).and_then(|v| v.as_f64()), at.get(2).and_then(|v| v.as_f64())) {
                    let rad = angle.to_radians();
                    return (x + px * rad.cos() - py * rad.sin(), y - px * rad.sin() - py * rad.cos());
                }
            }
        }
    }
    (x + 3.81, y + if key == "Reference" { -2.54 } else { 2.54 })
}

pub fn library_justification(entries: &[String], key: &str) -> Option<Value> {
    for entry in entries.iter().rev() {
        let Ok(node) = lexpr::from_str(entry) else { continue };
        let Some(items) = node.list_iter() else { continue };
        for item in items {
            let Some(property) = item.list_iter().map(|it| it.collect::<Vec<_>>()) else { continue };
            if property.first().and_then(|v| v.as_symbol()) != Some("property") || property.get(1).and_then(|v| v.as_str()) != Some(key) { continue; }
            for child in property {
                let Some(effects) = child.list_iter() else { continue };
                for effect in effects {
                    if effect.list_iter().and_then(|mut it| it.next()).and_then(Value::as_symbol) == Some("justify") { return Some(effect.clone()); }
                }
            }
        }
    }
    None
}

pub fn apply_justification(node: &Value, entries: &[String]) -> Value {
    let Some(items) = node.list_iter() else { return node.clone() };
    Value::list(items.map(|item| {
        let Some(mut property) = item.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) else { return item.clone() };
        if property.first().and_then(Value::as_symbol) != Some("property") { return item.clone(); }
        let Some(justify) = property.get(1).and_then(Value::as_str).and_then(|key| library_justification(entries, key)) else { return item.clone() };
        for child in &mut property {
            let Some(mut effects) = child.list_iter().map(|it| it.cloned().collect::<Vec<_>>()) else { continue };
            if effects.first().and_then(Value::as_symbol) == Some("effects") {
                effects.push(justify.clone());
                *child = Value::list(effects);
            }
        }
        Value::list(property)
    }))
}
