# Production KiCad PCB Empirical Feature Profile (10 Industrial Open-Source Boards)

Extracted directly via `scripts/extract_production_pcb_features.py` from real shipping open-source hardware designs:
- **FPGA / High-Speed Digital**: `Glasgow RevC3` (4L, 234 parts, 80×49mm)
- **RF / SDR**: `HackRF One` (4L, 435 parts, 120×75mm)
- **Flight Controller + BMS**: `SimpleFlightController` (STM32F722 + IMU + USB-C + BQ25883, 2L, 79 parts, 40×46mm)
- **High-Power Buck / Charger**: `STM32G474 Power Charger` (2L, 146 parts, 177×91.6mm), `LibreSolar MPPT-2420-HC` (2L, 140 parts, 100×100mm)
- **Industrial IoT / Ethernet / PoE**: `Olimex ESP32-PoE Rev M2` (4L, 128 parts, 28×80mm), `Olimex ESP32-EVB Rev L` (2L, 154 parts, 75.2×74.7mm)
- **SBC / MCU / BMS**: `Olimex RP2040-PICO-PC Rev D` (2L, 56 parts), `LibreSolar BMS Switch-N-Sense` (2L, 35 parts), `ATtiny85 Controller` (2L, 10 parts)

## 1. Empirical Distributions & Placement/Routing Laws

| Feature Category | Metric | Observed Median | Production Range (P10–P90) | Engine / Skill Target |
| :--- | :--- | :---: | :---: | :--- |
| **Alignment** | Cardinal rotation (`0°/90°/180°/270°`) | **99.8%** | 94.9% – 100.0% | `>= 98%` cardinal |
| **Alignment** | Aligned-pair same orientation (`mod 180°`) | **93.4%** | 85.7% – 100.0% | Aspect-ratio-aware uniform orientation |
| **Equal Spacing** | Pitch Coefficient of Variation in banks | **0.032 (3.2%)** | 0.000 – 0.111 | Strictly equal grid-snapped pitch (`CV < 0.05`) |
| **Spacing / Space** | SMD-to-SMD edge-to-edge courtyard gap | **0.20 mm** | 0.05 – 0.41 mm | Default `0.45 mm` (compact `0.30–0.45 mm`) |
| **Space Density** | Courtyard-to-board area packing density | **51.1%** | 42.4% – 68.2% | Target `45–65%` top-only; `> 60%` enables B.Cu |
| **Side Assignment** | Bottom-side (`B.Cu`) passive share (double-sided) | **78.7%–100%** | Glasgow `100%`, Charger `97.9%` | Keep ICs/connectors/inductors on `F.Cu`; spill `C`/`R`/`D`/`FB` to `B.Cu` |
| **Anchor Vectors** | Decoupling cap -> IC VDD/GND pad | **3.48 mm** | 0.26 mm (`B.Cu`) – 3.71 mm (`F.Cu`) | `<= 2.5 mm` same-side; `<= 1.0 mm` backside under IC |
| **Anchor Vectors** | Crystal -> MCU XTAL pad | **3.66 mm** | 3.60 – 3.71 mm | `<= 4.0 mm` symmetric loop |
| **Anchor Vectors** | Signal passive -> connected IC pad | **3.58 mm** | 2.09 – 4.36 mm | Ripple Wave 2 banked along exact IC pin edge |
| **Anchor Vectors** | Edge connector -> nearest board edge | **1.38–3.72 mm** | 0.0 (flush) – 4.45 mm | Perimeter/corner anchored facing outward |
| **Routing Topology** | Signal / Power trace widths | **0.20 / 0.60 mm** | 0.19–0.25 / 0.40–1.02 mm | Signal `0.20 mm`, Power `>= 0.50 mm` |
| **Routing Topology** | Octilinear (`0°/45°/90°`) segment share | **100.0%** | 84.8% – 100.0% | `>= 98%` octilinear |
| **Routing Topology** | Routed length / Manhattan HPWL detour ratio | **1.27×** | 1.06× – 1.48× | Ripple-layer placement minimizes detour |
| **Routing Topology** | Via density per component | **1.80 vias/part** | 0.67 – 2.01 | Keep routing lean; avoid unrequested via floods |

## 2. Side Allocation Laws Observed (`F.Cu` vs `B.Cu`)
1. **Single-sided (`F.Cu` only) is preferred whenever density <= 55–65%** (e.g., `HackRF One` 435 parts at 63.7%, `SimpleFlightController` 79 parts at 46.4%) to cut double-sided PCBA reflow costs.
2. **When double-sided is used**, primary ICs (`U*`), connectors (`J*`), high-power MOSFETs (`Q*`), and bulky inductors (`L*`) remain on **`F.Cu`**, while **`B.Cu`** receives **79%–100% low-profile SMD passives** (`C`, `R`, `D`/SOD, `FB`) directly under/behind their parent top-side ICs (cutting decoupling cap distance down to `0.26mm` on `Glasgow`).
3. **Only on ultra-narrow >85% density boards** (e.g., `ESP32-PoE` 28×80mm at 91.5%) do small secondary SOIC/SOT ICs spill onto `B.Cu`.

## 3. Hierarchical Ripple-Layer Placement Strategy
- **Wave 0 (Anchors & Perimeter):** Mounting holes, RF modules in corners, USB/power/IO connectors along matching perimeter edges, and Core MCU/SoC/FPGA centered.
- **Wave 1 (Macro Blocks):** Power regulators, drivers, sensors tiled into non-overlapping functional macro-blocks following net-flow DAG (`Power In -> Regulator -> Core MCU -> Drivers/Sensors -> Output IO`).
- **Wave 2+ (Concentric Ripple & Equal-Pitch Banks):** Group same-type and same-length passives (`0402`, `0603`, `0805`, `SOD-123`) into size-bucketed sub-rows along exact IC/LDO/MOSFET/connector pin edges with uniform aspect-aware orientation, strictly equal grid-snapped pitch (`CV < 0.05`), and rigid-bank compaction to reclaim dead whitespace.
