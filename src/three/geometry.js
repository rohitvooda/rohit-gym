import * as THREE from 'three';
import {
  createKnurlingTextures,
  createPlateFaceTextures,
  createCastIronTextures,
  createEmberGlowTexture,
  createDoorwayLightTexture,
  createFallbackRubberTexture,
  createFallbackConcreteTexture,
} from './textures.js';
import {
  applyForgeHeatShader,
  createLightShaftMaterial,
  createDustMaterial,
  createForgeSparksMaterial,
} from './shaders.js';

/**
 * Loads an optional Poly Haven texture map; returns null cleanly if unavailable.
 */
function tryLoadTexture(loader, url, { repeat = [1, 1], color = false } = {}) {
  return new Promise((resolve) => {
    loader.load(
      url,
      (tex) => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeat[0], repeat[1]);
        if (color) tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        resolve(tex);
      },
      undefined,
      () => resolve(null)
    );
  });
}

async function loadEnvironmentTextures(isMobile) {
  const loader = new THREE.TextureLoader();
  const base = '/assets/textures';

  const [cDiff, cRough, cNor, rDiff, rRough, rNor, mDiff, mRough, mNor] = await Promise.all([
    tryLoadTexture(loader, `${base}/concrete_diff.jpg`, { repeat: [4, 2], color: true }),
    tryLoadTexture(loader, `${base}/concrete_rough.jpg`, { repeat: [4, 2] }),
    tryLoadTexture(loader, `${base}/concrete_nor.jpg`, { repeat: [4, 2] }),
    tryLoadTexture(loader, `${base}/rubber_diff.jpg`, { repeat: [6, 6], color: true }),
    tryLoadTexture(loader, `${base}/rubber_rough.jpg`, { repeat: [6, 6] }),
    tryLoadTexture(loader, `${base}/rubber_nor.jpg`, { repeat: [6, 6] }),
    isMobile ? null : tryLoadTexture(loader, `${base}/metal_diff.jpg`, { repeat: [2, 2], color: true }),
    isMobile ? null : tryLoadTexture(loader, `${base}/metal_rough.jpg`, { repeat: [2, 2] }),
    isMobile ? null : tryLoadTexture(loader, `${base}/metal_nor.jpg`, { repeat: [2, 2] }),
  ]);

  const fallbackRubber = !rDiff ? createFallbackRubberTexture() : null;
  const fallbackConcrete = !cDiff ? createFallbackConcreteTexture() : null;

  return {
    concrete: {
      map: cDiff || fallbackConcrete.map,
      roughnessMap: cRough || null,
      normalMap: cNor || null,
      bumpMap: cNor ? null : fallbackConcrete.bumpMap,
    },
    rubber: {
      map: rDiff || fallbackRubber.map,
      roughnessMap: rRough || null,
      normalMap: rNor || null,
      bumpMap: rNor ? null : fallbackRubber.bumpMap,
    },
    metal: {
      map: mDiff || null,
      roughnessMap: mRough || null,
      normalMap: mNor || null,
    },
  };
}

/**
 * Builds one beveled Olympic plate (real 450mm diameter for 20kg calibrated iron).
 */
