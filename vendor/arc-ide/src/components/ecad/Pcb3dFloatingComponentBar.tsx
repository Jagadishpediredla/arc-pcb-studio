import * as THREE from 'three';

export interface Pcb3dSelectedNameMarker {
    group: THREE.Group;
    reference: string;
    side: 'top' | 'bottom';
    stemHeight: number;
    spriteHeight: number;
    sprite: THREE.Sprite;
    stem: THREE.Line;
    dispose: () => void;
}

const _projScreenMatrix = new THREE.Matrix4();
const _frustum = new THREE.Frustum();
const _anchorCenter = new THREE.Vector3();
const _toCamera = new THREE.Vector3();

function drawSelectedNameBadgeCanvas(label: string, side: 'top' | 'bottom'): {
    canvas: HTMLCanvasElement;
    aspect: number;
} {
    const clean = label.trim().slice(0, 18) || 'PART';
    const dpr = 3;
    const fontSize = 26;
    const padX = 18;
    const dotSize = 9;
    const dotGap = 10;
    const padY = 12;
    const shadowPad = 14;

    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    const fontSpec = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    let textW = clean.length * 16;
    if (mctx) {
        mctx.font = fontSpec;
        textW = Math.ceil(mctx.measureText(clean).width);
    }

    const badgeW = padX + dotSize + dotGap + textW + padX;
    const badgeH = fontSize + padY * 2;
    const totalW = badgeW + shadowPad * 2;
    const totalH = badgeH + shadowPad * 2;

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(totalW * dpr);
    canvas.height = Math.ceil(totalH * dpr);

    const ctx = canvas.getContext('2d');
    if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, totalW, totalH);

        const x = shadowPad;
        const y = shadowPad;
        const r = 12;

        // Borderless, 100% opaque floating surface with smooth elevation shadow
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 12;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = '#161B24';
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + badgeW - r, y);
        ctx.quadraticCurveTo(x + badgeW, y, x + badgeW, y + r);
        ctx.lineTo(x + badgeW, y + badgeH - r);
        ctx.quadraticCurveTo(x + badgeW, y + badgeH, x + badgeW - r, y + badgeH);
        ctx.lineTo(x + r, y + badgeH);
        ctx.quadraticCurveTo(x, y + badgeH, x, y + badgeH - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Functional side accent dot (cyan top / amber bottom)
        const dotCx = x + padX + dotSize * 0.5;
        const dotCy = y + badgeH * 0.5;
        ctx.fillStyle = side === 'bottom' ? '#F59E0B' : '#38BDF8';
        ctx.beginPath();
        ctx.arc(dotCx, dotCy, dotSize * 0.5, 0, Math.PI * 2);
        ctx.fill();

        // Crisp high-contrast short reference label
        ctx.font = fontSpec;
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(clean, x + padX + dotSize + dotGap, dotCy + 1);
    }

    return { canvas, aspect: totalW / totalH };
}

export function createPcb3dSelectedNameMarker(params: {
    reference: string;
    side: 'top' | 'bottom';
    box: THREE.Box3;
    boardRadius: number;
}): Pcb3dSelectedNameMarker {
    const { reference, side, box, boardRadius } = params;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const compSpan = Math.max(size.x, size.z, 0.001);
    const safeBoardR = Math.max(boardRadius, 0.015);

    const spriteHeight = Math.max(
        Math.min(compSpan * 0.62, safeBoardR * 0.145),
        safeBoardR * 0.045
    );
    const stemHeight = Math.max(
        Math.min(size.y * 0.55 + spriteHeight * 0.6, safeBoardR * 0.14),
        spriteHeight * 0.55
    );

    const { canvas, aspect } = drawSelectedNameBadgeCanvas(reference, side);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    texture.needsUpdate = true;

    const spriteMat = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: true,
        depthWrite: false,
        sizeAttenuation: true,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(spriteHeight * aspect, spriteHeight, 1);
    sprite.renderOrder = 24;

    const sign = side === 'bottom' ? -1 : 1;
    const surfaceY = side === 'bottom' ? box.min.y : box.max.y;
    const stemPositions = new Float32Array([0, 0, 0, 0, sign * stemHeight, 0]);
    const stemGeo = new THREE.BufferGeometry();
    stemGeo.setAttribute('position', new THREE.BufferAttribute(stemPositions, 3));
    const stemMat = new THREE.LineBasicMaterial({
        color: side === 'bottom' ? 0xf59e0b : 0x38bdf8,
        transparent: true,
        opacity: 0.85,
        depthTest: true,
        depthWrite: false,
    });
    const stem = new THREE.Line(stemGeo, stemMat);
    stem.renderOrder = 23;

    sprite.position.set(0, sign * (stemHeight + spriteHeight * 0.45), 0);

    const group = new THREE.Group();
    group.name = '__pcb3d_selected_name_marker__';
    group.position.set(center.x, surfaceY, center.z);
    group.add(stem);
    group.add(sprite);

    const dispose = () => {
        texture.dispose();
        spriteMat.dispose();
        stemGeo.dispose();
        stemMat.dispose();
    };

    return {
        group,
        reference: reference.trim().toUpperCase(),
        side,
        stemHeight,
        spriteHeight,
        sprite,
        stem,
        dispose,
    };
}

export function syncPcb3dSelectedNameMarkerVisibility(
    marker: Pcb3dSelectedNameMarker | null,
    params: {
        camera: THREE.PerspectiveCamera;
        componentBox: THREE.Box3 | null;
        substrateMidY: number;
        hidden?: boolean;
    }
): void {
    if (!marker) return;
    const { camera, componentBox, substrateMidY, hidden } = params;
    if (hidden || !componentBox || componentBox.isEmpty()) {
        marker.group.visible = false;
        return;
    }

    componentBox.getCenter(_anchorCenter);
    const sign = marker.side === 'bottom' ? -1 : 1;
    const surfaceY = marker.side === 'bottom' ? componentBox.min.y : componentBox.max.y;
    marker.group.position.set(_anchorCenter.x, surfaceY, _anchorCenter.z);

    // 1. Hide when the camera moves behind the board plane (opposite side where component is not visible)
    _toCamera.copy(camera.position).sub(_anchorCenter);
    const dist = _toCamera.length();
    if (dist < 1e-5) {
        marker.group.visible = false;
        return;
    }
    const camSideDot = (_toCamera.y * sign) / dist;
    const camPastSubstrate = (camera.position.y - substrateMidY) * sign;
    if (camSideDot <= 0.03 || camPastSubstrate < -0.0005) {
        marker.group.visible = false;
        return;
    }

    // 2. Hide when the component moves completely outside the camera frustum
    camera.updateMatrixWorld();
    _projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMatrix);
    if (!_frustum.intersectsBox(componentBox)) {
        marker.group.visible = false;
        return;
    }

    marker.group.visible = true;
}
