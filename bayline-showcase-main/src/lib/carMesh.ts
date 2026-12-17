import * as THREE from 'three';
import type { CarPaint, CarSpec } from '@/data/cars';

export interface CarRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  paintMaterial: THREE.MeshPhysicalMaterial;
  stripeMaterial: THREE.MeshPhysicalMaterial;
  lampFrontMaterial: THREE.MeshStandardMaterial;
  lampRearMaterial: THREE.MeshStandardMaterial;
  wheels: THREE.Group[];
  frontPivots: THREE.Group[];
  paintTargetColor: THREE.Color;
  pressureMeshes: THREE.Mesh[];
  pressureOriginalMaterials: Map<THREE.Mesh, THREE.Material>;
  pressureMaterial: THREE.ShaderMaterial;
}

interface SharedMaterials {
  glass: THREE.MeshPhysicalMaterial;
  chrome: THREE.MeshStandardMaterial;
  rubber: THREE.MeshStandardMaterial;
  tyre: THREE.MeshStandardMaterial;
  rim: THREE.MeshStandardMaterial;
  caliper: THREE.MeshStandardMaterial;
  cabin: THREE.MeshStandardMaterial;
  shadowTex: THREE.Texture;
}

let sharedMats: SharedMaterials | null = null;
let cachedShadingTex: THREE.CanvasTexture | null = null;

function createFloorShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 256, 26, 128, 256, 128);
  grad.addColorStop(0, 'rgba(0,0,0,0.9)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.52)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function createPaintShadingTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 512, 512);

  // Crisp subtle panel seam shading (pseudocode #6)
  ctx.strokeStyle = 'rgba(0,0,0,0.16)';
  ctx.lineWidth = 2;
  for (let x = 64; x < 512; x += 128) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 512);
    ctx.stroke();
  }
  for (let y = 96; y < 512; y += 140) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }

  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.75, 'rgba(238,241,245,1)');
  grad.addColorStop(1, 'rgba(182,188,198,1)');
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function getSharedMaterials(): SharedMaterials {
  if (sharedMats) return sharedMats;
  sharedMats = {
    glass: new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#0a0e14'),
      metalness: 0.12,
      roughness: 0.05,
      transmission: 0.3,
      transparent: true,
      opacity: 0.9,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
      envMapIntensity: 1.6,
    }),
    chrome: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#dce2ea'),
      metalness: 0.94,
      roughness: 0.12,
    }),
    rubber: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#12151b'),
      metalness: 0.14,
      roughness: 0.65,
    }),
    tyre: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#15171c'),
      metalness: 0.04,
      roughness: 0.85,
    }),
    rim: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#b8c0cc'),
      metalness: 0.9,
      roughness: 0.2,
    }),
    caliper: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cc2020'),
      metalness: 0.35,
      roughness: 0.32,
    }),
    cabin: new THREE.MeshStandardMaterial({
      color: new THREE.Color('#181b22'),
      metalness: 0.08,
      roughness: 0.78,
    }),
    shadowTex: createFloorShadowTexture(),
  };
  return sharedMats;
}

function createPressureShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vNormalDir;
      void main() {
        vLocalPos = position;
        vNormalDir = normalize(normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vLocalPos;
      varying vec3 vNormalDir;
      void main() {
        float noseHit = smoothstep(0.35, 2.05, vLocalPos.z) * max(0.0, vNormalDir.z);
        float wingLoad = smoothstep(0.75, 1.25, vLocalPos.y) * step(vLocalPos.z, -1.05);
        float roofSuction = smoothstep(0.82, 1.25, vLocalPos.y) * max(0.0, vNormalDir.y) * (1.0 - step(vLocalPos.z, -1.05));
        float rearWake = smoothstep(-0.75, -2.15, vLocalPos.z);

        float pressure = clamp(0.48 + noseHit * 0.58 + wingLoad * 0.42 - roofSuction * 0.48 - rearWake * 0.28, 0.0, 1.0);

        vec3 lowCol = vec3(0.08, 0.40, 0.96);
        vec3 midCol = vec3(0.84, 0.89, 0.96);
        vec3 highCol = vec3(0.92, 0.16, 0.14);

        vec3 col = pressure < 0.5
          ? mix(lowCol, midCol, pressure * 2.0)
          : mix(midCol, highCol, (pressure - 0.5) * 2.0);

        float shade = 0.68 + 0.32 * max(0.0, dot(vNormalDir, normalize(vec3(0.4, 0.9, 0.5))));
        gl_FragColor = vec4(col * shade, 1.0);
      }
    `,
  });
}

/**
 * Builds a smooth sculpted supercar lower hull by lofting rounded cross-sections
 * from tail (-Z) to nose (+Z), eliminating boxy extrusions.
 */
function buildSculptedBodyGeometry(car: CarSpec): THREE.BufferGeometry {
  const { length, width, height, bodyStyle, openTop } = car.dimensions;
  const halfL = length * 0.5;
  const halfW = width * 0.5;

  // Longitudinal stations t in [0..1] from rear (-halfL) to front (+halfL)
  interface Station {
    t: number;
    wScale: number;
    bottomY: number;
    deckY: number;
    crownY: number;
  }

  const isCompact = bodyStyle === 'compact-coupe';
  const isWedge = bodyStyle === 'mid-wedge' || bodyStyle === 'stealth-wedge' || bodyStyle === 'track-gt';

  const stations: Station[] = [
    { t: 0.0, wScale: 0.78, bottomY: 0.24, deckY: 0.68, crownY: 0.71 },
    { t: 0.06, wScale: 0.92, bottomY: 0.19, deckY: isCompact ? 0.84 : 0.75, crownY: isCompact ? 0.86 : 0.78 },
    { t: 0.18, wScale: 1.0, bottomY: 0.18, deckY: isCompact ? 0.87 : 0.77, crownY: openTop ? 0.8 : height * 0.84 },
    { t: 0.34, wScale: 0.96, bottomY: 0.17, deckY: 0.74, crownY: openTop ? 0.78 : height * 0.96 },
    { t: 0.5, wScale: 0.92, bottomY: 0.17, deckY: 0.71, crownY: openTop ? 0.74 : height },
    { t: 0.66, wScale: 0.95, bottomY: 0.17, deckY: isWedge ? 0.61 : 0.69, crownY: isWedge ? 0.65 : 0.73 },
    { t: 0.82, wScale: 0.98, bottomY: 0.17, deckY: isWedge ? 0.52 : 0.64, crownY: isWedge ? 0.56 : 0.68 },
    { t: 0.93, wScale: 0.88, bottomY: 0.17, deckY: isWedge ? 0.4 : 0.5, crownY: isWedge ? 0.44 : 0.54 },
    { t: 1.0, wScale: 0.64, bottomY: 0.2, deckY: 0.3, crownY: 0.34 },
  ];

  const ringSteps = 20;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let si = 0; si < stations.length; si++) {
    const st = stations[si];
    const z = -halfL + st.t * length;
    const hw = halfW * st.wScale;

    for (let ri = 0; ri <= ringSteps; ri++) {
      const a = (ri / ringSteps) * Math.PI * 2;
      const sx = Math.sin(a);
      const cy = Math.cos(a);

      // Cross-section curve: wide shoulders, tucked lower rocker, gentle dome crown
      const xSign = Math.sign(sx);
      const absX = Math.pow(Math.abs(sx), 0.78);
      const rockerTuck = cy < 0 ? 0.91 : 1.0;
      const x = xSign * absX * hw * rockerTuck;

      let y: number;
      if (cy >= 0) {
        const midY = (st.bottomY + st.deckY) * 0.52;
        y = THREE.MathUtils.lerp(midY, st.crownY, Math.pow(cy, 0.72));
      } else {
        const midY = (st.bottomY + st.deckY) * 0.52;
        y = THREE.MathUtils.lerp(midY, st.bottomY, Math.pow(-cy, 0.7));
      }

      positions.push(x, y, z);
      uvs.push(st.t, ri / ringSteps);
    }
  }

  const rowLen = ringSteps + 1;
  for (let si = 0; si < stations.length - 1; si++) {
    for (let ri = 0; ri < ringSteps; ri++) {
      const a = si * rowLen + ri;
      const b = (si + 1) * rowLen + ri;
      const c = (si + 1) * rowLen + (ri + 1);
      const d = si * rowLen + (ri + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createWheel(radius: number, mats: SharedMaterials, side: number): THREE.Group {
  const g = new THREE.Group();
  const tyreWidth = 0.28;

  const tyreGeo = new THREE.CylinderGeometry(radius, radius, tyreWidth, 32);
  tyreGeo.rotateZ(Math.PI / 2);
  const tyre = new THREE.Mesh(tyreGeo, mats.tyre);
  tyre.name = 'wheel__tyre';
  tyre.castShadow = true;
  g.add(tyre);

  const rimBarrelGeo = new THREE.CylinderGeometry(radius * 0.71, radius * 0.71, tyreWidth * 0.86, 26);
  rimBarrelGeo.rotateZ(Math.PI / 2);
  const rimBarrel = new THREE.Mesh(rimBarrelGeo, mats.rubber);
  rimBarrel.name = 'wheel__rubber';
  g.add(rimBarrel);

  const hubGeo = new THREE.CylinderGeometry(radius * 0.17, radius * 0.17, tyreWidth * 0.92, 16);
  hubGeo.rotateZ(Math.PI / 2);
  const hub = new THREE.Mesh(hubGeo, mats.rim);
  hub.name = 'wheel__rim';
  g.add(hub);

  const outerRingGeo = new THREE.TorusGeometry(radius * 0.68, radius * 0.03, 10, 32);
  outerRingGeo.rotateY(Math.PI / 2);
  const outerRing = new THREE.Mesh(outerRingGeo, mats.rim);
  outerRing.position.x = side * (tyreWidth * 0.42);
  outerRing.name = 'wheel__rim';
  g.add(outerRing);

  for (let i = 0; i < 5; i++) {
    const angle = (i / 5) * Math.PI * 2;
    for (const offset of [-0.085, 0.085]) {
      const spokeGeo = new THREE.BoxGeometry(0.024, radius * 0.56, 0.026);
      const spoke = new THREE.Mesh(spokeGeo, mats.rim);
      const a = angle + offset;
      spoke.position.set(
        side * (tyreWidth * 0.41),
        Math.cos(a) * radius * 0.36,
        Math.sin(a) * radius * 0.36
      );
      spoke.rotation.x = -a;
      spoke.name = 'wheel__rim';
      g.add(spoke);
    }
  }

  const discGeo = new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, 0.03, 22);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, mats.chrome);
  disc.position.x = side * 0.02;
  disc.name = 'disc__chrome';
  g.add(disc);

  const caliperGeo = new THREE.BoxGeometry(0.06, radius * 0.24, radius * 0.14);
  const caliper = new THREE.Mesh(caliperGeo, mats.caliper);
  caliper.position.set(side * 0.04, radius * 0.14, -radius * 0.28);
  caliper.name = 'caliper__caliper';
  g.add(caliper);

  return g;
}

export function buildCarRig(car: CarSpec, initialPaint: CarPaint): CarRig {
  const mats = getSharedMaterials();
  if (!cachedShadingTex) {
    cachedShadingTex = createPaintShadingTexture();
  }

  const root = new THREE.Group();
  root.name = `car_${car.id}`;

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const paintMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(initialPaint.hex),
    map: cachedShadingTex,
    metalness: initialPaint.metalness,
    roughness: initialPaint.roughness,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.65,
  });

  const stripeMaterial = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(initialPaint.stripeHex ?? initialPaint.hex),
    metalness: 0.45,
    roughness: 0.18,
    clearcoat: 0.9,
  });

  const lampFrontMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f7fbff'),
    emissive: new THREE.Color('#e8f2ff'),
    emissiveIntensity: 3.2,
    roughness: 0.1,
  });

  const lampRearMaterial = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#ff1e24'),
    emissive: new THREE.Color('#ff1820'),
    emissiveIntensity: 2.6,
    roughness: 0.12,
  });

  const { length, width, height, wheelbase, wheelRadius, hasWing, openTop, bodyStyle } = car.dimensions;
  const halfL = length * 0.5;
  const halfW = width * 0.5;

  // Sculpted main body shell
  const bodyGeo = buildSculptedBodyGeometry(car);
  const mainBody = new THREE.Mesh(bodyGeo, paintMaterial);
  mainBody.name = 'body__paint';
  mainBody.castShadow = true;
  mainBody.receiveShadow = true;
  bodyGroup.add(mainBody);

  // Smooth aerodynamic greenhouse canopy or cabriolet open cockpit
  if (!openTop) {
    const canopyGeo = new THREE.SphereGeometry(1, 24, 16);
    canopyGeo.scale(width * 0.37, height * 0.25, length * 0.27);
    const canopy = new THREE.Mesh(canopyGeo, mats.glass);
    canopy.position.set(0, height * 0.78, bodyStyle === 'compact-coupe' ? -0.18 : 0.04);
    canopy.name = 'cabin__glass';
    bodyGroup.add(canopy);
  } else {
    // Raked cabrio windshield + open twin-seat interior + roll hoops
    const screenGeo = new THREE.BoxGeometry(width * 0.68, 0.33, 0.05);
    const screen = new THREE.Mesh(screenGeo, mats.glass);
    screen.position.set(0, height * 0.76, 0.38);
    screen.rotation.x = -0.96;
    screen.name = 'windscreen__glass';
    bodyGroup.add(screen);

    const tubGeo = new THREE.BoxGeometry(width * 0.66, 0.2, 1.05);
    const tub = new THREE.Mesh(tubGeo, mats.cabin);
    tub.position.set(0, 0.66, -0.12);
    tub.name = 'interior__cabin';
    bodyGroup.add(tub);

    for (const sx of [-0.3, 0.3]) {
      const seatGeo = new THREE.BoxGeometry(0.32, 0.28, 0.14);
      const seat = new THREE.Mesh(seatGeo, mats.cabin);
      seat.position.set(sx, 0.78, -0.35);
      seat.rotation.x = -0.22;
      seat.name = 'seat__cabin';
      bodyGroup.add(seat);

      const hoopGeo = new THREE.TorusGeometry(0.11, 0.022, 8, 16, Math.PI);
      const hoop = new THREE.Mesh(hoopGeo, mats.chrome);
      hoop.position.set(sx, 0.85, -0.58);
      hoop.name = 'hoop__chrome';
      bodyGroup.add(hoop);
    }
  }

  // Chiron signature C-pillar line or BMW i8/M2 accent sills
  if (car.id === 'chiron') {
    for (const sx of [-halfW * 0.92, halfW * 0.92]) {
      const cGeo = new THREE.TorusGeometry(0.45, 0.03, 10, 26, Math.PI * 1.18);
      cGeo.rotateY(Math.PI / 2);
      const cLine = new THREE.Mesh(cGeo, stripeMaterial);
      cLine.position.set(sx, 0.62, -0.06);
      cLine.name = 'cline__stripe';
      bodyGroup.add(cLine);
    }
  } else if (car.id === 'i8' || car.id === 'm2') {
    for (const sx of [-halfW * 0.92, halfW * 0.92]) {
      const sillGeo = new THREE.BoxGeometry(0.05, 0.1, wheelbase * 0.84);
      const sill = new THREE.Mesh(sillGeo, stripeMaterial);
      sill.position.set(sx, 0.27, 0);
      sill.name = 'sill__stripe';
      bodyGroup.add(sill);
    }
  }

  // Carbon front splitter & rear diffuser
  const splitterGeo = new THREE.BoxGeometry(width * 0.9, 0.045, 0.42);
  const splitter = new THREE.Mesh(splitterGeo, mats.rubber);
  splitter.position.set(0, 0.16, halfL - 0.18);
  splitter.name = 'splitter__rubber';
  bodyGroup.add(splitter);

  const diffuserGeo = new THREE.BoxGeometry(width * 0.86, 0.12, 0.34);
  const diffuser = new THREE.Mesh(diffuserGeo, mats.rubber);
  diffuser.position.set(0, 0.2, -halfL + 0.16);
  diffuser.name = 'diffuser__rubber';
  bodyGroup.add(diffuser);

  // Side aero mirrors & skirts
  for (const sx of [-halfW * 0.94, halfW * 0.94]) {
    const skirtGeo = new THREE.BoxGeometry(0.07, 0.06, wheelbase * 0.78);
    const skirt = new THREE.Mesh(skirtGeo, mats.rubber);
    skirt.position.set(sx, 0.17, 0);
    skirt.name = 'skirt__rubber';
    bodyGroup.add(skirt);

    const mirrorGeo = new THREE.SphereGeometry(0.075, 12, 10);
    mirrorGeo.scale(1.3, 0.65, 1.0);
    const mirror = new THREE.Mesh(mirrorGeo, paintMaterial);
    mirror.position.set(sx * 1.03, 0.72, 0.46);
    mirror.name = 'mirror__paint';
    bodyGroup.add(mirror);
  }

  // Track wing (GT2, Chiron, 911)
  if (hasWing) {
    const wingSpan = width * (car.id === 'gt2' ? 0.95 : 0.82);
    const wingY = car.id === 'gt2' ? 0.96 : 0.88;
    const wingGeo = new THREE.BoxGeometry(wingSpan, 0.036, 0.24);
    const wing = new THREE.Mesh(wingGeo, mats.rubber);
    wing.position.set(0, wingY, -halfL + 0.15);
    wing.rotation.x = 0.08;
    wing.name = 'wing__rubber';
    wing.castShadow = true;
    bodyGroup.add(wing);

    for (const sx of [-wingSpan * 0.32, wingSpan * 0.32]) {
      const pylonGeo = new THREE.BoxGeometry(0.028, 0.2, 0.12);
      const pylon = new THREE.Mesh(pylonGeo, mats.rubber);
      pylon.position.set(sx, wingY - 0.1, -halfL + 0.18);
      pylon.name = 'pylon__rubber';
      bodyGroup.add(pylon);
    }
  }

  // Front LED Headlights
  for (const sx of [-halfW * 0.66, halfW * 0.66]) {
    const hlGeo =
      bodyStyle === 'rear-cabrio'
        ? new THREE.CylinderGeometry(0.095, 0.095, 0.06, 16)
        : new THREE.BoxGeometry(0.24, 0.055, 0.12);
    if (bodyStyle === 'rear-cabrio') hlGeo.rotateX(Math.PI / 2);
    const hl = new THREE.Mesh(hlGeo, lampFrontMaterial);
    hl.position.set(sx, 0.44, halfL - 0.12);
    hl.name = 'headlamp__lamp_front';
    bodyGroup.add(hl);
  }

  // Rear LED Taillight signature
  if (bodyStyle === 'rear-cabrio' || bodyStyle === 'hyper-gt' || bodyStyle === 'track-gt') {
    const barGeo = new THREE.BoxGeometry(width * 0.76, 0.04, 0.06);
    const bar = new THREE.Mesh(barGeo, lampRearMaterial);
    bar.position.set(0, 0.6, -halfL + 0.04);
    bar.name = 'taillamp__lamp_rear';
    bodyGroup.add(bar);
  } else {
    for (const sx of [-halfW * 0.58, halfW * 0.58]) {
      const tlGeo = new THREE.BoxGeometry(0.3, 0.055, 0.06);
      const tl = new THREE.Mesh(tlGeo, lampRearMaterial);
      tl.position.set(sx, 0.58, -halfL + 0.04);
      tl.name = 'taillamp__lamp_rear';
      bodyGroup.add(tl);
    }
  }

  // Quad exhaust tips
  for (const sx of [-0.38, -0.27, 0.27, 0.38]) {
    const tipGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.1, 14);
    tipGeo.rotateX(Math.PI / 2);
    const tip = new THREE.Mesh(tipGeo, mats.chrome);
    tip.position.set(sx, 0.24, -halfL + 0.02);
    tip.name = 'exhaust__chrome';
    bodyGroup.add(tip);
  }

  // 4 Wheels
  const wheels: THREE.Group[] = [];
  const frontPivots: THREE.Group[] = [];
  const wheelCoords: Array<{ x: number; z: number; isFront: boolean; side: number }> = [
    { x: halfW * 0.85, z: wheelbase * 0.5, isFront: true, side: 1 },
    { x: -halfW * 0.85, z: wheelbase * 0.5, isFront: true, side: -1 },
    { x: halfW * 0.87, z: -wheelbase * 0.5, isFront: false, side: 1 },
    { x: -halfW * 0.87, z: -wheelbase * 0.5, isFront: false, side: -1 },
  ];

  for (const wc of wheelCoords) {
    const pivot = new THREE.Group();
    pivot.position.set(wc.x, wheelRadius, wc.z);
    const w = createWheel(wheelRadius, mats, wc.side);
    pivot.add(w);
    root.add(pivot);
    wheels.push(w);
    if (wc.isFront) frontPivots.push(pivot);
  }

  // Soft floor contact shadow plane
  const shadowGeo = new THREE.PlaneGeometry(width * 1.38, length * 1.24);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: mats.shadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.75,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.position.y = 0.008;
  shadowPlane.name = 'shadow__ground';
  root.add(shadowPlane);

  const pressureMeshes: THREE.Mesh[] = [];
  const pressureOriginalMaterials = new Map<THREE.Mesh, THREE.Material>();
  bodyGroup.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh &&
      (obj.name.endsWith('__paint') || obj.name.endsWith('__stripe'))
    ) {
      pressureMeshes.push(obj);
      pressureOriginalMaterials.set(obj, obj.material as THREE.Material);
    }
  });

  const pressureMaterial = createPressureShaderMaterial();

  return {
    root,
    bodyGroup,
    paintMaterial,
    stripeMaterial,
    lampFrontMaterial,
    lampRearMaterial,
    wheels,
    frontPivots,
    paintTargetColor: new THREE.Color(initialPaint.hex),
    pressureMeshes,
    pressureOriginalMaterials,
    pressureMaterial,
  };
}

export function applyPaintToRig(rig: CarRig, paint: CarPaint, instant = false): void {
  rig.paintTargetColor.set(paint.hex);
  rig.paintMaterial.metalness = paint.metalness;
  rig.paintMaterial.roughness = paint.roughness;
  rig.stripeMaterial.color.set(paint.stripeHex ?? paint.hex);
  if (instant) {
    rig.paintMaterial.color.copy(rig.paintTargetColor);
  }
}

export function stepPaintGlide(rig: CarRig, dt: number): void {
  const factor = 1 - Math.exp(-7.5 * dt);
  rig.paintMaterial.color.lerp(rig.paintTargetColor, factor);
}

export function setRigHeadlights(rig: CarRig, on: boolean): void {
  rig.lampFrontMaterial.emissiveIntensity = on ? 3.2 : 0.12;
  rig.lampRearMaterial.emissiveIntensity = on ? 2.6 : 0.18;
}

export function setRigPressureView(rig: CarRig, enabled: boolean): void {
  for (const mesh of rig.pressureMeshes) {
    mesh.material = enabled
      ? rig.pressureMaterial
      : rig.pressureOriginalMaterials.get(mesh) ?? rig.paintMaterial;
  }
}

export function getCarSideSvgDataUrl(car: CarSpec, paint: CarPaint): string {
  const isCabrio = car.dimensions.openTop;
  const hasWing = car.dimensions.hasWing;
  const accent = paint.stripeHex ?? paint.hex;
  const roofPath = isCabrio
    ? 'M 64 56 L 96 56 L 122 39 L 138 52'
    : 'M 46 56 Q 76 32 118 35 Q 144 43 160 54';

  const wingSvg = hasWing
    ? `<path d="M 22 44 L 40 46 L 38 56 L 32 56 L 32 47 L 20 46 Z" fill="#181c22"/>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 90">
    <ellipse cx="110" cy="76" rx="88" ry="6" fill="rgba(0,0,0,0.45)"/>
    ${wingSvg}
    <path d="M 24 63 L 26 52 Q 44 48 64 52 ${roofPath.replace('M ', 'L ')} L 188 57 Q 198 61 196 67 L 172 68 A 14 14 0 0 0 144 68 L 76 68 A 14 14 0 0 0 48 68 L 24 66 Z" fill="${paint.hex}" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
    <path d="M 78 52 Q 96 38 122 39 L 144 52 Z" fill="#10151d" opacity="0.88"/>
    <rect x="78" y="61" width="62" height="4" rx="2" fill="${accent}" opacity="0.85"/>
    <circle cx="62" cy="67" r="12.5" fill="#14171c" stroke="#aeb6c2" stroke-width="2.5"/>
    <circle cx="62" cy="67" r="5" fill="#aeb6c2"/>
    <circle cx="158" cy="67" r="12.5" fill="#14171c" stroke="#aeb6c2" stroke-width="2.5"/>
    <circle cx="158" cy="67" r="5" fill="#aeb6c2"/>
    <rect x="184" y="56" width="10" height="3.5" rx="1.5" fill="#f3f8ff"/>
    <rect x="24" y="53" width="8" height="3" rx="1" fill="#ff2a2a"/>
  </svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
