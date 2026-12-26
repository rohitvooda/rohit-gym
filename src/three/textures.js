import * as THREE from 'three';

function createCanvas(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

/**
 * Generates sharp diamond-cut barbell knurling maps (bump + roughness + albedo).
 * Looks tactile and crisp on the Stop 2 extreme close-up.
 */
export function createKnurlingTextures() {
  const size = 512;
  const bumpCanvas = createCanvas(size);
  const roughCanvas = createCanvas(size);
  const bCtx = bumpCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');

  bCtx.fillStyle = '#383838';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#888888';
  rCtx.fillRect(0, 0, size, size);

  const cell = 8;
  for (let y = 0; y < size; y += cell) {
    for (let x = 0; x < size; x += cell) {
      const g = bCtx.createRadialGradient(
        x + cell * 0.5, y + cell * 0.5, 0.5,
        x + cell * 0.5, y + cell * 0.5, cell * 0.62
      );
      g.addColorStop(0, '#f2f2f2');
      g.addColorStop(0.55, '#8a8a8a');
      g.addColorStop(1, '#181818');
      bCtx.fillStyle = g;
      bCtx.beginPath();
      bCtx.moveTo(x + cell * 0.5, y);
      bCtx.lineTo(x + cell, y + cell * 0.5);
      bCtx.lineTo(x + cell * 0.5, y + cell);
      bCtx.lineTo(x, y + cell * 0.5);
      bCtx.closePath();
      bCtx.fill();

      // Peaks are shinier than valleys
      rCtx.fillStyle = '#3c3c3c';
      rCtx.fillRect(x + cell * 0.32, y + cell * 0.32, cell * 0.36, cell * 0.36);
    }
  }

  // Subtle chalk dust trapped inside knurl grooves
  for (let i = 0; i < 600; i++) {
    const cx = Math.random() * size;
    const cy = Math.random() * size;
    rCtx.fillStyle = `rgba(210,210,210,${0.08 + Math.random() * 0.14})`;
    rCtx.fillRect(cx, cy, 2, 2);
  }

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(14, 3);
  bumpMap.anisotropy = 4;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(14, 3);
  roughnessMap.anisotropy = 4;

  return { bumpMap, roughnessMap };
}

/**
 * Generates radial brushed steel + embossed "ROHIT GYM" & "20 KG" plate face maps.
 */
export function createPlateFaceTextures(weightLabel = '20 KG') {
  const size = 1024;
  const cx = size / 2;
  const cy = size / 2;

  const colorCanvas = createCanvas(size);
  const bumpCanvas = createCanvas(size);
  const roughCanvas = createCanvas(size);

  const cCtx = colorCanvas.getContext('2d');
  const bCtx = bumpCanvas.getContext('2d');
  const rCtx = roughCanvas.getContext('2d');

  // Base gunmetal cast iron
  cCtx.fillStyle = '#25282D';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#5a5a5a';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#909090';
  rCtx.fillRect(0, 0, size, size);

  // Subtle radial machined grain
  for (let i = 0; i < 1200; i++) {
    const angle = Math.random() * Math.PI * 2;
    const r0 = 70 + Math.random() * 420;
    const len = 30 + Math.random() * 140;
    cCtx.strokeStyle = `rgba(${130 + Math.random() * 40},${135 + Math.random() * 40},${142 + Math.random() * 40},${0.03 + Math.random() * 0.04})`;
    cCtx.lineWidth = 1;
    cCtx.beginPath();
    cCtx.arc(cx, cy, r0, angle, angle + len / r0);
    cCtx.stroke();
  }

  // Cast iron micro-pitting
  for (let i = 0; i < 4800; i++) {
    const px = Math.random() * size;
    const py = Math.random() * size;
    const shade = Math.random() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.07)';
    cCtx.fillStyle = shade;
    cCtx.fillRect(px, py, 2, 2);
    bCtx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.12)';
    bCtx.fillRect(px, py, 2, 2);
  }

  // Chalk scuff rings (subtle authenticity)
  cCtx.save();
  cCtx.globalAlpha = 0.08;
  for (let i = 0; i < 6; i++) {
    cCtx.strokeStyle = '#F2F0EB';
    cCtx.lineWidth = 2 + Math.random() * 4;
    cCtx.beginPath();
    const r = 210 + Math.random() * 230;
    const a = Math.random() * Math.PI * 2;
    cCtx.arc(cx, cy, r, a, a + 0.4 + Math.random() * 0.7);
    cCtx.stroke();
  }
  cCtx.restore();

  // Concentric machined ridges
  const rings = [
    { r: 472, w: 32, c: '#3d424a', b: '#e8e8e8', ro: '#464646' },
    { r: 438, w: 12, c: '#17191c', b: '#222222', ro: '#c8c8c8' },
    { r: 215, w: 10, c: '#383d45', b: '#c0c0c0', ro: '#585858' },
    { r: 162, w: 8, c: '#141618', b: '#222222', ro: '#d0d0d0' },
  ];
  rings.forEach((ring) => {
    cCtx.strokeStyle = ring.c;
    cCtx.lineWidth = ring.w;
    cCtx.beginPath();
    cCtx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    cCtx.stroke();

    bCtx.strokeStyle = ring.b;
    bCtx.lineWidth = ring.w;
    bCtx.beginPath();
    bCtx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    bCtx.stroke();

    rCtx.strokeStyle = ring.ro;
    rCtx.lineWidth = ring.w;
    rCtx.beginPath();
    rCtx.arc(cx, cy, ring.r, 0, Math.PI * 2);
    rCtx.stroke();
  });

  // Helper to draw curved embossed arc text
  function drawArcText(ctx, text, radius, startAngle, endAngle, flipBottom, fillStyle, font) {
    ctx.save();
    ctx.font = font;
    ctx.fillStyle = fillStyle;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chars = text.split('');
    const step = (endAngle - startAngle) / Math.max(chars.length - 1, 1);
    chars.forEach((ch, i) => {
      const a = startAngle + step * i;
      ctx.save();
      ctx.translate(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
      ctx.rotate(flipBottom ? a - Math.PI / 2 : a + Math.PI / 2);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  // Embossed TOP: "ROHIT GYM"
  const topFont = "800 72px 'Barlow Condensed', 'Arial Narrow', Impact, sans-serif";
  drawArcText(cCtx, 'ROHIT GYM', 330, -Math.PI * 0.78, -Math.PI * 0.22, false, '#D8D7D3', topFont);
  drawArcText(bCtx, 'ROHIT GYM', 330, -Math.PI * 0.78, -Math.PI * 0.22, false, '#ffffff', topFont);
  drawArcText(rCtx, 'ROHIT GYM', 330, -Math.PI * 0.78, -Math.PI * 0.22, false, '#2d2d2d', topFont);

  // Embossed BOTTOM: "20 KG"
  const botFont = "800 104px 'Barlow Condensed', 'Arial Narrow', Impact, sans-serif";
  drawArcText(cCtx, weightLabel, 336, Math.PI * 0.7, Math.PI * 0.3, true, '#E6E4DF', botFont);
  drawArcText(bCtx, weightLabel, 336, Math.PI * 0.7, Math.PI * 0.3, true, '#ffffff', botFont);
  drawArcText(rCtx, weightLabel, 336, Math.PI * 0.7, Math.PI * 0.3, true, '#282828', botFont);

  // Subtle stamped side marks
  const sideFont = "600 28px 'Barlow Condensed', 'Arial Narrow', sans-serif";
  cCtx.font = sideFont;
  cCtx.fillStyle = '#8A8F98';
  cCtx.textAlign = 'center';
  cCtx.textBaseline = 'middle';
  cCtx.fillText('VSP', cx - 325, cy);
  cCtx.fillText('IND', cx + 325, cy);

  bCtx.font = sideFont;
  bCtx.fillStyle = '#d4d4d4';
  bCtx.textAlign = 'center';
  bCtx.textBaseline = 'middle';
  bCtx.fillText('VSP', cx - 325, cy);
  bCtx.fillText('IND', cx + 325, cy);

  // Crisp steel rim scuff highlights
  for (let i = 0; i < 65; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 456 + Math.random() * 24;
    cCtx.strokeStyle = 'rgba(218, 220, 226, 0.25)';
    cCtx.lineWidth = 2;
    cCtx.beginPath();
    cCtx.arc(cx, cy, r, a, a + 0.04 + Math.random() * 0.08);
    cCtx.stroke();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = 8;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.anisotropy = 8;

  return { map, bumpMap, roughnessMap };
}

/**
 * Generates clean sand-cast iron rim texture (replaces diamond-tread checker pattern
 * on Olympic calibrated plates so edges read as machined forged steel).
 */
export function createCastIronTextures() {
  const size = 512;
  const c = createCanvas(size);
  const b = createCanvas(size);
  const r = createCanvas(size);
  const ctx = c.getContext('2d');
  const bCtx = b.getContext('2d');
  const rCtx = r.getContext('2d');

  ctx.fillStyle = '#22252A';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#848484';
  rCtx.fillRect(0, 0, size, size);

  // Fine sand-cast micro-grain + faint lathe turning lines
  for (let y = 0; y < size; y += 2) {
    const shade = 0.02 + Math.random() * 0.04;
    ctx.fillStyle = Math.random() > 0.5 ? `rgba(255,255,255,${shade})` : `rgba(0,0,0,${shade * 1.4})`;
    ctx.fillRect(0, y, size, 1);
    bCtx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    bCtx.fillRect(0, y, size, 1);
  }
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(220,224,230,0.04)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 2, 2);
    bCtx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)';
    bCtx.fillRect(x, y, 2, 2);
    rCtx.fillStyle = Math.random() > 0.5 ? 'rgba(190,190,190,0.09)' : 'rgba(60,60,60,0.09)';
    rCtx.fillRect(x, y, 2, 2);
  }

  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(b);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  const roughnessMap = new THREE.CanvasTexture(r);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  return { map, bumpMap, roughnessMap };
}

/**
 * Generates soft radial ember floor glow texture (zero hard rectangle edge).
 */
export function createEmberGlowTexture() {
  const size = 512;
  const c = createCanvas(size);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 12, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, 'rgba(255, 118, 42, 0.92)');
  g.addColorStop(0.28, 'rgba(255, 90, 31, 0.55)');
  g.addColorStop(0.62, 'rgba(190, 48, 10, 0.18)');
  g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates realistic vertical doorway slit gradient (5 AM dawn light fading smoothly).
 */
export function createDoorwayLightTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d');
  const v = ctx.createLinearGradient(0, 0, 0, 512);
  v.addColorStop(0.0, 'rgba(255, 224, 192, 0.08)');
  v.addColorStop(0.22, 'rgba(255, 228, 200, 0.42)');
  v.addColorStop(0.75, 'rgba(255, 220, 185, 0.65)');
  v.addColorStop(1.0, 'rgba(255, 205, 160, 0.12)');
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, 256, 512);

  // Soft horizontal core falloff
  const h = ctx.createLinearGradient(0, 0, 256, 0);
  h.addColorStop(0.0, 'rgba(0,0,0,0.85)');
  h.addColorStop(0.2, 'rgba(0,0,0,0.12)');
  h.addColorStop(0.5, 'rgba(0,0,0,0.0)');
  h.addColorStop(0.8, 'rgba(0,0,0,0.12)');
  h.addColorStop(1.0, 'rgba(0,0,0,0.85)');
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = h;
  ctx.fillRect(0, 0, 256, 512);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Fallback procedural rubber mat texture if Poly Haven download isn't present.
 */