function buildPlateMesh({ radius, thickness, materials, faceMat }) {
  const group = new THREE.Group();
  const holeR = 0.026;
  const halfT = thickness / 2;
  const rimBevel = 0.004;
  const recess = thickness * 0.19;
  const rimInner = radius * 0.85;
  const hubOuter = 0.078;

  // Lathe profile revolved around Y axis, then rotated so X is the bar axis
  const pts = [
    new THREE.Vector2(holeR, -halfT + rimBevel),
    new THREE.Vector2(holeR + rimBevel, -halfT),
    new THREE.Vector2(hubOuter, -halfT),
    new THREE.Vector2(hubOuter + 0.006, -halfT + recess),
    new THREE.Vector2(rimInner - 0.006, -halfT + recess),
    new THREE.Vector2(rimInner, -halfT),
    new THREE.Vector2(radius - rimBevel, -halfT),
    new THREE.Vector2(radius, -halfT + rimBevel),
    new THREE.Vector2(radius, halfT - rimBevel),
    new THREE.Vector2(radius - rimBevel, halfT),
    new THREE.Vector2(rimInner, halfT),
    new THREE.Vector2(rimInner - 0.006, halfT - recess),
    new THREE.Vector2(hubOuter + 0.006, halfT - recess),
    new THREE.Vector2(hubOuter, halfT),
    new THREE.Vector2(holeR + rimBevel, halfT),
    new THREE.Vector2(holeR, halfT - rimBevel),
  ];

  const latheGeo = new THREE.LatheGeometry(pts, 56);
  latheGeo.rotateZ(Math.PI / 2);
  const body = new THREE.Mesh(latheGeo, materials.plateIron);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // Embossed disc faces (+X and -X) showing "ROHIT GYM" and "20 KG"
  const discGeo = new THREE.RingGeometry(holeR + 0.004, radius - 0.006, 56, 1);
  // Map UVs cleanly from planar disc coordinates
  const pos = discGeo.attributes.position;
  const uv = discGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, x / (radius * 2) + 0.5, y / (radius * 2) + 0.5);
  }
  uv.needsUpdate = true;

  const faceOffset = halfT - recess + 0.0018;
  const faceRight = new THREE.Mesh(discGeo, faceMat);
  faceRight.rotation.y = Math.PI / 2;
  faceRight.position.x = faceOffset;
  faceRight.receiveShadow = true;
  group.add(faceRight);

  const faceLeft = new THREE.Mesh(discGeo, faceMat);
  faceLeft.rotation.y = -Math.PI / 2;
  faceLeft.position.x = -faceOffset;
  faceLeft.receiveShadow = true;
  group.add(faceLeft);

  // Machined bright steel outer chamfer ring (catches key & molten light!)
  const ringGeo = new THREE.TorusGeometry(radius - 0.002, 0.0028, 12, 64);
  ringGeo.rotateY(Math.PI / 2);
  const ringR = new THREE.Mesh(ringGeo, materials.plateRim);
  ringR.position.x = halfT - rimBevel;
  group.add(ringR);

  const ringL = ringR.clone();
  ringL.position.x = -(halfT - rimBevel);
  group.add(ringL);

  // Center steel hub ring
  const hubGeo = new THREE.CylinderGeometry(0.036, 0.036, thickness + 0.003, 28, 1, true);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, materials.chrome);
  group.add(hub);

  return group;
}

/**
 * Builds the 2.2m Olympic barbell with diamond knurling, sleeves, collars,
 * and dynamic parabolic flex (bend) for Stop 5 "The Lift".
 */
