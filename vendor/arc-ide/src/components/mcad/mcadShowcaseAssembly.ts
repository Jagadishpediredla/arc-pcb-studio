import * as THREE from 'three';

/**
 * Creates a rounded rectangle THREE.Shape centered at (0, 0).
 */
function createRoundedRectShape(width: number, depth: number, radius: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw - 0.5, hd - 0.5);
  s.moveTo(-hw + r, -hd);
  s.lineTo(hw - r, -hd);
  s.quadraticCurveTo(hw, -hd, hw, -hd + r);
  s.lineTo(hw, hd - r);
  s.quadraticCurveTo(hw, hd, hw - r, hd);
  s.lineTo(-hw + r, hd);
  s.quadraticCurveTo(-hw, hd, -hw, hd - r);
  s.lineTo(-hw, -hd + r);
  s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  return s;
}

/**
 * Adds a rounded rectangular hole path to a Shape (used for hollow enclosure cavities & display bezels).
 */
function createRoundedRectPath(width: number, depth: number, radius: number, cx = 0, cy = 0): THREE.Path {
  const p = new THREE.Path();
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw - 0.3, hd - 0.3);
  p.moveTo(cx - hw + r, cy - hd);
  p.lineTo(cx + hw - r, cy - hd);
  p.quadraticCurveTo(cx + hw, cy - hd, cx + hw, cy - hd + r);
  p.lineTo(cx + hw, cy + hd - r);
  p.quadraticCurveTo(cx + hw, cy + hd, cx + hw - r, cy + hd);
  p.lineTo(cx - hw + r, cy + hd);
  p.quadraticCurveTo(cx - hw, cy + hd, cx - hw, cy + hd - r);
  p.lineTo(cx - hw, cy - hd + r);
  p.quadraticCurveTo(cx - hw, cy - hd, cx - hw + r, cy - hd);
  return p;
}

function createOledScreenTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, 512, 256);

  // Subtle scanline grid
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
  ctx.lineWidth = 1;
  for (let y = 24; y < 256; y += 24) {
    ctx.beginPath();
    ctx.moveTo(16, y);
    ctx.lineTo(496, y);
    ctx.stroke();
  }

  // Header bar
  ctx.fillStyle = '#38bdf8';
  ctx.font = '700 22px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('ARC NODE-S3  //  2.4GHz', 22, 38);
  ctx.fillStyle = '#10b981';
  ctx.fillText('ONLINE', 402, 38);

  // Primary telemetry readout
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 66px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('24.6°C', 22, 134);
  ctx.fillStyle = '#38bdf8';
  ctx.font = '600 32px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText('48% RH', 312, 128);

  // Waveform bar chart at bottom
  const bars = [26, 38, 46, 34, 52, 62, 48, 56, 70, 58, 44, 60, 68, 54, 48, 64];
  bars.forEach((h, idx) => {
    const x = 24 + idx * 29;
    ctx.fillStyle = idx > 11 ? '#38bdf8' : '#0284c7';
    ctx.fillRect(x, 232 - h, 20, h);
  });

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function extrudeVertical(shape: THREE.Shape, height: number, bevel = 0.7): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.4, height - bevel * 2),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 3,
    curveSegments: 16,
  });
  // Rotate so extrusion runs upward along +Y (Three.js viewport Y-up) and starts at Y = 0
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, bevel, 0);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Industrial-grade procedural showcase enclosure & populated PCB assembly.
 * Replaces primitive unfilleted boxes with beveled ExtrudeGeometry clamshells,
 * recessed OLED display bezel, knurled brass standoffs, brushed RF shield can,
 * USB-C stainless port, tactile switches, lightpipe LEDs, and grounded rubber feet.
 */