export function createFallbackRubberTexture() {
  const size = 512;
  const c = createCanvas(size);
  const b = createCanvas(size);
  const ctx = c.getContext('2d');
  const bCtx = b.getContext('2d');

  ctx.fillStyle = '#151618';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#505050';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 14000; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const v = Math.random();
    if (v > 0.94) {
      ctx.fillStyle = '#2d3035';
    } else if (v > 0.88) {
      ctx.fillStyle = '#222429';
    } else {
      ctx.fillStyle = '#0f1012';
    }
    const s = 1 + Math.random() * 2.2;
    ctx.fillRect(x, y, s, s);
    bCtx.fillStyle = v > 0.5 ? '#888888' : '#2a2a2a';
    bCtx.fillRect(x, y, s, s);
  }

  // Tile seam
  ctx.strokeStyle = '#070708';
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, size, size);
  bCtx.strokeStyle = '#0d0d0d';
  bCtx.lineWidth = 4;
  bCtx.strokeRect(0, 0, size, size);

  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(8, 8);
  map.colorSpace = THREE.SRGBColorSpace;

  const bumpMap = new THREE.CanvasTexture(b);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(8, 8);

  return { map, bumpMap };
}

/**
 * Fallback concrete wall texture (brutalist poured board-form concrete).
 */
export function createFallbackConcreteTexture() {
  const size = 512;
  const c = createCanvas(size);
  const b = createCanvas(size);
  const ctx = c.getContext('2d');
  const bCtx = b.getContext('2d');

  ctx.fillStyle = '#1f2023';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#686868';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    const r = 1 + Math.random() * 4;
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, r, r);
    bCtx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.1)';
    bCtx.fillRect(x, y, r, r);
  }

  // Tie-rod holes and seam lines
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(4, 2);
  map.colorSpace = THREE.SRGBColorSpace;

  const bumpMap = new THREE.CanvasTexture(b);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(4, 2);

  return { map, bumpMap };
}