function buildOlympicBarbell(materials, heatUniform, timeUniform, faceTex20) {
  const barGroup = new THREE.Group();
  const bendableMeshes = [];

  function trackBendable(mesh) {
    mesh.userData.basePositions = new Float32Array(mesh.geometry.attributes.position.array);
    bendableMeshes.push(mesh);
    return mesh;
  }

  // Main shaft (1.31 m between collars, 28 mm diameter, segmented along X for smooth bend)
  const shaftGeo = new THREE.CylinderGeometry(0.014, 0.014, 1.31, 28, 36);
  shaftGeo.rotateZ(Math.PI / 2);
  const shaft = trackBendable(new THREE.Mesh(shaftGeo, materials.knurledSteel));
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  barGroup.add(shaft);

  // Shiny smooth machined grip rings at 81 cm powerlifting marks
  const markGeo = new THREE.CylinderGeometry(0.01415, 0.01415, 0.012, 24);
  markGeo.rotateZ(Math.PI / 2);
  [-0.405, 0.405, -0.105, 0.105].forEach((x) => {
    const mark = new THREE.Mesh(markGeo, materials.chrome);
    mark.position.x = x;
    barGroup.add(mark);
  });

  // Inner collar flanges + loading sleeves (0.415 m each side, 50 mm diameter)
  const sleeveGroups = { left: new THREE.Group(), right: new THREE.Group() };
  [-1, 1].forEach((side) => {
    const collarGeo = new THREE.CylinderGeometry(0.039, 0.039, 0.032, 32);
    collarGeo.rotateZ(Math.PI / 2);
    const collar = new THREE.Mesh(collarGeo, materials.chrome);
    collar.position.x = side * 0.671;
    collar.castShadow = true;
    barGroup.add(collar);

    // Subtle molten heat accent seam groove on the inner flange
    const grooveGeo = new THREE.TorusGeometry(0.0395, 0.0022, 10, 40);
    grooveGeo.rotateY(Math.PI / 2);
    const groove = new THREE.Mesh(grooveGeo, materials.plateRim);
    groove.position.x = side * 0.655;
    barGroup.add(groove);

    const sleeveGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.415, 32, 8);
    sleeveGeo.rotateZ(Math.PI / 2);
    const sleeve = new THREE.Mesh(sleeveGeo, materials.sleeveSteel);
    sleeve.position.x = side * (0.687 + 0.2075);
    sleeve.castShadow = true;
    sleeve.receiveShadow = true;
    barGroup.add(sleeve);

    // End cap
    const capGeo = new THREE.CylinderGeometry(0.0245, 0.0245, 0.01, 24);
    capGeo.rotateZ(Math.PI / 2);
    const cap = new THREE.Mesh(capGeo, materials.plateIron);
    cap.position.x = side * 1.102;
    barGroup.add(cap);

    const g = side === -1 ? sleeveGroups.left : sleeveGroups.right;
    barGroup.add(g);
  });

  // Shared embossed plate face material with forge shader
  const plateFaceMat = new THREE.MeshStandardMaterial({
    map: faceTex20.map,
    bumpMap: faceTex20.bumpMap,
    bumpScale: 0.009,
    roughnessMap: faceTex20.roughnessMap,
    roughness: 0.56,
    metalness: 0.86,
  });
  applyForgeHeatShader(plateFaceMat, heatUniform, timeUniform, { intensity: 1.05, edgeBias: 1.6 });

  // Build 4 × 20 KG calibrated iron plates per side = 160 KG + 20 KG bar = 180 KG total!
  const plateSpec = [
    { x: 0.715, thickness: 0.044, radius: 0.225 },
    { x: 0.764, thickness: 0.044, radius: 0.225 },
    { x: 0.813, thickness: 0.044, radius: 0.225 },
    { x: 0.862, thickness: 0.044, radius: 0.225 },
  ];

  const platePairs = [];
  plateSpec.forEach((spec, idx) => {
    const left = buildPlateMesh({
      radius: spec.radius,
      thickness: spec.thickness,
      materials,
      faceMat: plateFaceMat,
    });
    const right = buildPlateMesh({
      radius: spec.radius,
      thickness: spec.thickness,
      materials,
      faceMat: plateFaceMat,
    });

    left.position.x = -spec.x;
    right.position.x = spec.x;
    // Slight realistic rotational offset so plates look individually loaded by hand
    left.rotation.x = idx * 0.62;
    right.rotation.x = -idx * 0.48 + 0.3;

    left.userData.targetX = -spec.x;
    right.userData.targetX = spec.x;
    left.userData.slideOffset = 0.55 + idx * 0.12;
    right.userData.slideOffset = 0.55 + idx * 0.12;

    sleeveGroups.left.add(left);
    sleeveGroups.right.add(right);
    platePairs.push({ left, right, index: idx });
  });

  // Spring/clamp steel lock collars
  const locks = [];
  [-1, 1].forEach((side) => {
    const lockGeo = new THREE.TorusGeometry(0.031, 0.008, 14, 32);
    lockGeo.rotateY(Math.PI / 2);
    const lock = new THREE.Mesh(lockGeo, materials.chrome);
    lock.position.x = side * 0.902;
    lock.userData.targetX = side * 0.902;
    lock.userData.side = side;
    barGroup.add(lock);
    locks.push(lock);
  });

  function setBend(amount) {
    // True static deflection feel: ends sag downward as center rises off floor
    for (const mesh of bendableMeshes) {
      const attr = mesh.geometry.attributes.position;
      const base = mesh.userData.basePositions;
      for (let i = 0; i < attr.count; i++) {
        const bx = base[i * 3];
        const by = base[i * 3 + 1];
        const bz = base[i * 3 + 2];
        const nx = bx / 0.655; // -1..1 across shaft
        const sag = -amount * (nx * nx) * 0.028;
        attr.setXYZ(i, bx, by + sag, bz);
      }
      attr.needsUpdate = true;
    }
    const sleeveSag = -amount * 0.028;
    sleeveGroups.left.position.y = sleeveSag;
    sleeveGroups.right.position.y = sleeveSag;
    locks.forEach((l) => {
      l.position.y = sleeveSag;
    });
  }

  function setLoadProgress(p) {
    // p in [0..1] slides all 4 pairs onto the sleeves cleanly
    platePairs.forEach((pair, idx) => {
      const start = idx * 0.21;
      const end = start + 0.34;
      const t = THREE.MathUtils.clamp((p - start) / (end - start), 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      const offset = (1 - eased) * pair.left.userData.slideOffset;
      pair.left.position.x = pair.left.userData.targetX - offset;
      pair.right.position.x = pair.right.userData.targetX + offset;
      pair.left.visible = t > 0.005;
      pair.right.visible = t > 0.005;
    });

    const lockT = THREE.MathUtils.clamp((p - 0.86) / 0.14, 0, 1);
    const lockEase = 1 - Math.pow(1 - lockT, 3);
    locks.forEach((l) => {
      l.visible = lockT > 0.01;
      l.position.x = l.userData.targetX + l.userData.side * (1 - lockEase) * 0.22;
    });
  }

  // Start fully loaded once site opens; loader animates 0 -> 1 cleanly
  setLoadProgress(1);

  return {
    group: barGroup,
    platePairs,
    setBend,
    setLoadProgress,
    restHeight: 0.225 + 0.04, // exact contact on top of 4 cm deadlift platform
  };
}

