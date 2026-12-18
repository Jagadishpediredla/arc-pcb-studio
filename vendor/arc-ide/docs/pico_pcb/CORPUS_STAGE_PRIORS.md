# Empirical Production PCB Corpus Priors (47 Real Open-Source KiCad Boards)

Synthesized from ARC's 35-board empirical corpus + 12 real GitHub ESP32/RP2040/STM32 production PCBs:
- **Containment**: 100% of production boards keep EVERY footprint strictly inside `Edge.Cuts` (`out_of_board_count == 0`).
- **Orientation**: 96–100% cardinal rotations (`0° / 90° / 180° / 270°`) snapped to a `0.5mm` grid.
- **Perimeter Anchors**: Connectors (`USB-C`, headers, jacks) sit `1.4–4.8mm` from board edges facing outward; RF/ESP32 modules sit `1.4–2.15mm` (median `1.85mm`) from top/side edge with copper-free antenna keepout.
- **Core & Proximity**: Non-RF MCUs centered; crystals `<= 4.0mm` from XTAL pins; Tier-1 `100nF` decoupling caps `<= 2.5mm` (corpus median `1.89mm`) from VDD/GND pins.
- **Double-Sided Rule**: On compact double-sided boards (`>55%` area utilization), `84.5%` of `B.Cu` parts are low-profile SMD passives (`R`/`C <= 4mm`) placed beneath top ICs; THT parts reserve both sides.
- **Routing & Vias**: Median signal width `0.25mm`, logic power `0.50mm`, high-current `>= 0.85mm`; standard via `0.60mm` pad / `0.30mm` drill (`0.45/0.20mm` on 6L BGA); 100% 45° octilinear bends.
- **Silkscreen**: Median height `1.00mm` (`0.85mm` floor), `0.15mm` stroke, `B.SilkS` auto-mirrored, 0 overlap on exposed pads.
