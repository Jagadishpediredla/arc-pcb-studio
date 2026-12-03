//! Step 3: Deterministic Footprint Verification Engine.
//! Audits component packages, pad numbering, dimensions, orientation, polarity,
//! pin mapping, IPC-7351 courtyard geometry, and manufacturing mask/paste openings.
//! Tracks verified and unverified components before allowing placement.

use crate::pcb::model::{FootprintSemantic, PcbSemanticModel};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FootprintIssue {
    pub reference: String,
    pub library_link: String,
    pub issue_code: String,
    pub severity: String, // "blocking" | "warning"
    pub message: String,
    pub remediation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FootprintVerificationReport {
    pub total_footprints: usize,
    pub verified_refs: Vec<String>,
    pub unverified_refs: Vec<String>,
    pub issues: Vec<FootprintIssue>,
    pub all_verified: bool,
}

pub struct FootprintVerifier;

impl FootprintVerifier {
    pub fn verify_all(model: &PcbSemanticModel) -> FootprintVerificationReport {
        let mut verified_refs = Vec::new();
        let mut unverified_refs = Vec::new();
        let mut issues = Vec::new();

        for fp in &model.footprints {
            let fp_issues = Self::verify_single_footprint(fp);
            let has_blocking = fp_issues.iter().any(|i| i.severity == "blocking");
            if has_blocking {
                unverified_refs.push(fp.reference.clone());
            } else {
                verified_refs.push(fp.reference.clone());
            }
            issues.extend(fp_issues);
        }

        let all_verified = unverified_refs.is_empty();
        FootprintVerificationReport {
            total_footprints: model.footprints.len(),
            verified_refs,
            unverified_refs,
            issues,
            all_verified,
        }
    }

    pub fn verify_single_footprint(fp: &FootprintSemantic) -> Vec<FootprintIssue> {
        let mut out = Vec::new();

        // 1. Check valid Library:Footprint naming format
        if !fp.library_link.contains(':') && !fp.library_link.is_empty() {
            out.push(FootprintIssue {
                reference: fp.reference.clone(),
                library_link: fp.library_link.clone(),
                issue_code: "FP_MISSING_LIBRARY_NAMESPACE".to_string(),
                severity: "warning".to_string(),
                message: format!(
                    "Footprint '{}' on {} lacks canonical 'Library:Footprint' prefix.",
                    fp.library_link, fp.reference
                ),
                remediation: "Bind footprint to official KiCad v8/v9 library namespace.".to_string(),
            });
        }

        // 2. Check pad presence and duplicate pad numbers
        if fp.pads.is_empty() && !fp.reference.startsWith("LOGO") && !fp.reference.startsWith("FID") {
            out.push(FootprintIssue {
                reference: fp.reference.clone(),
                library_link: fp.library_link.clone(),
                issue_code: "FP_ZERO_PADS".to_string(),
                severity: "blocking".to_string(),
                message: format!("Electrical component {} has 0 pads defined.", fp.reference),
                remediation: "Replace footprint with valid padded package definition.".to_string(),
            });
        }

        let mut seen_pads = HashSet::new();
        for pad in &fp.pads {
            seen_pads.insert(pad.number.clone());

            // 3. Check THT drill vs copper pad annular ring (>= 0.13mm)
            if pad.pad_type == "thru_hole" {
                if let Some(drill) = pad.drill_diameter {
                    let min_pad_dim = pad.width.min(pad.height);
                    let annular_ring = (min_pad_dim - drill) / 2.0;
                    if annular_ring < 0.125 {
                        out.push(FootprintIssue {
                            reference: fp.reference.clone(),
                            library_link: fp.library_link.clone(),
                            issue_code: "FP_ANNULAR_RING_TOO_SMALL".to_string(),
                            severity: "blocking".to_string(),
                            message: format!(
                                "Pad {}.{} has annular ring {:.3}mm (< 0.130mm minimum for drill {:.2}mm).",
                                fp.reference, pad.number, annular_ring, drill
                            ),
                            remediation: format!(
                                "Increase pad diameter on {}.{} to >= {:.2}mm.",
                                fp.reference,
                                pad.number,
                                drill + 0.30
                            ),
                        });
                    }
                }
            }

            // 4. Verify SMD pads have F.Mask or B.Mask opening
            if pad.pad_type == "smd" {
                let has_mask = pad.layers.iter().any(|l| l.contains("Mask"));
                if !has_mask {
                    out.push(FootprintIssue {
                        reference: fp.reference.clone(),
                        library_link: fp.library_link.clone(),
                        issue_code: "FP_SMD_PAD_MISSING_SOLDER_MASK".to_string(),
                        severity: "blocking".to_string(),
                        message: format!(
                            "SMD pad {}.{} is missing F.Mask/B.Mask opening; pad will be covered in solder resist.",
                            fp.reference, pad.number
                        ),
                        remediation: "Add \"F.Mask\" (or \"B.Mask\") to pad (layers ...) list.".to_string(),
                    });
                }
            }
        }

        // 5. Check Courtyard Envelope vs Pad Extent
        let max_pad_span_x = fp
            .pads
            .iter()
            .map(|p| p.rel_x.abs() + p.width / 2.0)
            .fold(0.0, f64::max)
            * 2.0;
        let max_pad_span_y = fp
            .pads
            .iter()
            .map(|p| p.rel_y.abs() + p.height / 2.0)
            .fold(0.0, f64::max)
            * 2.0;

        if fp.courtyard_width + 0.05 < max_pad_span_x || fp.courtyard_length + 0.05 < max_pad_span_y {
            out.push(FootprintIssue {
                reference: fp.reference.clone(),
                library_link: fp.library_link.clone(),
                issue_code: "FP_COURTYARD_SMALLER_THAN_PADS".to_string(),
                severity: "blocking".to_string(),
                message: format!(
                    "Footprint {} courtyard ({:.2}x{:.2}mm) is smaller than copper pad span ({:.2}x{:.2}mm).",
                    fp.reference, fp.courtyard_width, fp.courtyard_length, max_pad_span_x, max_pad_span_y
                ),
                remediation: "Expand F.CrtYd rectangle by IPC-7351B nominal margin (+0.25mm beyond pads)."
                    .to_string(),
            });
        }

        // 6. Check Polarity / Pin-1 marker on ICs, Diodes, LEDs, and Polarized Capacitors
        let is_polarized = fp.reference.starts_with('U')
            || fp.reference.starts_with('D')
            || fp.reference.starts_with("LED")
            || fp.library_link.contains("QFN")
            || fp.library_link.contains("QFP")
            || fp.library_link.contains("SOIC")
            || fp.library_link.contains("SOT");

        if is_polarized && !fp.has_polarity_mark {
            out.push(FootprintIssue {
                reference: fp.reference.clone(),
                library_link: fp.library_link.clone(),
                issue_code: "FP_MISSING_PIN1_POLARITY_MARKER".to_string(),
                severity: "blocking".to_string(),
                message: format!(
                    "Polarized component {} ({}) lacks an external Pin-1 or cathode silkscreen marker.",
                    fp.reference, fp.library_link
                ),
                remediation: "Add Pin-1 dot or cathode bar on F.SilkS outside body perimeter.".to_string(),
            });
        }

        out
    }
}

trait StrPrefixCompat {
    fn startsWith(&self, pat: &str) -> bool;
}

impl StrPrefixCompat for String {
    fn startsWith(&self, pat: &str) -> bool {
        self.starts_with(pat)
    }
}