/**
 * Builds the steel power rack with precision holes, hex bolts, J-cups, and pull-up bar.
 */
function buildPowerRack(materials) {
  const rack = new THREE.Group();
  const halfW = 0.61;
  const halfD = 0.60;
  const height = 2.34;
  const postSize = 0.075;

  const postGeo = new THREE.BoxGeometry(postSize, height, postSize);
  const baseGeo = new THREE.BoxGeometry(0.18, 0.016, 0.18);
  const holeGeo = new THREE.CylinderGeometry(0.0105, 0.0105, postSize + 0.004, 10);
  holeGeo.rotateX(Math.PI / 2);

  const boltGeo = new THREE.CylinderGeometry(0.009, 0.009, 0.014, 6);
  boltGeo.rotateX(Math.PI / 2);

  const corners = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [-halfW, halfD],
    [halfW, halfD],
  ];

  // Instanced holes for crisp realism at ultra-low draw call cost!
  const holePositions = [];
  corners.forEach(([x, z]) => {
    const post = new THREE.Mesh(postGeo, materials.rackSteel);
    post.position.set(x, height / 2 + 0.04, z);
    post.castShadow = true;
    post.receiveShadow = true;
    rack.add(post);

    const base = new THREE.Mesh(baseGeo, materials.rackSteel);
    base.position.set(x, 0.048, z);
    base.castShadow = true;
    base.receiveShadow = true;
    rack.add(base);

    // 4 anchor bolts per baseplate
    [[-0.06, -0.06], [0.06, -0.06], [-0.06, 0.06], [0.06, 0.06]].forEach(([bx, bz]) => {
      const bolt = new THREE.Mesh(boltGeo, materials.chrome);
      bolt.rotation.x = 0;
      bolt.position.set(x + bx, 0.06, z + bz);
      rack.add(bolt);
    });

    // Precision upright adjustment holes every 5 cm
    for (let y = 0.32; y < height - 0.16; y += 0.075) {
      holePositions.push([x, y, z]);
    }
  });

  const holeInst = new THREE.InstancedMesh(holeGeo, materials.holeDark, holePositions.length);
  const dummy = new THREE.Object3D();
  holePositions.forEach(([x, y, z], i) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    holeInst.setMatrixAt(i, dummy.matrix);
  });
  holeInst.instanceMatrix.needsUpdate = true;
  rack.add(holeInst);

  // Side top & bottom crossmembers
  const sideBeamGeo = new THREE.BoxGeometry(0.065, 0.065, halfD * 2 - postSize);
  [-halfW, halfW].forEach((x) => {
    [0.14, height - 0.06].forEach((y) => {
      const beam = new THREE.Mesh(sideBeamGeo, materials.rackSteel);
      beam.position.set(x, y, 0);
      beam.castShadow = true;
      rack.add(beam);
    });
    // Safety spotter pipe inside rack
    const spotterGeo = new THREE.CylinderGeometry(0.017, 0.017, halfD * 2 - 0.08, 16);
    spotterGeo.rotateX(Math.PI / 2);
    const spotter = new THREE.Mesh(spotterGeo, materials.plateRim);
    spotter.position.set(x, 0.72, 0);
    rack.add(spotter);
  });

  // Back bracing crossmember + front pull-up bar
  const rearBeamGeo = new THREE.BoxGeometry(halfW * 2 - postSize, 0.075, 0.065);
  const rearTop = new THREE.Mesh(rearBeamGeo, materials.rackSteel);
  rearTop.position.set(0, height - 0.06, -halfD);
  rearTop.castShadow = true;
  rack.add(rearTop);

  const rearLow = new THREE.Mesh(rearBeamGeo, materials.rackSteel);
  rearLow.position.set(0, 0.14, -halfD);
  rack.add(rearLow);

  const pullupGeo = new THREE.CylinderGeometry(0.018, 0.018, halfW * 2 - 0.05, 24);
  pullupGeo.rotateZ(Math.PI / 2);
  const pullup = new THREE.Mesh(pullupGeo, materials.knurledSteel);
  pullup.position.set(0, height - 0.08, halfD);
  pullup.castShadow = true;
  rack.add(pullup);

  // Sculpted steel L-bracket J-cups with black UHMW liner pads & locking pin
  const uhmwMat = new THREE.MeshStandardMaterial({ color: '#111214', roughness: 0.78, metalness: 0.08 });
  [-halfW, halfW].forEach((x) => {
    const jGroup = new THREE.Group();
    jGroup.position.set(x, 1.38, halfD);

    const backPlate = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.14, 0.012), materials.rackSteel);
    backPlate.position.set(0, 0.01, 0.044);
    backPlate.castShadow = true;
    jGroup.add(backPlate);

    const cradle = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.016, 0.11), materials.rackSteel);
    cradle.position.set(0, -0.052, 0.095);
    cradle.castShadow = true;
    jGroup.add(cradle);

    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.084, 0.052, 0.016), materials.rackSteel);
    lip.position.set(0, -0.032, 0.144);
    lip.castShadow = true;
    jGroup.add(lip);

    // Black protective liner pad
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.01, 0.09), uhmwMat);
    pad.position.set(0, -0.04, 0.095);
    jGroup.add(pad);

    // Machined pin knob
    const pin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, 0.01, 0.11, 14).rotateX(Math.PI / 2),
      materials.chrome
    );
    pin.position.set(0, 0.02, -0.01);
    jGroup.add(pin);

    rack.add(jGroup);
  });

  // Rack-mounted rear plate storage pegs with spare iron plates (grounded realism)
  const spareGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.034, 32);
  spareGeo.rotateZ(Math.PI / 2);
  [-1, 1].forEach((side) => {
    const peg = new THREE.Mesh(
      new THREE.CylinderGeometry(0.024, 0.024, 0.24, 16).rotateZ(Math.PI / 2),
      materials.chrome
    );
    peg.position.set(side * (halfW + 0.14), 0.56, -halfD);
    rack.add(peg);

    const spare1 = new THREE.Mesh(spareGeo, materials.plateIron);
    spare1.position.set(side * (halfW + 0.09), 0.56, -halfD);
    spare1.castShadow = true;
    rack.add(spare1);

    const spare2 = new THREE.Mesh(spareGeo, materials.plateIron);
    spare2.scale.set(1, 0.78, 0.78);
    spare2.position.set(side * (halfW + 0.145), 0.56, -halfD);
    spare2.castShadow = true;
    rack.add(spare2);
  });

  // Subtle gusset plate accent with hex bolts on front uprights
  const gussetGeo = new THREE.BoxGeometry(0.16, 0.16, 0.012);
  [-halfW, halfW].forEach((x) => {
    const g = new THREE.Mesh(gussetGeo, materials.rackSteel);
    g.position.set(x + (x < 0 ? 0.08 : -0.08), height - 0.14, -halfD + 0.04);
    rack.add(g);
    const b = new THREE.Mesh(boltGeo, materials.chrome);
    b.position.set(x, height - 0.11, -halfD + 0.048);
    rack.add(b);
  });

  return rack;
}