export function createIndustrialShowcaseAssembly(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'IoT_Sensor_Hub_Pro_Assembly';

  const outerW = 74;
  const outerD = 52;
  const cornerR = 6.0;
  const wall = 2.4;
  const baseH = 12.5;
  const lidH = 7.5;

  // PBR Material Palette (distinct roughness/metalness per physical material)
  const matteCharcoalMat = new THREE.MeshStandardMaterial({
    color: 0x1e2532,
    roughness: 0.56,
    metalness: 0.12,
  });
  const satinTopLidMat = new THREE.MeshStandardMaterial({
    color: 0x2c3648,
    roughness: 0.42,
    metalness: 0.22,
  });
  const anodizedTrimMat = new THREE.MeshStandardMaterial({
    color: 0x64748b,
    roughness: 0.26,
    metalness: 0.84,
  });
  const pcbEmeraldMat = new THREE.MeshStandardMaterial({
    color: 0x065f46,
    roughness: 0.36,
    metalness: 0.18,
  });
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xeab308,
    roughness: 0.22,
    metalness: 0.92,
  });
  const brushedAlumMat = new THREE.MeshStandardMaterial({
    color: 0xdbe4ee,
    roughness: 0.24,
    metalness: 0.88,
  });
  const epoxyIcMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.62,
    metalness: 0.08,
  });
  const rubberMat = new THREE.MeshStandardMaterial({
    color: 0x0b0f17,
    roughness: 0.9,
    metalness: 0.02,
  });

  // 1. Grounded Elastomer Rubber Feet (bottom-center at Y = 0)
  const footGeo = new THREE.CylinderGeometry(3.4, 3.8, 1.0, 20);
  const footOffsets: Array<[number, number]> = [
    [-28, -18], [28, -18], [-28, 18], [28, 18],
  ];
  footOffsets.forEach(([fx, fz], idx) => {
    const foot = new THREE.Mesh(footGeo, rubberMat);
    foot.name = `Rubber_Foot_${idx + 1}`;
    foot.position.set(fx, 0.5, fz);
    root.add(foot);
  });

  // 2. Bottom Chassis Shell (beveled outer floor + hollow side walls + recessed mating lip)
  const baseFloorShape = createRoundedRectShape(outerW, outerD, cornerR);
  const baseFloor = new THREE.Mesh(extrudeVertical(baseFloorShape, 2.4, 0.6), matteCharcoalMat);
  baseFloor.name = 'Bottom_Chassis_Floor';
  baseFloor.position.y = 1.0;
  root.add(baseFloor);

  const baseWallShape = createRoundedRectShape(outerW, outerD, cornerR);
  baseWallShape.holes.push(createRoundedRectPath(outerW - wall * 2, outerD - wall * 2, cornerR - wall));
  const baseWall = new THREE.Mesh(extrudeVertical(baseWallShape, baseH - 2.0, 0.4), matteCharcoalMat);
  baseWall.name = 'Bottom_Chassis_Shell';
  baseWall.position.y = 3.2;
  root.add(baseWall);

  // Precision aluminum accent seam ring at split plane
  const seamShape = createRoundedRectShape(outerW - 0.6, outerD - 0.6, cornerR - 0.2);
  seamShape.holes.push(createRoundedRectPath(outerW - wall * 1.9, outerD - wall * 1.9, cornerR - wall));
  const seamRing = new THREE.Mesh(extrudeVertical(seamShape, 1.2, 0.15), anodizedTrimMat);
  seamRing.name = 'Anodized_Mating_Lip';
  seamRing.position.y = 1.0 + baseH - 0.2;
  root.add(seamRing);

  // 3. M2.5 Knurled Brass Heat-Set Standoffs
  const standoffCoords: Array<[number, number]> = [
    [-29.5, -18.5], [29.5, -18.5], [-29.5, 18.5], [29.5, 18.5],
  ];
  const standoffGeo = new THREE.CylinderGeometry(2.6, 2.8, 4.2, 20);
  standoffCoords.forEach(([sx, sz], idx) => {
    const boss = new THREE.Mesh(standoffGeo, brassMat);
    boss.name = `Brass_Standoff_M25_${idx + 1}`;
    boss.position.set(sx, 3.4 + 2.1, sz);
    root.add(boss);
  });

  // 4. Main KiCad FR4 PCB Assembly (seated cleanly on standoffs at Y = 7.6)
  const pcbY = 7.6;
  const pcbShape = createRoundedRectShape(66.5, 44.5, 3.0);
  const pcbBoard = new THREE.Mesh(extrudeVertical(pcbShape, 1.6, 0.1), pcbEmeraldMat);
  pcbBoard.name = 'Main_PCB_FR4_Board';
  pcbBoard.position.y = pcbY;
  root.add(pcbBoard);

  // ESP32-S3 Wireless RF Metal Shield Can
  const rfShield = new THREE.Mesh(new THREE.BoxGeometry(16, 3.2, 18), brushedAlumMat);
  rfShield.name = 'ESP32_S3_RF_Module';
  rfShield.position.set(-14, pcbY + 1.6 + 1.6, -3);
  root.add(rfShield);

  // Main Sensor QFN + Power Inductor + Bulk Electrolytic Capacitor
  const qfnIc = new THREE.Mesh(new THREE.BoxGeometry(7.0, 1.2, 7.0), epoxyIcMat);
  qfnIc.name = 'Sensor_AFE_IC_U2';
  qfnIc.position.set(6, pcbY + 1.6 + 0.6, 8);
  root.add(qfnIc);

  const capCan = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 6.2, 24), brushedAlumMat);
  capCan.name = 'Bulk_Capacitor_C1';
  capCan.position.set(-22, pcbY + 1.6 + 3.1, 12);
  root.add(capCan);

  // USB-C Stainless Steel Receptacle aligned to West edge
  const usbcBody = new THREE.Mesh(new THREE.BoxGeometry(7.8, 3.4, 9.0), brushedAlumMat);
  usbcBody.name = 'USB_C_Receptacle_J1';
  usbcBody.position.set(-32.2, pcbY + 1.6 + 1.7, 0);
  root.add(usbcBody);

  // 2.54mm Gold Expansion Header Array
  const headerBase = new THREE.Mesh(new THREE.BoxGeometry(20.5, 2.5, 2.8), epoxyIcMat);
  headerBase.name = 'GPIO_Header_J2';
  headerBase.position.set(16, pcbY + 1.6 + 1.25, -15.5);
  root.add(headerBase);

  const pinGeo = new THREE.BoxGeometry(0.65, 5.2, 0.65);
  for (let i = 0; i < 8; i++) {
    const pin = new THREE.Mesh(pinGeo, brassMat);
    pin.name = `Header_Pin_${i + 1}`;
    pin.position.set(7.2 + i * 2.54, pcbY + 1.6 + 3.6, -15.5);
    root.add(pin);
  }

  // 5. Top Clamshell Lid with Recessed Stepped OLED Window Cutout
  const lidY = 1.0 + baseH + 0.9;
  const lidWallShape = createRoundedRectShape(outerW, outerD, cornerR);
  lidWallShape.holes.push(createRoundedRectPath(outerW - wall * 2, outerD - wall * 2, cornerR - wall));
  const lidSkirt = new THREE.Mesh(extrudeVertical(lidWallShape, lidH - 2.2, 0.35), satinTopLidMat);
  lidSkirt.name = 'Top_Lid_Skirt';
  lidSkirt.position.y = lidY;
  root.add(lidSkirt);

  const lidTopShape = createRoundedRectShape(outerW, outerD, cornerR);
  lidTopShape.holes.push(createRoundedRectPath(30.0, 16.4, 1.8, -4.0, 0.0));
  const lidDeck = new THREE.Mesh(extrudeVertical(lidTopShape, 2.6, 0.8), satinTopLidMat);
  lidDeck.name = 'Top_Clamshell_Lid';
  lidDeck.position.y = lidY + lidH - 2.4;
  root.add(lidDeck);

  // 6. Recessed OLED Display Glass & Active Telemetry CanvasTexture
  const oledTex = createOledScreenTexture();
  const oledMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: oledTex ?? undefined,
    emissive: new THREE.Color(0x0c4a6e),
    emissiveMap: oledTex ?? undefined,
    emissiveIntensity: 0.55,
    roughness: 0.08,
    metalness: 0.05,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
  });
  const oledGlass = new THREE.Mesh(new THREE.BoxGeometry(29.4, 1.0, 15.8), oledMat);
  oledGlass.name = 'OLED_Display_Module';
  oledGlass.position.set(-4.0, lidY + lidH - 1.4, 0.0);
  root.add(oledGlass);

  // 7. Tactile User Button + Status LED Lightpipes on Right Deck
  const btnBezel = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.8, 1.2, 24), anodizedTrimMat);
  btnBezel.name = 'User_Button_Bezel';
  btnBezel.position.set(22.0, lidY + lidH + 0.4, 0.0);
  root.add(btnBezel);

  const btnCap = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.6, 1.6, 24), matteCharcoalMat);
  btnCap.name = 'Tactile_Button_Cap_SW1';
  btnCap.position.set(22.0, lidY + lidH + 1.1, 0.0);
  root.add(btnCap);

  const ledSpecs: Array<{ name: string; z: number; color: number }> = [
    { name: 'LED_Lightpipe_Power', z: -11.0, color: 0x10b981 },
    { name: 'LED_Lightpipe_Radio', z: 11.0, color: 0x38bdf8 },
  ];
  ledSpecs.forEach((spec) => {
    const ledMat = new THREE.MeshStandardMaterial({
      color: spec.color,
      emissive: spec.color,
      emissiveIntensity: 0.75,
      roughness: 0.2,
      metalness: 0.05,
    });
    const led = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 1.2, 16), ledMat);
    led.name = spec.name;
    led.position.set(22.0, lidY + lidH + 0.3, spec.z);
    root.add(led);
  });

  // 8. Corner Fastener Screw Caps (Stainless M2.5 Socket Head)
  const screwGeo = new THREE.CylinderGeometry(1.8, 1.8, 0.6, 16);
  standoffCoords.forEach(([sx, sz], idx) => {
    const cap = new THREE.Mesh(screwGeo, brushedAlumMat);
    cap.name = `Lid_Screw_M25_${idx + 1}`;
    cap.position.set(sx, lidY + lidH + 0.25, sz);
    root.add(cap);
  });

  return root;
}