export async function createGymWorld(scene, { isMobile = false, pixelRatio = 1 } = {}) {
  const heatUniform = { value: 0.0 };
  const timeUniform = { value: 0.0 };

  const envTex = await loadEnvironmentTextures(isMobile);
  const knurlTex = createKnurlingTextures();
  const faceTex20 = createPlateFaceTextures('20 KG');
  const castIron = createCastIronTextures();
  const emberTex = createEmberGlowTexture();
  const doorTex = createDoorwayLightTexture();

  // Separate cold background rack materials from hero forged barbell materials
  // so ONLY the hero lift ignites with molten orange forge heat at Stop 4!
  const materials = {
    knurledSteel: new THREE.MeshStandardMaterial({
      color: '#B8BDC6',
      metalness: 0.96,
      roughness: 0.34,
      roughnessMap: knurlTex.roughnessMap,
      bumpMap: knurlTex.bumpMap,
      bumpScale: 0.0052,
    }),
    barKnurledSteel: new THREE.MeshStandardMaterial({
      color: '#C2C7D0',
      metalness: 0.97,
      roughness: 0.31,
      roughnessMap: knurlTex.roughnessMap,
      bumpMap: knurlTex.bumpMap,
      bumpScale: 0.006,
    }),
    sleeveSteel: new THREE.MeshStandardMaterial({
      color: '#C8CDD6',
      metalness: 0.98,
      roughness: 0.21,
      roughnessMap: castIron.roughnessMap,
      bumpMap: castIron.bumpMap,
      bumpScale: 0.0018,
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: '#D5D9E0',
      metalness: 1.0,
      roughness: 0.16,
    }),
    // Background rack spare plates stay cold dark iron
    plateIron: new THREE.MeshStandardMaterial({
      color: '#25282D',
      metalness: 0.85,
      roughness: 0.54,
      map: castIron.map,
      roughnessMap: castIron.roughnessMap,
      bumpMap: castIron.bumpMap,
      bumpScale: 0.0035,
    }),
    // Hero barbell plates use dedicated material with forge heat shader
    barPlateIron: new THREE.MeshStandardMaterial({
      color: '#25282D',
      metalness: 0.88,
      roughness: 0.46,
      map: castIron.map,
      roughnessMap: castIron.roughnessMap,
      bumpMap: castIron.bumpMap,
      bumpScale: 0.004,
    }),
    plateRim: new THREE.MeshStandardMaterial({
      color: '#9398A2',
      metalness: 0.94,
      roughness: 0.26,
    }),
    barPlateRim: new THREE.MeshStandardMaterial({
      color: '#A7ACB5',
      metalness: 0.96,
      roughness: 0.22,
    }),
    rackSteel: new THREE.MeshStandardMaterial({
      color: '#191B1F',
      metalness: 0.72,
      roughness: 0.46,
    }),
    holeDark: new THREE.MeshBasicMaterial({ color: '#050506' }),
    rubberFloor: new THREE.MeshStandardMaterial({
      color: '#24262B',
      map: envTex.rubber.map,
      roughnessMap: envTex.rubber.roughnessMap || null,
      normalMap: envTex.rubber.normalMap || null,
      bumpMap: envTex.rubber.bumpMap || null,
      bumpScale: 0.006,
      roughness: 0.88,
      metalness: 0.06,
    }),
    platformWood: new THREE.MeshStandardMaterial({
      color: '#1C1612',
      roughness: 0.74,
      metalness: 0.05,
    }),
    concrete: new THREE.MeshStandardMaterial({
      color: '#26282C',
      map: envTex.concrete.map,
      roughnessMap: envTex.concrete.roughnessMap || null,
      normalMap: envTex.concrete.normalMap || null,
      bumpMap: envTex.concrete.bumpMap || null,
      bumpScale: 0.012,
      roughness: 0.92,
      metalness: 0.04,
    }),
  };

  // Inject custom GLSL molten forge heat shader ONLY onto the hero barbell materials
  applyForgeHeatShader(materials.barKnurledSteel, heatUniform, timeUniform, { intensity: 0.78, edgeBias: 1.8 });
  applyForgeHeatShader(materials.barPlateIron, heatUniform, timeUniform, { intensity: 1.15, edgeBias: 1.32 });
  applyForgeHeatShader(materials.barPlateRim, heatUniform, timeUniform, { intensity: 1.35, edgeBias: 1.12 });
  applyForgeHeatShader(materials.sleeveSteel, heatUniform, timeUniform, { intensity: 0.48, edgeBias: 2.1 });

  // Main rubber floor
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), materials.rubberFloor);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // Heavy deadlift platform (3.2m x 2.3m x 0.04m) flush on the floor
  const platformGroup = new THREE.Group();
  const rubberSide = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.04, 2.3), materials.rubberFloor);
  rubberSide.position.y = 0.02;
  rubberSide.receiveShadow = true;
  platformGroup.add(rubberSide);

  const woodCenter = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.042, 2.26), materials.platformWood);
  woodCenter.position.y = 0.02;
  woodCenter.receiveShadow = true;
  platformGroup.add(woodCenter);

  // Chamfered steel frame around platform
  const frameFront = new THREE.Mesh(new THREE.BoxGeometry(3.24, 0.044, 0.03), materials.rackSteel);
  frameFront.position.set(0, 0.022, 1.16);
  platformGroup.add(frameFront);
  const frameBack = frameFront.clone();
  frameBack.position.z = -1.16;
  platformGroup.add(frameBack);

  // Soft radial forge ember pool beneath the bar (lights up only in Stop 4 "The Fire")
  const emberMat = new THREE.MeshBasicMaterial({
    map: emberTex,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const emberSlit = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 1.45), emberMat);
  emberSlit.rotation.x = -Math.PI / 2;
  emberSlit.position.set(0, 0.044, 0.24);
  platformGroup.add(emberSlit);

  scene.add(platformGroup);

  // Brutalist concrete room enclosure
  const backWall = new THREE.Mesh(new THREE.BoxGeometry(14, 6.2, 0.3), materials.concrete);
  backWall.position.set(0, 3.1, -3.9);
  backWall.receiveShadow = true;
  scene.add(backWall);

  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.2, 14), materials.concrete);
  leftWall.position.set(-5.6, 3.1, 2.2);
  leftWall.receiveShadow = true;
  scene.add(leftWall);

  const rightWall = new THREE.Mesh(new THREE.BoxGeometry(0.3, 6.2, 14), materials.concrete);
  rightWall.position.set(5.6, 3.1, 2.2);
  rightWall.receiveShadow = true;
  scene.add(rightWall);

  // Concrete structural pilasters & ceiling I-beams (architectural depth)
  [-3.8, -1.8, 1.8, 3.8].forEach((x) => {
    const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.38, 6.2, 0.42), materials.concrete);
    pilaster.position.set(x, 3.1, -3.65);
    pilaster.receiveShadow = true;
    scene.add(pilaster);
  });

  [-2.6, 0.2, 3.0].forEach((z) => {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(11.4, 0.24, 0.2), materials.rackSteel);
    beam.position.set(0, 4.9, z);
    scene.add(beam);
  });

  // Tall 5 AM steel doorway slit with architectural jambs & soft gradient glow
  const frameMat = new THREE.MeshStandardMaterial({ color: '#111214', metalness: 0.78, roughness: 0.48 });
  const jambL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 4.3, 0.24), frameMat);
  jambL.position.set(2.48, 2.15, -3.72);
  scene.add(jambL);
  const jambR = jambL.clone();
  jambR.position.x = 3.22;
  scene.add(jambR);
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.12, 0.26), frameMat);
  lintel.position.set(2.85, 4.26, -3.72);
  scene.add(lintel);

  const doorwayGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.68, 4.18),
    new THREE.MeshBasicMaterial({
      map: doorTex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  doorwayGlow.position.set(2.85, 2.1, -3.76);
  scene.add(doorwayGlow);

  const shaftMat = createLightShaftMaterial();
  const shaft = new THREE.Mesh(new THREE.ConeGeometry(1.9, 7.6, 32, 1, true), shaftMat);
  shaft.position.set(1.35, 2.05, -1.55);
  shaft.rotation.z = -0.38;
  shaft.rotation.x = 0.28;
  scene.add(shaft);

  // Build Power Rack behind platform
  const rack = buildPowerRack(materials);
  rack.position.set(0, 0, -1.16);
  scene.add(rack);

  // Build hero 2.2m Olympic Barbell using dedicated forged materials
  const heroMaterials = {
    ...materials,
    knurledSteel: materials.barKnurledSteel,
    plateIron: materials.barPlateIron,
    plateRim: materials.barPlateRim,
  };
  const barbell = buildOlympicBarbell(heroMaterials, heatUniform, timeUniform, faceTex20);
  barbell.group.position.set(0, barbell.restHeight, 0.24);
  scene.add(barbell.group);

  // Chalk / Dust motes drifting through the 5 AM shaft of light
  const dustCount = isMobile ? 160 : 380;
  const dustPos = new Float32Array(dustCount * 3);
  const dustScale = new Float32Array(dustCount);
  const dustPhase = new Float32Array(dustCount);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 6.2;
    dustPos[i * 3 + 1] = 0.25 + Math.random() * 3.8;
    dustPos[i * 3 + 2] = -3.1 + Math.random() * 6.2;
    dustScale[i] = 0.4 + Math.random() * 1.4;
    dustPhase[i] = Math.random() * Math.PI * 2;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  dustGeo.setAttribute('aScale', new THREE.BufferAttribute(dustScale, 1));
  dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(dustPhase, 1));
  const dustMat = createDustMaterial(pixelRatio);
  const dust = new THREE.Points(dustGeo, dustMat);
  scene.add(dust);

  // Rising molten forge embers curling upward off BOTH 4-plate stacks at Stop 4 & Stop 5
  const sparkCount = isMobile ? 70 : 180;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkSeed = new Float32Array(sparkCount);
  const sparkSpeed = new Float32Array(sparkCount);
  const sparkSide = new Float32Array(sparkCount);
  for (let i = 0; i < sparkCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    sparkPos[i * 3] = side * (0.7 + Math.random() * 0.24);
    sparkPos[i * 3 + 1] = 0.08 + Math.random() * 0.42;
    sparkPos[i * 3 + 2] = 0.24 + (Math.random() - 0.5) * 0.28;
    sparkSeed[i] = Math.random();
    sparkSpeed[i] = 0.75 + Math.random() * 1.15;
    sparkSide[i] = side;
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.setAttribute('aSeed', new THREE.BufferAttribute(sparkSeed, 1));
  sparkGeo.setAttribute('aSpeed', new THREE.BufferAttribute(sparkSpeed, 1));
  sparkGeo.setAttribute('aSide', new THREE.BufferAttribute(sparkSide, 1));
  const sparksMat = createForgeSparksMaterial(pixelRatio);
  const sparks = new THREE.Points(sparkGeo, sparksMat);
  scene.add(sparks);

  return {
    barbell,
    rack,
    emberMat,
    shaftMat,
    dustMat,
    sparksMat,
    sparks,
    shaft,
    doorwayGlow,
    heatUniform,
    timeUniform,
  };
}
