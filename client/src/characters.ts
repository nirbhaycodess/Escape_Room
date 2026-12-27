import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

/**
 * Single source of truth for character rig facing alignment.
 * All rigs in this module are authored facing local +Z, while player/camera
 * yaw=0 looks along world -Z with forward = (-sin(yaw), 0, -cos(yaw)).
 * Adding MODEL_FORWARD_OFFSET (Math.PI) makes local +Z match forward exactly.
 */
export const MODEL_FORWARD_OFFSET = Math.PI;

export function yawToModelRotationY(yaw: number): number {
  return yaw + MODEL_FORWARD_OFFSET;
}

export function lerpAngle(current: number, target: number, t: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * t;
}

/**
 * Stops visual glows/auras/halos/particles and lays a rig flat on the floor
 * at local y = 0.14 (relative to a parent positioned at floorY).
 */
export function applyCorpsePose(group: THREE.Group, yaw: number): void {
  group.traverse((obj) => {
    if (
      obj instanceof THREE.Points ||
      obj instanceof THREE.PointLight ||
      obj instanceof THREE.SpotLight
    ) {
      obj.visible = false;
      return;
    }
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      const mat = mesh.material as THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | undefined;
      if (
        mesh.geometry instanceof THREE.RingGeometry ||
        (mat && 'blending' in mat && mat.blending === THREE.AdditiveBlending)
      ) {
        mesh.visible = false;
      }
      if (mesh.name.toLowerCase().includes('halo')) {
        mesh.visible = false;
      }
    }
  });
  group.rotation.order = 'YXZ';
  group.rotation.set(-Math.PI / 2, yawToModelRotationY(yaw), 0.18);
  group.position.set(0, 0.14, 0);
  group.scale.set(1, 0.96, 1);
  group.visible = true;
}

export interface AnimationOptions {
  targetPos?: THREE.Vector3 | null;
  flashlightHit?: boolean;
  healActive?: boolean;
  radarActive?: boolean;
  invisibleActive?: boolean;
  freezeActive?: boolean;
  hypnotized?: boolean;
  frozen?: boolean;
  dead?: boolean;
  isLocal?: boolean;
  attacking?: boolean;
  casting?: boolean;
}

export interface CharacterRig {
  group: THREE.Group;
  updateAnimation: (
    speed: number,
    timeSec: number,
    optsOrTarget?: THREE.Vector3 | AnimationOptions | null,
    flashlightHit?: boolean
  ) => void;
  dispose?: () => void;
}

const replicaUniformTime = { value: 0 };

/** Advances the shared spectral scanline/rim pulse uniform for all active Decoy Replicas. */
export function updateReplicaShaderTime(timeSec: number): void {
  replicaUniformTime.value = timeSec;
}

const REPLICA_OVERLAP_NAME_RE = /wing|feather|ribbon|hair|lock|robe|skirt|hem|cape|scarf|halo|sash|coat|tail/i;

/**
 * Apply a spectral hologram material pass to a newly-created (or freshly GLB-upgraded)
 * Survivor rig so every Decoy Replica keeps the owner's exact silhouette, wings, hair,
 * ribbons, and gear while reading clearly as a translucent decoy.
 */
export function applyReplicaVisual(rig: CharacterRig): void {
  rig.group.userData.isReplica = true;
  const spectralTint = new THREE.Color(0x73e6df);
  const trackedClones = (rig.group.userData.replicaClonedMats as THREE.Material[] | undefined) ?? [];
  rig.group.userData.replicaClonedMats = trackedClones;

  rig.group.traverse((obj) => {
    if (obj.userData?.isVfx) {
      obj.visible = false;
      return;
    }
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = false;
    mesh.receiveShadow = false;

    const sourceMaterials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const isOverlapPart = REPLICA_OVERLAP_NAME_RE.test(mesh.name || '') || REPLICA_OVERLAP_NAME_RE.test(obj.parent?.name || '');

    mesh.material = sourceMaterials.map((source) => {
      if (source.userData?.isReplicaClone) {
        return source;
      }
      const material = source.clone() as THREE.Material & {
        color?: THREE.Color;
        emissive?: THREE.Color;
        emissiveIntensity?: number;
        onBeforeCompile?: (shader: THREE.WebGLProgramParametersWithUniforms) => void;
        customProgramCacheKey?: () => string;
      };
      material.userData.isReplicaClone = true;
      material.transparent = true;
      material.opacity = 0.62;
      // Disable depthWrite on overlapping wings/robes/hair/ribbons to eliminate z-fighting
      material.depthWrite = !isOverlapPart && !source.transparent;
      if (material.color instanceof THREE.Color) material.color.lerp(spectralTint, 0.34);
      if (material.emissive instanceof THREE.Color) {
        material.emissive.lerp(spectralTint, 0.36);
        material.emissiveIntensity = Math.min(Math.max(material.emissiveIntensity ?? 0.2, 0.26), 0.58);
      }

      if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshPhysicalMaterial) {
        material.customProgramCacheKey = () => 'escape-room-replica-holo-v1';
        material.onBeforeCompile = (shader) => {
          shader.uniforms.uReplicaTime = replicaUniformTime;
          shader.vertexShader = shader.vertexShader
            .replace(
              '#include <common>',
              '#include <common>\nvarying vec3 vReplicaWorldPos;\nvarying vec3 vReplicaWorldNormal;'
            )
            .replace(
              '#include <worldpos_vertex>',
              '#include <worldpos_vertex>\nvReplicaWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvReplicaWorldNormal = normalize(mat3(modelMatrix) * objectNormal);'
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              '#include <common>\nuniform float uReplicaTime;\nvarying vec3 vReplicaWorldPos;\nvarying vec3 vReplicaWorldNormal;'
            )
            .replace(
              '#include <dithering_fragment>',
              `vec3 rView = normalize(cameraPosition - vReplicaWorldPos);
               float rRim = pow(1.0 - max(dot(normalize(vReplicaWorldNormal), rView), 0.0), 2.4);
               float rScan = 0.5 + 0.5 * sin(vReplicaWorldPos.y * 26.0 - uReplicaTime * 5.2);
               float rBand = 0.06 + 0.14 * rScan;
               gl_FragColor.rgb += vec3(0.32, 0.90, 0.86) * (rRim * 0.55 + rBand * 0.42);
               #include <dithering_fragment>`
            );
        };
        material.needsUpdate = true;
      }

      trackedClones.push(material);
      return material;
    });

    if (isOverlapPart) {
      mesh.renderOrder = 2;
    }
  });
}

interface PBRMaps {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  alphaMap?: THREE.CanvasTexture;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size = 512): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return [c, c.getContext('2d')!];
}

function toTex(c: HTMLCanvasElement, isColor: boolean, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = 2;
  t.generateMipmaps = true;
  if (isColor) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- SHARED HIGH-RES 512x512 PBR TEXTURE GENERATORS ----------

let cachedMetalGold: PBRMaps | null = null;
function getScratchedGoldPBR(): PBRMaps {
  if (cachedMetalGold) return cachedMetalGold;
  const size = 512;
  const rng = mulberry32(901);
  const [ac, a] = makeCanvas(size);
  const [bc, b] = makeCanvas(size);
  const [rc, r] = makeCanvas(size);

  a.fillStyle = '#c89b32';
  a.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  r.fillStyle = '#484848'; // glossy brushed gold (~0.28 roughness)
  r.fillRect(0, 0, size, size);

  // Tarnish & dark patina pockets
  for (let i = 0; i < 180; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 6 + rng() * 26;
    a.fillStyle = `rgba(68, 48, 12, ${0.12 + rng() * 0.24})`;
    a.beginPath();
    a.arc(x, y, rad, 0, Math.PI * 2);
    a.fill();
    r.fillStyle = 'rgba(180,180,180,0.35)';
    r.beginPath();
    r.arc(x, y, rad, 0, Math.PI * 2);
    r.fill();
  }

  // Fine directional scratches that glint in flashlight beams
  for (let i = 0; i < 320; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 14 + rng() * 68;
    const ang = (rng() - 0.5) * Math.PI;
    a.strokeStyle = rng() > 0.5 ? 'rgba(255,232,158,0.45)' : 'rgba(55,38,10,0.45)';
    a.lineWidth = 0.8 + rng() * 1.2;
    b.strokeStyle = rng() > 0.5 ? '#c4c4c4' : '#303030';
    b.lineWidth = a.lineWidth;
    a.beginPath(); b.beginPath();
    a.moveTo(x, y); b.moveTo(x, y);
    a.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    b.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    a.stroke(); b.stroke();
  }

  cachedMetalGold = {
    map: toTex(ac, true, true),
    bumpMap: toTex(bc, false, true),
    roughnessMap: toTex(rc, false, true),
  };
  return cachedMetalGold;
}

function createWovenClothPBR(
  baseHex: string,
  foldDarkHex: string,
  stainHex: string,
  seed: number,
  frayedHem: boolean
): PBRMaps {
  const size = 512;
  const rng = mulberry32(seed);
  const [ac, a] = makeCanvas(size);
  const [bc, b] = makeCanvas(size);
  const [rc, r] = makeCanvas(size);
  const [alC, al] = makeCanvas(size);

  a.fillStyle = baseHex;
  a.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  r.fillStyle = '#dcdcdc';
  r.fillRect(0, 0, size, size);
  al.fillStyle = '#ffffff';
  al.fillRect(0, 0, size, size);

  // Woven warp/weft thread grain
  for (let i = 0; i < size; i += 4) {
    a.fillStyle = i % 8 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.065)';
    a.fillRect(i, 0, 2, size);
    a.fillRect(0, i, size, 2);
    b.fillStyle = i % 8 === 0 ? '#a0a0a0' : '#646464';
    b.fillRect(i, 0, 2, size);
    b.fillRect(0, i, size, 2);
  }

  // Organic vertical cloth fold shading
  for (let x = 0; x < size; x += 2) {
    const wave = Math.sin((x / size) * Math.PI * 10) * 0.5 + 0.5;
    a.fillStyle = `rgba(0,0,0,${(1 - wave) * 0.24})`;
    a.fillRect(x, 0, 2, size);
    b.fillStyle = `rgba(${Math.floor(70 + wave * 115)},${Math.floor(70 + wave * 115)},${Math.floor(70 + wave * 115)},0.25)`;
    b.fillRect(x, 0, 2, size);
  }

  // Ash, grime & damp rot rising from bottom hem
  const dirtGrad = a.createLinearGradient(0, size * 0.55, 0, size);
  dirtGrad.addColorStop(0, 'rgba(0,0,0,0)');
  dirtGrad.addColorStop(1, foldDarkHex);
  a.fillStyle = dirtGrad;
  a.fillRect(0, size * 0.55, size, size * 0.45);

  for (let i = 0; i < 220; i++) {
    const x = rng() * size;
    const y = size * (0.4 + rng() * 0.6);
    const rad = 5 + rng() * 26;
    a.fillStyle = stainHex;
    a.globalAlpha = 0.08 + rng() * 0.16;
    a.beginPath();
    a.arc(x, y, rad, 0, Math.PI * 2);
    a.fill();
  }
  a.globalAlpha = 1;

  // Jagged frayed hem cutouts via alphaMap (alphaTest: 0.4)
  if (frayedHem) {
    al.fillStyle = '#000000';
    for (let x = 0; x < size; x += 3) {
      const n =
        Math.sin(x * 0.09) * 18 +
        Math.sin(x * 0.27 + seed) * 14 +
        rng() * 34;
      const cutY = Math.max(size * 0.72, size - 22 - Math.abs(n));
      al.fillRect(x, cutY, 3, size - cutY);
      // Random moth/rot holes near lower skirt
      if (rng() > 0.94) {
        al.beginPath();
        al.arc(x, size * (0.68 + rng() * 0.18), 4 + rng() * 9, 0, Math.PI * 2);
        al.fill();
      }
    }
  }

  return {
    map: toTex(ac, true, false),
    bumpMap: toTex(bc, false, false),
    roughnessMap: toTex(rc, false, false),
    alphaMap: frayedHem ? toTex(alC, false, false) : undefined,
  };
}

function createPaleNunFacePBR(): PBRMaps {
  const size = 512;
  const rng = mulberry32(1337);
  const [ac, a] = makeCanvas(size);
  const [bc, b] = makeCanvas(size);
  const [rc, r] = makeCanvas(size);

  // Porous death-pale grey-white base with subsurface teal-blue shadow rim
  const base = a.createRadialGradient(256, 236, 36, 256, 256, 270);
  base.addColorStop(0, '#eef2f3');
  base.addColorStop(0.55, '#c2cacd');
  base.addColorStop(0.86, '#626d72');
  base.addColorStop(1, '#15191b');
  a.fillStyle = base;
  a.fillRect(0, 0, size, size);

  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  r.fillStyle = '#b8b8b8'; // ~0.72 skin roughness
  r.fillRect(0, 0, size, size);

  // Fine porous skin grain & blotches
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 0.8 + rng() * 2.4;
    const dark = rng() > 0.45;
    a.fillStyle = dark ? 'rgba(42, 48, 52, 0.08)' : 'rgba(250, 252, 255, 0.08)';
    a.fillRect(x, y, rad, rad);
    b.fillStyle = dark ? 'rgba(92,92,92,0.22)' : 'rgba(155,155,155,0.2)';
    b.fillRect(x, y, rad, rad);
  }

  // Sunken cheekbone & temple hollows
  for (const side of [-1, 1]) {
    const cx = 256 + side * 134;
    const cg = a.createRadialGradient(cx, 326, 14, cx, 326, 92);
    cg.addColorStop(0, 'rgba(16, 20, 24, 0.78)');
    cg.addColorStop(1, 'rgba(16, 20, 24, 0)');
    a.fillStyle = cg;
    a.fillRect(cx - 100, 224, 200, 204);
  }

  // Deep black capillary veins spreading from temples & under eyes
  a.strokeStyle = 'rgba(28, 34, 46, 0.5)';
  b.strokeStyle = '#505050';
  for (let v = 0; v < 22; v++) {
    let vx = v < 11 ? 65 + rng() * 115 : 332 + rng() * 115;
    let vy = 150 + rng() * 180;
    a.lineWidth = 0.9 + rng() * 1.4;
    b.lineWidth = a.lineWidth;
    a.beginPath(); b.beginPath();
    a.moveTo(vx, vy); b.moveTo(vx, vy);
    for (let s = 0; s < 6; s++) {
      vx += (rng() - 0.5) * 32;
      vy += (rng() - 0.2) * 30;
      a.lineTo(vx, vy); b.lineTo(vx, vy);
    }
    a.stroke(); b.stroke();
  }

  // Deep hollow blackened eye sockets + glistening tear tracks (low roughness!)
  for (const side of [-1, 1]) {
    const ex = 256 + side * 82;
    const ey = 208;
    const sg = a.createRadialGradient(ex, ey, 16, ex, ey, 78);
    sg.addColorStop(0, 'rgba(4,4,6,0.98)');
    sg.addColorStop(0.55, 'rgba(10,12,15,0.9)');
    sg.addColorStop(1, 'rgba(10,12,15,0)');
    a.fillStyle = sg;
    a.beginPath();
    a.ellipse(ex, ey, 72, 58, side * 0.14, 0, Math.PI * 2);
    a.fill();

    // Wet dark glossy sclera sheen inside socket
    r.fillStyle = '#303030';
    r.beginPath();
    r.ellipse(ex, ey, 36, 26, 0, 0, Math.PI * 2);
    r.fill();

    // Piercing amber-yellow demonic iris
    const ig = a.createRadialGradient(ex, ey, 5, ex, ey, 26);
    ig.addColorStop(0, '#fef08a');
    ig.addColorStop(0.58, '#eab308');
    ig.addColorStop(1, '#78350f');
    a.fillStyle = ig;
    a.beginPath();
    a.arc(ex, ey, 23, 0, Math.PI * 2);
    a.fill();

    a.fillStyle = '#07070a';
    a.beginPath();
    a.arc(ex, ey, 7.2, 0, Math.PI * 2);
    a.fill();
  }

  // Sculpted angry brow creases + nostrils
  a.strokeStyle = 'rgba(16, 18, 22, 0.8)';
  a.lineWidth = 8;
  a.beginPath();
  a.moveTo(208, 152); a.lineTo(246, 188);
  a.moveTo(304, 152); a.lineTo(266, 188);
  a.stroke();

  b.fillStyle = '#222222';
  a.beginPath();
  a.ellipse(234, 276, 13, 9, -0.35, 0, Math.PI * 2);
  a.ellipse(278, 276, 13, 9, 0.35, 0, Math.PI * 2);
  a.fill();
  a.fillStyle = '#090b0e';
  a.beginPath();
  a.ellipse(234, 276, 13, 9, -0.35, 0, Math.PI * 2);
  a.ellipse(278, 276, 13, 9, 0.35, 0, Math.PI * 2);
  a.fill();

  // Wide screaming black-lipped mouth with glossy wet throat & yellowed fangs
  a.fillStyle = '#080507';
  a.beginPath();
  a.ellipse(256, 386, 68, 84, 0, 0, Math.PI * 2);
  a.fill();
  a.strokeStyle = '#040305';
  a.lineWidth = 22;
  a.stroke();

  r.fillStyle = '#242424'; // wet mouth gloss!
  r.beginPath();
  r.ellipse(256, 386, 66, 82, 0, 0, Math.PI * 2);
  r.fill();

  const tg = a.createRadialGradient(256, 408, 8, 256, 402, 56);
  tg.addColorStop(0, '#991b1b');
  tg.addColorStop(0.65, '#450a0a');
  tg.addColorStop(1, '#080406');
  a.fillStyle = tg;
  a.beginPath();
  a.ellipse(256, 406, 48, 52, 0, 0, Math.PI * 2);
  a.fill();

  a.fillStyle = '#d4aa46';
  for (let i = -3; i <= 3; i++) {
    const tx = 256 + i * 15;
    a.beginPath();
    a.moveTo(tx - 6.5, 320);
    a.lineTo(tx + 6.5, 320);
    a.lineTo(tx + (i % 2 === 0 ? 1 : -1), 350 + (Math.abs(i) === 2 ? 9 : 0));
    a.closePath();
    a.fill();
    a.beginPath();
    a.moveTo(tx - 5.2, 448);
    a.lineTo(tx + 5.2, 448);
    a.lineTo(tx, 424);
    a.closePath();
    a.fill();
  }

  // Deep branching porcelain cracks
  a.strokeStyle = 'rgba(10, 12, 14, 0.9)';
  b.strokeStyle = '#141414';
  a.lineWidth = 3.2;
  b.lineWidth = 4.6;
  const cracks: Array<Array<[number, number]>> = [
    [[292, 22], [280, 76], [268, 120], [256, 174]],
    [[280, 76], [312, 108], [330, 140]],
    [[192, 256], [172, 304], [184, 348]],
    [[324, 248], [350, 298], [336, 342]],
    [[236, 260], [216, 306]],
    [[156, 132], [188, 174]],
    [[364, 108], [334, 156]],
  ];
  for (const path of cracks) {
    a.beginPath(); b.beginPath();
    a.moveTo(path[0][0], path[0][1]);
    b.moveTo(path[0][0], path[0][1]);
    for (let i = 1; i < path.length; i++) {
      a.lineTo(path[i][0], path[i][1]);
      b.lineTo(path[i][0], path[i][1]);
    }
    a.stroke(); b.stroke();
  }

  return {
    map: toTex(ac, true, false),
    bumpMap: toTex(bc, false, false),
    roughnessMap: toTex(rc, false, false),
  };
}

// ---------- SHARED SCULPTED GEOMETRY, SHADERS & PARTICLES ----------

/**
 * Custom Fresnel Rim-Glow ShaderMaterial that outlines the Ghost silhouette
 * in cold ash-blue or blood-crimson at grazing camera angles.
 */
function createFresnelRimMaterial(hexColor: number, power = 2.6, baseIntensity = 0.65): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
      uPower: { value: power },
      uIntensity: { value: baseIntensity },
    },
    vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uPower;
      uniform float uIntensity;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      void main() {
        vec3 n = normalize(vNormalView);
        vec3 v = normalize(vViewPos);
        float rim = pow(1.0 - max(0.0, abs(dot(n, v))), uPower);
        gl_FragColor = vec4(uColor * rim * uIntensity, rim * uIntensity);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });
}

/**
 * Sculpted LatheGeometry robe/skirt with organic vertical pleats & stored base positions
 * for real-time sinusoidal hem rippling during gliding!
 */
interface RipplingSkirt {
  mesh: THREE.Mesh;
  basePos: Float32Array;
  minY: number;
  maxY: number;
}

function buildDrapedRobeLathe(
  profile: Array<[number, number]>,
  radialSegs: number,
  pleatCount: number,
  pleatDepth: number,
  mat: THREE.Material
): RipplingSkirt {
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const ang = Math.atan2(z, x);
    const r = Math.hypot(x, z);
    const fold = Math.sin(ang * pleatCount) * pleatDepth * (1.0 - (y - minY) / Math.max(0.01, maxY - minY));
    const scale = (r + fold) / Math.max(0.001, r);
    pos.setX(i, x * scale);
    pos.setZ(i, z * scale);
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return {
    mesh,
    basePos: new Float32Array(pos.array as Float32Array),
    minY,
    maxY,
  };
}

function rippleSkirt(skirt: RipplingSkirt, timeSec: number, speed: number): void {
  const attr = skirt.mesh.geometry.attributes.position as THREE.BufferAttribute;
  const arr = attr.array as Float32Array;
  const base = skirt.basePos;
  const span = Math.max(0.01, skirt.maxY - skirt.minY);
  const amp = 0.025 + Math.min(0.055, speed * 0.008);
  const freq = 3.2 + Math.min(2.5, speed * 0.35);

  for (let i = 0; i < attr.count; i++) {
    const i3 = i * 3;
    const bx = base[i3];
    const by = base[i3 + 1];
    const bz = base[i3 + 2];
    const weight = Math.pow(1.0 - (by - skirt.minY) / span, 1.8);
    if (weight < 0.04) continue;
    const ang = Math.atan2(bz, bx);
    const wave = Math.sin(timeSec * freq + ang * 4.0 + by * 2.5) * amp * weight;
    arr[i3] = bx + Math.cos(ang) * wave;
    arr[i3 + 2] = bz + Math.sin(ang) * wave;
  }
  attr.needsUpdate = true;
}

/**
 * Articulated monstrous hand with palm + 4 tapered curved claws + thumb!
 */
function buildClawedHand(mat: THREE.Material, side: -1 | 1): THREE.Group {
  const hand = new THREE.Group();
  const palm = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.055), mat);
  palm.castShadow = true;
  palm.receiveShadow = true;
  hand.add(palm);

  for (let f = 0; f < 4; f++) {
    const fx = -0.042 + f * 0.028;
    const claw = new THREE.Mesh(new THREE.ConeGeometry(0.013, 0.13, 5), mat);
    claw.position.set(fx, -0.115, 0.025);
    claw.rotation.x = Math.PI + 0.38;
    claw.castShadow = true;
    hand.add(claw);
  }
  const thumb = new THREE.Mesh(new THREE.ConeGeometry(0.015, 0.1, 5), mat);
  thumb.position.set(side * -0.068, -0.03, 0.032);
  thumb.rotation.set(Math.PI + 0.3, 0, side * 0.65);
  hand.add(thumb);
  return hand;
}

/**
 * Soft drifting dark ash / smoke particles trailing behind the Ghost rig.
 */
function createSmokeTrail(colorHex: number): {
  points: THREE.Points;
  update: (timeSec: number, speed: number) => void;
} {
  const count = 42;
  const pos = new Float32Array(count * 3);
  const seeds = new Float32Array(count);
  const rng = mulberry32(5511);
  for (let i = 0; i < count; i++) {
    seeds[i] = rng();
    pos[i * 3] = (rng() - 0.5) * 0.9;
    pos[i * 3 + 1] = 0.2 + rng() * 2.0;
    pos[i * 3 + 2] = -0.15 - rng() * 1.1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));

  const [c, ctx] = makeCanvas(32);
  const g = ctx.createRadialGradient(16, 16, 2, 16, 16, 15);
  g.addColorStop(0, 'rgba(200,205,212,0.7)');
  g.addColorStop(0.5, 'rgba(60,65,72,0.32)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 32, 32);

  const mat = new THREE.PointsMaterial({
    color: colorHex,
    map: new THREE.CanvasTexture(c),
    size: 0.38,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  return {
    points,
    update(timeSec, speed) {
      mat.opacity = 0.28 + Math.min(0.45, speed * 0.055);
      const arr = geo.attributes.position.array as Float32Array;
      for (let i = 0; i < count; i++) {
        const s = seeds[i];
        const i3 = i * 3;
        const life = (timeSec * (0.45 + speed * 0.08) + s) % 1.0;
        arr[i3] = Math.sin(s * 24 + timeSec * 1.8) * (0.35 + life * 0.45);
        arr[i3 + 1] = 0.15 + life * 2.05;
        arr[i3 + 2] = -0.1 - life * (0.65 + Math.min(1.4, speed * 0.18));
      }
      geo.attributes.position.needsUpdate = true;
    },
  };
}

function applyShadows(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
}

interface CharacterAccent {
  update(timeSec: number, speed: number, activeAmount?: number): void;
  dispose(): void;
}

/**
 * Shared presentation layer for procedural Survivor rigs. It gives each class
 * the same polished, readable finish as the Angel without adding a blocking
 * asset request: a very subtle emissive foot ring that breathes while idle and
 * reacts to that class's ability state.
 */
function createCharacterAccent(group: THREE.Group, colorHex: number, radius: number): CharacterAccent {
  const ringMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.13,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.012, 6, 40), ringMat);
  ring.name = 'character_idle_aura';
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.045;
  group.add(ring);

  return {
    update(timeSec, speed, activeAmount = 0) {
      const movement = Math.min(1, speed * 0.12);
      const pulse = 1 + Math.sin(timeSec * (2.2 + movement * 4.0)) * (0.035 + activeAmount * 0.08);
      ring.scale.set(pulse, pulse, 1);
      ring.rotation.z = timeSec * (0.18 + activeAmount * 1.2);
      ringMat.opacity = 0.1 + movement * 0.04 + activeAmount * 0.2;
    },
    dispose() {
      ring.geometry.dispose();
      ringMat.dispose();
    },
  };
}

// ---------- SHARED DRACO/GLTF LOADER & ANISOTROPY CAP ----------

let characterAnisotropyCap = 2;
export function setCharacterAnisotropyTier(tier: 'low' | 'med' | 'high'): void {
  characterAnisotropyCap = tier === 'low' ? 1 : tier === 'med' ? 2 : 4;
}

const sharedDracoLoader = new DRACOLoader();
sharedDracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
const sharedGltfLoader = new GLTFLoader();
sharedGltfLoader.setDRACOLoader(sharedDracoLoader);

const HEAD_UPPER_RE = /head|hair|face|eye|brow|mouth|band|forehead|mask|neck|hat|cap|hood|veil|wimple/i;

function pickClip(clips: THREE.AnimationClip[], pattern: RegExp): THREE.AnimationClip | null {
  return clips.find((c) => pattern.test(c.name)) ?? null;
}

let nunGhostAssetPromise: Promise<GLTF | null> | null = null;
function getNunGhostAsset(): Promise<GLTF | null> {
  if (nunGhostAssetPromise) return nunGhostAssetPromise;
  nunGhostAssetPromise = new Promise<GLTF | null>((resolve) => {
    sharedGltfLoader.load(
      '/models/nun_ghost.glb',
      (gltf) => resolve(gltf),
      undefined,
      () => resolve(null)
    );
  });
  return nunGhostAssetPromise;
}

// Warm the sole Ghost GLB once on module load
void getNunGhostAsset();

// ---------- THE PALE NUN GHOST RIG (GLB /models/nun_ghost.glb + Procedural Fallback + Smoke + Terror Aura!) ----------

export function createNunGhostRig(): CharacterRig {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  const habitPBR = createWovenClothPBR('#0e1013', 'rgba(4,5,6,0.96)', 'rgba(38,34,28,0.45)', 707, true);
  const wimplePBR = createWovenClothPBR('#d2d0cc', 'rgba(54,48,40,0.68)', 'rgba(84,26,26,0.22)', 717, false);
  const facePBR = createPaleNunFacePBR();
  const goldPBR = getScratchedGoldPBR();

  const habitMat = new THREE.MeshStandardMaterial({
    map: habitPBR.map,
    bumpMap: habitPBR.bumpMap,
    bumpScale: 0.035,
    roughnessMap: habitPBR.roughnessMap,
    alphaMap: habitPBR.alphaMap,
    alphaTest: 0.4,
    roughness: 0.9,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const wimpleMat = new THREE.MeshStandardMaterial({
    map: wimplePBR.map,
    bumpMap: wimplePBR.bumpMap,
    bumpScale: 0.028,
    roughnessMap: wimplePBR.roughnessMap,
    roughness: 0.88,
  });
  const faceMat = new THREE.MeshPhysicalMaterial({
    map: facePBR.map,
    bumpMap: facePBR.bumpMap,
    bumpScale: 0.03,
    roughnessMap: facePBR.roughnessMap,
    roughness: 0.72,
    sheen: 0.35,
    sheenColor: new THREE.Color(0x9fb8c9),
    emissive: 0x1c0608,
    emissiveIntensity: 0.22,
  });
  const skinMat = new THREE.MeshPhysicalMaterial({
    color: 0xbec7cb,
    roughness: 0.74,
    sheen: 0.3,
    sheenColor: new THREE.Color(0x9eb4be),
  });
  const goldMat = new THREE.MeshStandardMaterial({
    map: goldPBR.map,
    bumpMap: goldPBR.bumpMap,
    bumpScale: 0.02,
    roughnessMap: goldPBR.roughnessMap,
    metalness: 0.88,
    roughness: 0.28,
    emissive: 0x422d00,
    emissiveIntensity: 0.25,
  });

  // 1. Sculpted LatheGeometry black habit skirt with vertical folds & rippling tattered hem!
  const skirt = buildDrapedRobeLathe(
    [[0.66, 0.04], [0.52, 0.42], [0.36, 0.96], [0.28, 1.38], [0.42, 1.62], [0.28, 1.78]],
    22,
    10,
    0.055,
    habitMat
  );
  bodyPivot.add(skirt.mesh);

  // Subtle ash-blue / cold spectral Fresnel rim outline around the robe silhouette
  const rimMat = createFresnelRimMaterial(0x90b4d0, 2.7, 0.62);
  const rimRobe = buildDrapedRobeLathe(
    [[0.69, 0.07], [0.55, 0.44], [0.39, 0.98], [0.31, 1.4], [0.45, 1.64], [0.31, 1.8]],
    18,
    6,
    0.03,
    rimMat
  );
  bodyPivot.add(rimRobe.mesh);

  // 2. Stained off-white chest bib / guimpe sculpted cleanly over chest
  const bib = new THREE.Mesh(
    new THREE.LatheGeometry(
      [new THREE.Vector2(0.46, 0.0), new THREE.Vector2(0.4, 0.24), new THREE.Vector2(0.24, 0.56)],
      16
    ),
    wimpleMat
  );
  bib.scale.set(1.02, 1.0, 0.62);
  bib.position.set(0, 1.18, 0.14);
  bodyPivot.add(bib);

  // 3. Ornate scratched-gold rosary chain & pendant cross (glints brilliantly in flashlights!)
  const crossPivot = new THREE.Group();
  crossPivot.position.set(0, 1.64, 0.27);
  const chainL = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.38, 0.018), goldMat);
  chainL.position.set(-0.08, -0.18, 0.04);
  chainL.rotation.z = 0.28;
  const chainR = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.38, 0.018), goldMat);
  chainR.position.set(0.08, -0.18, 0.04);
  chainR.rotation.z = -0.28;
  const crossVert = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.38, 0.034), goldMat);
  crossVert.position.set(0, -0.46, 0.09);
  const crossHoriz = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.056, 0.034), goldMat);
  crossHoriz.position.set(0, -0.39, 0.09);
  crossPivot.add(chainL, chainR, crossVert, crossHoriz);
  bodyPivot.add(crossPivot);

  // 4. Sculpted Head with brow ridge, contoured cheekbones, recessed eye sockets & tracking eyes
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.96, 0);
  bodyPivot.add(headPivot);

  const headCore = new THREE.Mesh(new THREE.SphereGeometry(0.32, 18, 16), habitMat);
  headCore.scale.set(0.95, 1.14, 1.0);
  headPivot.add(headCore);

  // Detailed cracked-white screaming face mesh
  const faceMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.275, 0.245, 0.56, 18, 1, true, -Math.PI * 0.44, Math.PI * 0.88),
    faceMat
  );
  faceMesh.position.set(0, -0.02, 0.07);
  headPivot.add(faceMesh);

  // Sculpted 3D brow ridge & cheekbones for true horror lighting shadows!
  const brow = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.055, 0.09), skinMat);
  brow.position.set(0, 0.115, 0.27);
  headPivot.add(brow);
  for (const side of [-1, 1]) {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), skinMat);
    cheek.scale.set(1.2, 0.72, 0.7);
    cheek.position.set(side * 0.13, -0.02, 0.25);
    headPivot.add(cheek);
  }

  // Reflective glowing yellow catchlight eyes (flare bright white-gold under Survivor flashlight!)
  const eyeGlowMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
  const eyes: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const glowEye = new THREE.Mesh(new THREE.SphereGeometry(0.027, 8, 8), eyeGlowMat);
    glowEye.position.set(side * 0.092, 0.048, 0.325);
    headPivot.add(glowEye);
    eyes.push(glowEye);
  }

  // Stained white wimple headband & chin wrap
  const wimpleBand = new THREE.Mesh(
    new THREE.CylinderGeometry(0.315, 0.31, 0.17, 16, 1, false, -Math.PI * 0.55, Math.PI * 1.1),
    wimpleMat
  );
  wimpleBand.position.set(0, 0.19, 0.03);
  wimpleBand.rotation.x = -0.18;
  headPivot.add(wimpleBand);

  const wimpleWrap = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.22, 0.28), wimpleMat);
  wimpleWrap.position.set(0, -0.26, -0.02);
  headPivot.add(wimpleWrap);

  // Flowing multi-layered tattered black veil with live vertex ripple!
  const veilSkirt = buildDrapedRobeLathe(
    [[0.46, -1.0], [0.42, -0.45], [0.36, 0.05], [0.34, 0.38]],
    14,
    5,
    0.04,
    habitMat
  );
  veilSkirt.mesh.scale.set(1.05, 1.0, 0.85);
  veilSkirt.mesh.position.set(0, 0.02, -0.14);
  headPivot.add(veilSkirt.mesh);

  // 5. Long black habit sleeves with articulated pale clawed hands
  const makeNunArm = (side: -1 | 1) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.42, 1.56, 0);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.18, 0.68, 10), habitMat);
    sleeve.position.set(0, -0.28, 0.1);
    sleeve.rotation.x = -0.32;
    pivot.add(sleeve);
    const hand = buildClawedHand(skinMat, side);
    hand.position.set(0, -0.62, 0.24);
    pivot.add(hand);
    bodyPivot.add(pivot);
    return pivot;
  };
  const leftArmPivot = makeNunArm(-1);
  const rightArmPivot = makeNunArm(1);

  // 6. Drifting ash/smoke trail & subtle floor terror ring
  const smoke = createSmokeTrail(0x2d3336);
  group.add(smoke.points);

  const auraMat = new THREE.MeshBasicMaterial({
    color: 0x991b1b,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.4,
  });
  const aura = new THREE.Mesh(new THREE.RingGeometry(0.68, 0.86, 24), auraMat);
  aura.rotation.x = -Math.PI / 2;
  aura.position.y = 0.03;
  group.add(aura);

  applyShadows(bodyPivot);

  // ---- Optional GLB Upgrade (`/models/nun_ghost.glb`, cached & cloned via SkeletonUtils) ----
  let disposed = false;
  let usingGlb = false;
  let glbRoot: THREE.Object3D | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let activeAction: THREE.AnimationAction | null = null;
  let activeState: 'idle' | 'move' | 'attack' | 'cast' | null = null;
  const actions: Partial<Record<'idle' | 'move' | 'attack' | 'cast', THREE.AnimationAction>> = {};
  const glbMaterials: THREE.Material[] = [];
  const headMeshes: THREE.Mesh[] = [];
  let lastAnimTime = -1;

  const fadeToGhostState = (next: 'idle' | 'move' | 'attack' | 'cast', timeScale = 1.0) => {
    const nextAction =
      actions[next] ??
      (next === 'attack' || next === 'cast' ? actions.move : undefined) ??
      actions.idle;
    if (!nextAction) return;
    nextAction.timeScale = timeScale;
    if (activeState === next && activeAction === nextAction) return;
    nextAction.setLoop(next === 'attack' ? THREE.LoopOnce : THREE.LoopRepeat, next === 'attack' ? 1 : Infinity);
    nextAction.clampWhenFinished = next === 'attack';
    nextAction.reset().play();
    if (activeAction && activeAction !== nextAction) {
      activeAction.crossFadeTo(nextAction, 0.16, true);
    }
    activeAction = nextAction;
    activeState = next;
  };

  void getNunGhostAsset().then((gltf) => {
    if (!gltf || disposed) return;
    const cloned = SkeletonUtils.clone(gltf.scene);

    // Normalize standing height to ~1.82m, centered on X/Z with feet grounded at y = 0
    const box = new THREE.Box3().setFromObject(cloned);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const scale = size.y > 0.05 ? 1.82 / size.y : 1;
    const wrapper = new THREE.Group();
    cloned.scale.setScalar(scale);
    cloned.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    wrapper.add(cloned);

    cloned.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.userData.isSharedAsset = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (HEAD_UPPER_RE.test(mesh.name || '') || HEAD_UPPER_RE.test(node.parent?.name || '')) {
        mesh.userData.isHeadOrUpper = true;
        headMeshes.push(mesh);
      }
      const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const clonedMats = srcMats.map((m) => {
        const cm = m.clone() as THREE.MeshStandardMaterial;
        if (cm.map) {
          cm.map.colorSpace = THREE.SRGBColorSpace;
          cm.map.anisotropy = characterAnisotropyCap;
        }
        if (cm.emissiveMap) {
          cm.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          cm.emissiveMap.anisotropy = characterAnisotropyCap;
        }
        for (const lin of [cm.roughnessMap, cm.metalnessMap, cm.normalMap]) {
          if (lin) {
            lin.colorSpace = THREE.NoColorSpace;
            lin.anisotropy = characterAnisotropyCap;
          }
        }
        glbMaterials.push(cm);
        return cm;
      });
      mesh.material = Array.isArray(mesh.material) ? clonedMats : clonedMats[0];
    });

    while (bodyPivot.children.length > 0) bodyPivot.remove(bodyPivot.children[0]);
    bodyPivot.add(wrapper);
    glbRoot = wrapper;
    usingGlb = true;

    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(wrapper);
      const idleClip = pickClip(gltf.animations, /idle|hover|float|stand/i) ?? gltf.animations[0];
      const moveClip = pickClip(gltf.animations, /walk|run|glide|move|sprint/i);
      const attackClip = pickClip(gltf.animations, /attack|slash|strike|swing|hit/i);
      const castClip = pickClip(gltf.animations, /cast|spell|hypno|teleport/i);
      if (idleClip) actions.idle = mixer.clipAction(idleClip);
      if (moveClip) actions.move = mixer.clipAction(moveClip);
      if (attackClip) actions.attack = mixer.clipAction(attackClip);
      if (castClip) actions.cast = mixer.clipAction(castClip);
      fadeToGhostState('idle', 1.0);
    }
  });

  return {
    group,
    updateAnimation(speed, timeSec, optsOrTarget, flashlightHit) {
      const opts = optsOrTarget && !(optsOrTarget instanceof THREE.Vector3) ? optsOrTarget : null;
      const isFlashHit = opts ? Boolean(opts.flashlightHit) : Boolean(flashlightHit);
      const isFrozen = Boolean(opts?.frozen);
      const isAttacking = Boolean(opts?.attacking);
      const isCasting = Boolean(opts?.casting);
      const isLocal = Boolean(opts?.isLocal);
      const dt = lastAnimTime < 0 ? 0.016 : Math.min(0.1, Math.max(0, timeSec - lastAnimTime));
      lastAnimTime = timeSec;

      for (const hm of headMeshes) {
        hm.visible = !isLocal;
      }

      if (usingGlb) {
        if (mixer) {
          if (isAttacking) fadeToGhostState('attack', 1.15);
          else if (isCasting) fadeToGhostState('cast', 1.0);
          else if (!isFrozen && speed >= 0.15) fadeToGhostState('move', Math.max(0.85, Math.min(1.65, speed / 5.5)));
          else fadeToGhostState('idle', 1.0);
          if (!isFrozen) mixer.update(dt);
        }

        const breath = Math.sin(timeSec * 1.9) * 0.018;
        const burst = !isFrozen && Math.sin(timeSec * 13.7) > 0.965 ? Math.sin(timeSec * 97.0) * 0.12 : 0;

        if (isFrozen) {
          bodyPivot.position.y = 0.04;
          bodyPivot.rotation.set(0, 0, 0);
          bodyPivot.scale.set(1, 1, 1);
          auraMat.color.setHex(0x38bdf8);
          auraMat.opacity = 0.55;
        } else if (isAttacking) {
          // Aggressive forward lunge & slash twist synced with first-person scythe swing
          bodyPivot.position.y = 0.12 + Math.sin(timeSec * 22) * 0.03;
          bodyPivot.rotation.set(0.28, Math.sin(timeSec * 28) * 0.24, Math.sin(timeSec * 18) * 0.08);
          bodyPivot.scale.set(1.03, 1.02, 1.03);
          auraMat.color.setHex(0xf43f5e);
          auraMat.opacity = 0.68;
        } else if (isCasting) {
          // Eerie levitating swell during Teleport / Hypnotize cast
          bodyPivot.position.y = 0.18 + Math.sin(timeSec * 5.0) * 0.07;
          bodyPivot.rotation.set(-0.08, Math.sin(timeSec * 6.0) * 0.08, burst * 0.4);
          bodyPivot.scale.set(1 + breath, 1 + breath * 1.4, 1 + breath);
          auraMat.color.setHex(0xa855f7);
          auraMat.opacity = 0.66;
        } else if (speed >= 0.15) {
          // Predatory 1.5x speed gliding hunt lean + undulating sway
          const freq = 5.4 + Math.min(5.0, speed * 0.55);
          bodyPivot.position.y = 0.09 + Math.abs(Math.sin(timeSec * freq)) * 0.055;
          bodyPivot.rotation.set(
            Math.min(0.26, 0.08 + speed * 0.024),
            Math.cos(timeSec * freq) * 0.05,
            Math.sin(timeSec * freq) * 0.045 + burst * 0.5
          );
          bodyPivot.scale.set(1 + breath * 0.5, 1 + breath, 1 + breath * 0.5);
          auraMat.color.setHex(isFlashHit ? 0xdc2626 : 0x991b1b);
          auraMat.opacity = isFlashHit ? 0.62 : 0.42;
        } else {
          // Idle uncanny hover & breathing with erratic micro-twitch
          bodyPivot.position.y = 0.08 + Math.sin(timeSec * 2.1) * 0.065;
          bodyPivot.rotation.set(
            Math.sin(timeSec * 0.9) * 0.03,
            Math.sin(timeSec * 0.65) * 0.05,
            Math.sin(timeSec * 1.35) * 0.04 + burst
          );
          bodyPivot.scale.set(1 + breath * 0.5, 1 + breath, 1 + breath * 0.5);
          auraMat.color.setHex(isFlashHit ? 0xdc2626 : 0x991b1b);
          auraMat.opacity = isFlashHit ? 0.62 : 0.38;
        }

        // Subtle flashlight hit shudder + icy tint when frozen
        if (isFlashHit && !isFrozen) {
          bodyPivot.position.x = Math.sin(timeSec * 72.0) * 0.022;
        } else {
          bodyPivot.position.x = 0;
        }
        for (const m of glbMaterials) {
          const sm = m as THREE.MeshStandardMaterial;
          if (isFrozen) {
            sm.emissive?.setHex(0x0c4a6e);
            sm.emissiveIntensity = 0.55;
          } else if (isCasting) {
            sm.emissive?.setHex(0x3b0764);
            sm.emissiveIntensity = 0.32;
          } else if (isFlashHit) {
            sm.emissive?.setHex(0x450a0a);
            sm.emissiveIntensity = 0.25;
          } else {
            sm.emissive?.setHex(0x000000);
            sm.emissiveIntensity = 0;
          }
        }
      } else {
        // Procedural Pale Nun fallback while GLB streams in
        const breath = Math.sin(timeSec * 1.9) * 0.016;
        bodyPivot.position.y = 0.1 + Math.sin(timeSec * 2.4) * 0.08;
        bodyPivot.scale.set(1 + breath * 0.5, 1 + breath, 1 + breath * 0.5);

        const burst = Math.sin(timeSec * 13.7) > 0.965 ? Math.sin(timeSec * 97.0) * 0.24 : 0;
        headPivot.rotation.y = Math.sin(timeSec * 0.65) * 0.05;
        headPivot.rotation.z = Math.sin(timeSec * 1.4) * 0.11 + burst;
        headPivot.rotation.x = Math.sin(timeSec * 0.9) * 0.05;
        crossPivot.rotation.z = Math.sin(timeSec * 2.2) * 0.09 + burst * 0.4;

        if (isFlashHit) {
          eyeGlowMat.color.setHex(0xffffff);
          for (const e of eyes) e.scale.setScalar(1.45);
          rimMat.uniforms.uColor.value.setHex(0xdc2626);
          rimMat.uniforms.uIntensity.value = 1.45;
          headPivot.position.x = Math.sin(timeSec * 72.0) * 0.025;
        } else {
          eyeGlowMat.color.setHex(0xfacc15);
          for (const e of eyes) e.scale.setScalar(1.0);
          rimMat.uniforms.uColor.value.setHex(0x90b4d0);
          rimMat.uniforms.uIntensity.value = 0.62;
          headPivot.position.x = 0;
        }

        const reach = speed > 0.2 ? -0.58 + Math.sin(timeSec * 6.5) * 0.16 : -0.2 + Math.sin(timeSec * 1.8) * 0.06;
        leftArmPivot.rotation.x = reach;
        rightArmPivot.rotation.x = reach + Math.sin(timeSec * 2.4) * 0.05;

        rippleSkirt(skirt, timeSec, speed);
        rippleSkirt(rimRobe, timeSec, speed);
        rippleSkirt(veilSkirt, timeSec * 1.2, speed);
      }

      smoke.update(timeSec, isFrozen ? 0 : speed);
      const pulse = 1 + Math.sin(timeSec * (isCasting ? 9.0 : 4.0)) * (isCasting ? 0.18 : 0.1);
      aura.scale.set(pulse, pulse, 1);
    },
    dispose() {
      disposed = true;
      if (mixer) {
        mixer.stopAllAction();
        if (glbRoot) mixer.uncacheRoot(glbRoot);
        mixer = null;
      }
      for (const m of glbMaterials) m.dispose();
      glbMaterials.length = 0;
      smoke.points.geometry.dispose();
      (smoke.points.material as THREE.Material).dispose();
      aura.geometry.dispose();
      auraMat.dispose();
    },
  };
}

// ---------- MEDIC ANGEL SURVIVOR RIG (GLB /models/healer_angel.glb + fallback + emerald heal VFX) ----------

const medicGltfLoader = new GLTFLoader();

// Start the Angel request once and share the parsed result between the local
// player, remote players, and replica rigs.  The procedural rig below remains
// visible and animated while this request is in flight, so gameplay never
// waits for the GLB upgrade.
let medicAngelAssetPromise: Promise<GLTF | null> | null = null;
function getMedicAngelAsset(): Promise<GLTF | null> {
  if (medicAngelAssetPromise) return medicAngelAssetPromise;
  medicAngelAssetPromise = new Promise<GLTF | null>((resolve) => {
    medicGltfLoader.load(
      '/models/healer_angel.glb',
      (gltf) => resolve(gltf),
      undefined,
      () => resolve(null),
    );
  });
  return medicAngelAssetPromise;
}

// Warm the browser cache as soon as the character module is loaded instead of
// waiting until the first Medic is spawned.
void getMedicAngelAsset();

function createMedicFallback(): {
  root: THREE.Group;
  haloPivot: THREE.Group;
  leftWingPivot: THREE.Group;
  rightWingPivot: THREE.Group;
  glowMats: THREE.MeshStandardMaterial[];
} {
  const root = new THREE.Group();
  const robeMat = new THREE.MeshStandardMaterial({ color: 0xe8ebd6, roughness: 0.78 });
  const mintMat = new THREE.MeshStandardMaterial({
    color: 0x59dbb0,
    emissive: 0x10b981,
    emissiveIntensity: 0.25,
    roughness: 0.45,
  });
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xf2b73b,
    emissive: 0x6b4700,
    emissiveIntensity: 0.25,
    metalness: 0.78,
    roughness: 0.3,
  });

  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.44, 0.9, 12), robeMat);
  skirt.position.y = 0.45;
  root.add(skirt);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.26, 0.56, 10), robeMat);
  torso.position.y = 1.12;
  root.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 12), new THREE.MeshStandardMaterial({ color: 0xe89e78, roughness: 0.7 }));
  head.position.y = 1.58;
  root.add(head);

  const haloPivot = new THREE.Group();
  haloPivot.position.set(0, 2.02, -0.02);
  const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.03, 8, 16), goldMat);
  haloPivot.add(haloRing);
  root.add(haloPivot);

  const makeWing = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.14, 1.18, -0.16);
    const w = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.46, 0.05), mintMat);
    w.position.set(side * 0.34, 0.06, 0);
    p.add(w);
    root.add(p);
    return p;
  };
  const leftWingPivot = makeWing(-1);
  const rightWingPivot = makeWing(1);
  applyShadows(root);
  return { root, haloPivot, leftWingPivot, rightWingPivot, glowMats: [mintMat, goldMat] };
}

/**
 * Loads `/models/healer_angel.glb` with exact pivot binding for:
 * - `floating_segmented_halo`, `halo_segment0..11`
 * - `wing_base-1` / `wing_base1` + `outer_feather_*` / `inner_feather_*` / `mint_tip_*`
 * - `left_palm`, `right_palm`, `left_finger0..3`, `right_finger0..3`, `left_forearm`, `right_forearm`
 * Renders a safe procedural kneeling angel fallback immediately while loading or on failure.
 */
export function createMedicAngelRig(): CharacterRig {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  // Start with procedural fallback immediately so character is never invisible
  const fallback = createMedicFallback();
  bodyPivot.add(fallback.root);

  let haloPivot: THREE.Group = fallback.haloPivot;
  let leftWingPivot: THREE.Group = fallback.leftWingPivot;
  let rightWingPivot: THREE.Group = fallback.rightWingPivot;
  let prayerPivot: THREE.Group | null = null;
  let glowMats: THREE.MeshStandardMaterial[] = [...fallback.glowMats];
  const baseEmissive = new Map<THREE.MeshStandardMaterial, { color: THREE.Color; intensity: number }>();
  for (const m of glowMats) {
    baseEmissive.set(m, { color: m.emissive.clone(), intensity: m.emissiveIntensity });
  }
  let healFlare = 0;

  // Expanding ground heal ring + rising emerald light motes attached to the Medic rig
  const healRingMat = new THREE.MeshBasicMaterial({
    color: 0x34d399,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const healRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.72, 32), healRingMat);
  healRing.rotation.x = -Math.PI / 2;
  healRing.position.y = 0.06;
  healRing.visible = false;
  healRing.userData.isVfx = true;
  group.add(healRing);

  const moteCount = 28;
  const motePos = new Float32Array(moteCount * 3);
  const moteSeeds = new Float32Array(moteCount);
  const moteRng = mulberry32(4242);
  for (let i = 0; i < moteCount; i++) {
    moteSeeds[i] = moteRng();
    const ang = moteRng() * Math.PI * 2;
    const rad = 0.35 + moteRng() * 1.4;
    motePos[i * 3] = Math.cos(ang) * rad;
    motePos[i * 3 + 1] = moteRng() * 2.2;
    motePos[i * 3 + 2] = Math.sin(ang) * rad;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    color: 0x6ee7b7,
    size: 0.18,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const motePoints = new THREE.Points(moteGeo, moteMat);
  motePoints.visible = false;
  motePoints.userData.isVfx = true;
  group.add(motePoints);

  // Load stylized floating winged golden-dress healer angel GLB asset
  let ribbonLeftPivot: THREE.Group | null = null;
  let ribbonRightPivot: THREE.Group | null = null;
  let headPivot: THREE.Group | null = null;
  let usingNewHealerGlb = false;
  let disposed = false;
  let glbApplied = false;

  void getMedicAngelAsset().then((gltf) => {
      if (!gltf) return;
      // Ignore late/duplicate GLB callbacks if rig was disposed or already populated
      if (disposed || glbApplied) return;
      glbApplied = true;
      // Each rig gets its own scene graph.  Re-parenting the cached source
      // scene directly would make later Angel rigs steal it from earlier ones.
      const model = gltf.scene.clone(true);
      // Normalize mid-air floating height (head top ~1.92m, tall wing tips ~2.45m, feet hovering at y~0.08)
      const scale = 0.82;
      const modelRoot = new THREE.Group();
      modelRoot.scale.setScalar(scale);
      modelRoot.position.y = 0.04;
      modelRoot.add(model);

      // Re-parent named meshes around exact pivots for fluid wing sweep, ribbon flutter & head bob
      const leftWingLocal = new THREE.Group();
      leftWingLocal.position.set(-0.16, 1.5, -0.14);
      const rightWingLocal = new THREE.Group();
      rightWingLocal.position.set(0.16, 1.5, -0.14);
      const ribLeftLocal = new THREE.Group();
      ribLeftLocal.position.set(-0.21, 0.94, -0.07);
      const ribRightLocal = new THREE.Group();
      ribRightLocal.position.set(-0.14, 0.9, -0.14);
      const headLocal = new THREE.Group();
      headLocal.position.set(0, 1.72, 0.04);

      const moveToPivot = (obj: THREE.Object3D, pivot: THREE.Group) => {
        obj.position.sub(pivot.position);
        pivot.add(obj);
      };

      const toLeftWing: THREE.Object3D[] = [];
      const toRightWing: THREE.Object3D[] = [];
      const toRibL: THREE.Object3D[] = [];
      const toRibR: THREE.Object3D[] = [];
      const toHead: THREE.Object3D[] = [];
      const collectedGlowMats: THREE.MeshStandardMaterial[] = [];

      model.traverse((node) => {
        const name = node.name || '';
        const asMesh = node as THREE.Mesh;
        if (asMesh.isMesh) {
          asMesh.userData.isSharedAsset = true;
          asMesh.castShadow = !group.userData.isReplica;
          asMesh.receiveShadow = !group.userData.isReplica;

          // Clone emissive-controlled materials (dress, wings, eyes) for isolated heal flare
          if (
            (name === 'dress_body' ||
              name === 'left_wing' ||
              name === 'right_wing' ||
              name === 'eye_left' ||
              name === 'eye_right') &&
            asMesh.material
          ) {
            const mat = (asMesh.material as THREE.MeshStandardMaterial).clone();
            asMesh.material = mat;
            collectedGlowMats.push(mat);
            baseEmissive.set(mat, { color: mat.emissive.clone(), intensity: mat.emissiveIntensity });
          }
        }

        if (name === 'left_wing') toLeftWing.push(node);
        else if (name === 'right_wing') toRightWing.push(node);
        else if (name === 'ribbon_left') toRibL.push(node);
        else if (name === 'ribbon_right') toRibR.push(node);
        else if (
          name === 'head' ||
          name === 'hair_bob' ||
          name === 'eye_left' ||
          name === 'eye_right' ||
          name === 'eye_whites'
        ) {
          toHead.push(node);
        }
      });

      for (const n of toLeftWing) moveToPivot(n, leftWingLocal);
      for (const n of toRightWing) moveToPivot(n, rightWingLocal);
      for (const n of toRibL) moveToPivot(n, ribLeftLocal);
      for (const n of toRibR) moveToPivot(n, ribRightLocal);
      for (const n of toHead) moveToPivot(n, headLocal);

      model.add(leftWingLocal, rightWingLocal, ribLeftLocal, ribRightLocal, headLocal);

      bodyPivot.remove(fallback.root);
      bodyPivot.add(modelRoot);
      leftWingPivot = leftWingLocal;
      rightWingPivot = rightWingLocal;
      ribbonLeftPivot = ribLeftLocal;
      ribbonRightPivot = ribRightLocal;
      headPivot = headLocal;
      prayerPivot = null;
      glowMats = collectedGlowMats;
      usingNewHealerGlb = true;
      // Re-apply spectral hologram overlay if this Medic rig belongs to a Decoy Replica!
      if (group.userData.isReplica) {
        applyReplicaVisual(rigHandle);
      }
    });

  const warmGoldFlare = new THREE.Color(0xfde047);

  const rigHandle: CharacterRig = {
    group,
    updateAnimation(speed, timeSec, optsOrTarget) {
      const isReplica = Boolean(group.userData.isReplica);
      const healActive =
        !isReplica &&
        Boolean(optsOrTarget && !(optsOrTarget instanceof THREE.Vector3) && optsOrTarget.healActive);

      healFlare = THREE.MathUtils.lerp(healFlare, healActive ? 1.0 : 0.0, healActive ? 0.22 : 0.08);

      // Graceful mid-air floating glide bob
      bodyPivot.position.y = (0.09 + Math.sin(timeSec * 2.4) * 0.075) + healFlare * 0.14;
      bodyPivot.rotation.x = Math.min(0.14, speed * 0.018);

      if (!usingNewHealerGlb) {
        const haloSpin = 0.7 + healFlare * 2.8;
        haloPivot.rotation.z += haloSpin * 0.016;
        const haloPulse = 1 + Math.sin(timeSec * (healActive ? 9 : 2.8)) * (0.03 + healFlare * 0.08);
        haloPivot.scale.setScalar(haloPulse);
      }

      const flutterFreq = 2.8 + Math.min(4.2, speed * 0.7) + healFlare * 4.5;
      const flutterAmp = 0.11 + Math.min(0.18, speed * 0.025) + healFlare * 0.18;
      const flutter = Math.sin(timeSec * flutterFreq) * flutterAmp;
      leftWingPivot.rotation.y = flutter;
      rightWingPivot.rotation.y = -flutter;

      if (ribbonLeftPivot) {
        ribbonLeftPivot.rotation.x = Math.sin(timeSec * 3.4) * 0.12 + Math.min(0.24, speed * 0.04);
        ribbonLeftPivot.rotation.z = Math.cos(timeSec * 2.7) * 0.07;
      }
      if (ribbonRightPivot) {
        ribbonRightPivot.rotation.x = Math.sin(timeSec * 3.8 + 0.9) * 0.14 + Math.min(0.28, speed * 0.045);
        ribbonRightPivot.rotation.z = Math.sin(timeSec * 2.5) * 0.08;
      }
      if (headPivot) {
        headPivot.rotation.z = Math.sin(timeSec * 1.4) * 0.04;
      }
      if (prayerPivot) {
        prayerPivot.rotation.x = Math.sin(timeSec * 1.8) * 0.035 - healFlare * 0.14;
      }

      // Warm golden-emerald emissive flare on heal!
      for (const mat of glowMats) {
        const base = baseEmissive.get(mat);
        if (!base) continue;
        if (healFlare > 0.02) {
          mat.emissive.copy(base.color).lerp(warmGoldFlare, healFlare * 0.85);
          mat.emissiveIntensity = base.intensity + healFlare * 1.65;
        } else {
          mat.emissive.copy(base.color);
          mat.emissiveIntensity = base.intensity;
        }
      }

      // Expanding ground heal ring + rising emerald motes (never shown on Decoy Replicas)
      healRing.visible = !isReplica && healFlare > 0.03;
      motePoints.visible = !isReplica && healFlare > 0.03;
      if (!isReplica && healFlare > 0.03) {
        const cycle = (timeSec * 0.9) % 1.0;
        const rScale = 0.9 + cycle * 6.2;
        healRing.scale.set(rScale, rScale, 1);
        healRingMat.opacity = (1 - cycle) * 0.68 * healFlare;

        moteMat.opacity = healFlare * 0.9;
        const arr = moteGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < moteCount; i++) {
          const i3 = i * 3;
          const life = (timeSec * 0.9 + moteSeeds[i]) % 1.0;
          arr[i3 + 1] = 0.1 + life * 2.3;
        }
        moteGeo.attributes.position.needsUpdate = true;
      }
    },
    dispose() {
      disposed = true;
      moteGeo.dispose();
      moteMat.dispose();
      healRing.geometry.dispose();
      healRingMat.dispose();
      for (const m of glowMats) m.dispose();
    },
  };
  return rigHandle;
}

// ---------- PIRATE CAPTAIN TRACKER RIG (Tricorn hat, dreads, red-cream sash, brass Ghost compass!) ----------

function createStripedSashTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = '#d8ccb4';
  ctx.fillRect(0, 0, size, size);
  for (let x = 0; x < size; x += 32) {
    ctx.fillStyle = '#8d2b24';
    ctx.fillRect(x, 0, 16, size);
  }
  // Subtle grime & frayed weave
  for (let i = 0; i < size; i += 4) {
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, i, size, 1.5);
  }
  const grad = ctx.createLinearGradient(0, size * 0.65, 0, size);
  grad.addColorStop(0, 'rgba(20,14,10,0)');
  grad.addColorStop(1, 'rgba(20,14,10,0.55)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, size * 0.65, size, size * 0.35);
  return toTex(c, true, false);
}

function createPirateFacePBR(): PBRMaps {
  const size = 256;
  const [ac, a] = makeCanvas(size);
  const [bc, b] = makeCanvas(size);
  const [rc, r] = makeCanvas(size);

  // Warm tanned skin
  const grad = a.createRadialGradient(128, 120, 16, 128, 128, 132);
  grad.addColorStop(0, '#e3b289');
  grad.addColorStop(0.7, '#c78c62');
  grad.addColorStop(1, '#7b4d31');
  a.fillStyle = grad;
  a.fillRect(0, 0, size, size);
  b.fillStyle = '#808080';
  b.fillRect(0, 0, size, size);
  r.fillStyle = '#b4b4b4';
  r.fillRect(0, 0, size, size);

  // Iconic dark kohl-lined mischievous eyes
  for (const side of [-1, 1]) {
    const ex = 128 + side * 38;
    const ey = 104;
    a.fillStyle = 'rgba(20,16,14,0.85)';
    a.beginPath();
    a.ellipse(ex, ey, 22, 16, side * 0.08, 0, Math.PI * 2);
    a.fill();
    a.fillStyle = '#f8fafc';
    a.beginPath();
    a.ellipse(ex, ey, 14, 10, 0, 0, Math.PI * 2);
    a.fill();
    a.fillStyle = '#293236';
    a.beginPath();
    a.arc(ex + 2, ey, 6.2, 0, Math.PI * 2);
    a.fill();
    a.fillStyle = '#09090b';
    a.beginPath();
    a.arc(ex + 2, ey, 3.0, 0, Math.PI * 2);
    a.fill();
    a.fillStyle = '#ffffff';
    a.beginPath();
    a.arc(ex + 4, ey - 2, 1.8, 0, Math.PI * 2);
    a.fill();
    // Expressive dark brow
    a.strokeStyle = '#261a14';
    a.lineWidth = 5;
    a.beginPath();
    a.moveTo(ex - 20, ey - 20 + side * 3);
    a.lineTo(ex + 20, ey - 22 - side * 4);
    a.stroke();
  }

  // Roguish mustache + crooked smirk + goatee
  a.strokeStyle = '#241812';
  a.lineWidth = 6;
  a.lineCap = 'round';
  a.beginPath();
  a.moveTo(128, 152);
  a.quadraticCurveTo(104, 148, 88, 164);
  a.moveTo(128, 152);
  a.quadraticCurveTo(152, 148, 168, 160);
  a.stroke();
  // Sly grin
  a.strokeStyle = '#4a2518';
  a.lineWidth = 3.5;
  a.beginPath();
  a.moveTo(102, 168);
  a.quadraticCurveTo(128, 180, 156, 164);
  a.stroke();
  // Split pirate goatee
  a.fillStyle = '#241812';
  a.beginPath();
  a.moveTo(118, 188);
  a.lineTo(138, 188);
  a.lineTo(128, 224);
  a.closePath();
  a.fill();

  return {
    map: toTex(ac, true, false),
    bumpMap: toTex(bc, false, false),
    roughnessMap: toTex(rc, false, false),
  };
}

/**
 * Stylized Pirate Captain rig for the Tracker class (Ghost radar sense):
 * Tricorn hat, red bandana, beaded dreadlocks, tattered brown frock coat,
 * indigo waistcoat, baldric + brass buckle, striped red/cream sash, and a live Ghost-tracking brass compass.
 */
export function createTrackerPirateRig(): CharacterRig {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  const coatPBR = createWovenClothPBR('#32251d', 'rgba(12,9,7,0.92)', 'rgba(54,42,32,0.38)', 612, true);
  const coatMat = new THREE.MeshStandardMaterial({
    map: coatPBR.map,
    bumpMap: coatPBR.bumpMap,
    bumpScale: 0.03,
    roughnessMap: coatPBR.roughnessMap,
    alphaMap: coatPBR.alphaMap,
    alphaTest: 0.4,
    roughness: 0.88,
    side: THREE.DoubleSide,
  });
  const solidCoatMat = new THREE.MeshStandardMaterial({ color: 0x35271e, roughness: 0.86 });
  const vestMat = new THREE.MeshStandardMaterial({ color: 0x363458, roughness: 0.84 });
  const cuffMat = new THREE.MeshStandardMaterial({ color: 0xd8d0be, roughness: 0.86 });
  const leatherMat = new THREE.MeshStandardMaterial({ color: 0x4b2f1c, roughness: 0.72 });
  const bandanaMat = new THREE.MeshStandardMaterial({ color: 0x8f2822, roughness: 0.86 });
  const sashMat = new THREE.MeshStandardMaterial({
    map: createStripedSashTexture(),
    roughness: 0.88,
    side: THREE.DoubleSide,
  });
  const dreadMat = new THREE.MeshStandardMaterial({ color: 0x2b1e16, roughness: 0.94 });
  const goldPBR = getScratchedGoldPBR();
  const brassMat = new THREE.MeshStandardMaterial({
    map: goldPBR.map,
    roughnessMap: goldPBR.roughnessMap,
    metalness: 0.88,
    roughness: 0.28,
  });
  const facePBR = createPirateFacePBR();
  const faceMat = new THREE.MeshPhysicalMaterial({
    map: facePBR.map,
    bumpMap: facePBR.bumpMap,
    bumpScale: 0.02,
    roughnessMap: facePBR.roughnessMap,
    roughness: 0.7,
    sheen: 0.25,
  });
  const skinMat = new THREE.MeshPhysicalMaterial({ color: 0xd49d72, roughness: 0.72, sheen: 0.2 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x1e1612, roughness: 0.82 });

  // Indigo waistcoat torso + coat shoulders
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.24, 0.68, 12), vestMat);
  torso.position.set(0, 1.18, 0);
  bodyPivot.add(torso);

  // Coat side lapels & back (open front shows indigo waistcoat!)
  const coatBack = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.22), solidCoatMat);
  coatBack.position.set(0, 1.18, -0.14);
  bodyPivot.add(coatBack);
  for (const side of [-1, 1]) {
    const lapel = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.68, 0.28), solidCoatMat);
    lapel.position.set(side * 0.24, 1.18, 0.08);
    lapel.rotation.y = side * -0.25;
    bodyPivot.add(lapel);
  }

  // Flaring tattered frock coat tails (ripples smoothly while moving!)
  const coatSkirt = buildDrapedRobeLathe(
    [[0.52, 0.26], [0.42, 0.56], [0.29, 0.88]],
    18,
    7,
    0.045,
    coatMat
  );
  bodyPivot.add(coatSkirt.mesh);

  // Diagonal leather baldric strap across chest + brass buckle
  const baldric = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.84, 0.06), leatherMat);
  baldric.position.set(0, 1.18, 0.24);
  baldric.rotation.z = 0.62;
  bodyPivot.add(baldric);
  const chestBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.11, 0.05), brassMat);
  chestBuckle.position.set(-0.08, 1.24, 0.27);
  bodyPivot.add(chestBuckle);

  // Wide leather waist belt + brass buckle
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.285, 0.285, 0.12, 14), leatherMat);
  belt.position.set(0, 0.86, 0);
  bodyPivot.add(belt);
  const beltBuckle = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.06), brassMat);
  beltBuckle.position.set(0, 0.86, 0.28);
  bodyPivot.add(beltBuckle);

  // Hanging red-and-cream striped waist sash tails!
  const sashPivot = new THREE.Group();
  sashPivot.position.set(0.18, 0.84, 0.22);
  const sashWrap = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.055, 6, 14), sashMat);
  sashWrap.rotation.x = Math.PI / 2;
  sashWrap.position.set(-0.18, 0.06, -0.22);
  sashPivot.add(sashWrap);
  const sashTailA = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.54, 0.03), sashMat);
  sashTailA.position.set(0.02, -0.26, 0.06);
  sashTailA.rotation.z = 0.16;
  const sashTailB = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.44, 0.03), sashMat);
  sashTailB.position.set(-0.08, -0.22, 0.05);
  sashTailB.rotation.z = -0.14;
  sashPivot.add(sashTailA, sashTailB);
  bodyPivot.add(sashPivot);

  // Head + Tricorn Hat + Red Bandana + Beaded Dreadlocks
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.78, 0.02);
  bodyPivot.add(headPivot);

  const headCore = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), skinMat);
  headCore.scale.set(0.95, 1.08, 1.0);
  headPivot.add(headCore);
  const faceMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.252, 0.23, 0.44, 16, 1, true, -Math.PI * 0.44, Math.PI * 0.88),
    faceMat
  );
  faceMesh.position.set(0, -0.02, 0.03);
  headPivot.add(faceMesh);
  // Nose
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.11, 6), skinMat);
  nose.rotation.x = Math.PI * 0.42;
  nose.position.set(0, -0.02, 0.27);
  headPivot.add(nose);

  // Crimson bandana strip beneath hat
  const bandana = new THREE.Mesh(new THREE.CylinderGeometry(0.275, 0.275, 0.1, 14), bandanaMat);
  bandana.position.set(0, 0.14, 0);
  headPivot.add(bandana);

  // Iconic dark-brown Tricorn Hat (folded upturned triangular brim!)
  const hatGroup = new THREE.Group();
  hatGroup.position.set(0, 0.23, -0.01);
  const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.22, 12), leatherMat);
  crown.position.y = 0.06;
  hatGroup.add(crown);
  for (let side = 0; side < 3; side++) {
    const a = (side * Math.PI * 2) / 3 + Math.PI / 6;
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.075), solidCoatMat);
    flap.position.set(Math.sin(a) * 0.27, 0.08, Math.cos(a) * 0.27);
    flap.rotation.y = a;
    flap.rotation.x = -0.28;
    hatGroup.add(flap);
  }
  // Tiny stitched X mark on front-right brim
  for (const ang of [0.7, -0.7]) {
    const xMark = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.016, 0.02), cuffMat);
    xMark.position.set(0.08, 0.12, 0.34);
    xMark.rotation.z = ang;
    hatGroup.add(xMark);
  }
  headPivot.add(hatGroup);

  // Layered beaded dreadlocks draping down both sides & back
  const dreadsPivot = new THREE.Group();
  const dreadOffsets: Array<[number, number, number]> = [
    [-0.24, -0.04, 0.04], [-0.26, -0.08, -0.06], [-0.22, -0.08, -0.16],
    [-0.14, -0.1, -0.24], [0, -0.12, -0.27], [0.14, -0.1, -0.24],
    [0.22, -0.08, -0.16], [0.26, -0.08, -0.06], [0.24, -0.04, 0.04],
  ];
  for (let i = 0; i < dreadOffsets.length; i++) {
    const [dx, dy, dz] = dreadOffsets[i];
    const len = 0.56 + (i % 3) * 0.12;
    const loc = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.026, len, 7), dreadMat);
    loc.position.set(dx, dy - len * 0.3, dz);
    loc.rotation.z = dx * -0.45;
    dreadsPivot.add(loc);
    if (i % 2 === 0) {
      const bead = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.05, 6), brassMat);
      bead.position.set(dx * 1.06, dy - len * 0.42, dz);
      dreadsPivot.add(bead);
    }
  }
  headPivot.add(dreadsPivot);

  // Arms with wide pirate coat cuffs + gesturing hands
  const makePirateArm = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.36, 1.44, 0.02);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.125, 0.56, 8), solidCoatMat);
    sleeve.position.set(side * 0.04, -0.24, 0.08);
    sleeve.rotation.x = -0.35;
    sleeve.rotation.z = side * -0.18;
    p.add(sleeve);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.095, 0.1, 8), cuffMat);
    cuff.position.set(side * 0.08, -0.48, 0.18);
    cuff.rotation.x = -0.35;
    p.add(cuff);
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.11, 0.06), skinMat);
    hand.position.set(side * 0.09, -0.56, 0.22);
    p.add(hand);
    bodyPivot.add(p);
    return p;
  };
  const leftArmPivot = makePirateArm(-1);
  const rightArmPivot = makePirateArm(1);

  // Antique brass Ghost-Tracking Compass held in right hand!
  const compassPivot = new THREE.Group();
  compassPivot.position.set(0.09, -0.55, 0.3);
  const caseMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.045, 14), brassMat);
  compassPivot.add(caseMesh);
  const dialMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
  const dial = new THREE.Mesh(new THREE.CircleGeometry(0.09, 14), dialMat);
  dial.rotation.x = -Math.PI / 2;
  dial.position.y = 0.024;
  compassPivot.add(dial);
  const needlePivot = new THREE.Group();
  needlePivot.position.y = 0.032;
  const needleMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e });
  const needle = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.095, 4), needleMat);
  needle.rotation.x = Math.PI / 2;
  needle.position.z = 0.038;
  needlePivot.add(needle);
  compassPivot.add(needlePivot);
  rightArmPivot.add(compassPivot);

  // Legs + tall cuffed pirate boots
  const makeBootLeg = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.15, 0.72, 0);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.085, 0.42, 8), dreadMat);
    thigh.position.y = -0.18;
    p.add(thigh);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.09, 0.38, 8), bootMat);
    boot.position.y = -0.5;
    p.add(boot);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.105, 0.1, 8), leatherMat);
    cuff.position.y = -0.34;
    p.add(cuff);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.24), bootMat);
    foot.position.set(0, -0.68, 0.06);
    p.add(foot);
    bodyPivot.add(p);
    return p;
  };
  const leftLegPivot = makeBootLeg(-1);
  const rightLegPivot = makeBootLeg(1);

  // Expanding cyan radar pulse ring when Tracker triggers E!
  const radarRingMat = new THREE.MeshBasicMaterial({
    color: 0x2dd4bf,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const radarRing = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.7, 32), radarRingMat);
  radarRing.rotation.x = -Math.PI / 2;
  radarRing.position.y = 0.05;
  radarRing.visible = false;
  group.add(radarRing);

  applyShadows(bodyPivot);
  let radarFlare = 0;
  const characterAccent = createCharacterAccent(group, 0x2dd4bf, 0.48);

  return {
    group,
    updateAnimation(speed, timeSec, optsOrTarget) {
      const targetPos =
        optsOrTarget && !(optsOrTarget instanceof THREE.Vector3)
          ? optsOrTarget.targetPos ?? null
          : optsOrTarget ?? null;
      const radarOn = Boolean(optsOrTarget && !(optsOrTarget instanceof THREE.Vector3) && optsOrTarget.radarActive);
      radarFlare = THREE.MathUtils.lerp(radarFlare, radarOn ? 1.0 : 0.0, radarOn ? 0.25 : 0.08);
      characterAccent.update(timeSec, speed, radarFlare);

      const swing = speed > 0.2 ? Math.sin(timeSec * 10) * 0.5 : 0;
      leftLegPivot.rotation.x = swing;
      rightLegPivot.rotation.x = -swing;
      leftArmPivot.rotation.x = -0.35 - swing * 0.5;
      rightArmPivot.rotation.x = -0.92 + Math.sin(timeSec * 2.2) * 0.06; // holds compass forward!
      bodyPivot.position.y = speed > 0.2 ? Math.abs(Math.sin(timeSec * 10)) * 0.055 : Math.sin(timeSec * 2.1) * 0.015;

      headPivot.rotation.z = Math.sin(timeSec * 1.6) * 0.055;
      sashPivot.rotation.z = Math.sin(timeSec * 2.8) * 0.08 + Math.min(0.2, speed * 0.03);
      dreadsPivot.rotation.x = Math.min(0.2, speed * 0.03);

      // Rotate brass compass needle straight toward the Ghost when known!
      if (targetPos) {
        const worldAngle = Math.atan2(targetPos.x - group.position.x, targetPos.z - group.position.z);
        needlePivot.rotation.y = worldAngle - group.rotation.y;
        needleMat.color.setHex(radarOn ? 0x2dd4bf : 0xf43f5e);
      } else {
        needlePivot.rotation.y = timeSec * 1.6;
        needleMat.color.setHex(0x94a3b8);
      }

      rippleSkirt(coatSkirt, timeSec, speed);

      radarRing.visible = radarFlare > 0.03;
      if (radarRing.visible) {
        const cycle = (timeSec * 1.15) % 1.0;
        const sc = 0.8 + cycle * 9.5;
        radarRing.scale.set(sc, sc, 1);
        radarRingMat.opacity = (1 - cycle) * 0.65 * radarFlare;
      }
    },
    dispose() {
      characterAccent.dispose();
      radarRing.geometry.dispose();
      radarRingMat.dispose();
    },
  };
}

// ---------- VEIL SHINOBI RIG (Invisibility Survivor — orange/black jacket, spiky blonde hair, headband!) ----------

function createShinobiFaceTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);

  const grad = ctx.createRadialGradient(128, 126, 20, 128, 128, 130);
  grad.addColorStop(0, '#f4c7a1');
  grad.addColorStop(0.75, '#e0ac82');
  grad.addColorStop(1, '#aa7650');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Determined blue eyes + brows
  for (const side of [-1, 1]) {
    const ex = 128 + side * 40;
    const ey = 114;
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.ellipse(ex, ey, 19, 13, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(ex, ey, 8.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(ex, ey, 3.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex + 3, ey - 2.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#332418';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(ex - 22, ey - 18 + side * 2);
    ctx.lineTo(ex + 22, ey - 22 - side * 4);
    ctx.stroke();

    // 3 iconic cheek whisker marks per side
    ctx.strokeStyle = '#3b2416';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    for (let w = -1; w <= 1; w++) {
      const wy = 152 + w * 11;
      ctx.beginPath();
      ctx.moveTo(128 + side * 48, wy);
      ctx.lineTo(128 + side * 86, wy + w * 4);
      ctx.stroke();
    }
  }

  // Confident small smirk
  ctx.strokeStyle = '#6b3a24';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(108, 186);
  ctx.quadraticCurveTo(130, 192, 150, 182);
  ctx.stroke();

  return toTex(c, true, false);
}

function createHeadbandPlateTexture(): THREE.CanvasTexture {
  const size = 128;
  const [c, ctx] = makeCanvas(size);
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#cbd5e1');
  grad.addColorStop(0.5, '#f1f5f9');
  grad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 5;
  ctx.strokeRect(4, 4, size - 8, size - 8);
  // Corner rivets
  ctx.fillStyle = '#475569';
  for (const rx of [16, size - 16]) {
    for (const ry of [18, size - 18]) {
      ctx.beginPath(); ctx.arc(rx, ry, 4.5, 0, Math.PI * 2); ctx.fill();
    }
  }
  // Engraved swirl spiral emblem
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 5;
  ctx.beginPath();
  for (let i = 0; i < 40; i++) {
    const t = i / 39;
    const ang = t * Math.PI * 3.4;
    const rad = 4 + t * 24;
    const px = size / 2 + Math.cos(ang) * rad;
    const py = size / 2 + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  return toTex(c, true, false);
}

/**
 * Cached `/models/survivor_character.glb` loader (supports Draco compression via DRACOLoader).
 * Cloned cleanly via SkeletonUtils.clone() for multiple Survivors & Decoy Replicas without
 * re-fetching or duplicating GPU textures. Falls back silently to procedural Veil Shinobi
 * while streaming in or if loading fails.
 */
let survivorAssetPromise: Promise<GLTF | null> | null = null;
function getSurvivorCharacterAsset(): Promise<GLTF | null> {
  if (survivorAssetPromise) return survivorAssetPromise;
  survivorAssetPromise = new Promise<GLTF | null>((resolve) => {
    sharedGltfLoader.load(
      '/models/survivor_character.glb',
      (gltf) => resolve(gltf),
      undefined,
      () => resolve(null)
    );
  });
  return survivorAssetPromise;
}

// Warm cache on module load so the 12MB GLB streams once in the background
void getSurvivorCharacterAsset();

/**
 * Veil (Invisibility) Survivor rig:
 * Loads & caches `/models/survivor_character.glb` with SkeletonUtils.clone + AnimationMixer
 * (0.16s cross-fade) PLUS a full procedural breathing/sway/stride/lean/stagger motion layer
 * so both animated and static merged `.glb` models move naturally across Floors 0–4 and stairs.
 * Normalized to 1.72m standing height with feet grounded at y=0 and forward aligned to `-Z`.
 */
export function createVeilShinobiRig(): CharacterRig {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  const orangeMat = new THREE.MeshStandardMaterial({ color: 0xea731e, roughness: 0.68 });
  const blackMat = new THREE.MeshStandardMaterial({ color: 0x222327, roughness: 0.78 });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0xf4d33a, roughness: 0.62 });
  const skinMat = new THREE.MeshPhysicalMaterial({ color: 0xebba92, roughness: 0.68, sheen: 0.25 });
  const faceMat = new THREE.MeshPhysicalMaterial({ map: createShinobiFaceTexture(), roughness: 0.66, sheen: 0.2 });
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x262930, roughness: 0.85 });
  const plateMat = new THREE.MeshStandardMaterial({ map: createHeadbandPlateTexture(), metalness: 0.86, roughness: 0.24 });
  const bandageMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.92 });
  const pouchMat = new THREE.MeshStandardMaterial({ color: 0x454337, roughness: 0.86 });
  const sandalMat = new THREE.MeshStandardMaterial({ color: 0x3b382f, roughness: 0.88 });

  const veilMats: THREE.Material[] = [
    orangeMat, blackMat, hairMat, skinMat, faceMat, bandMat, plateMat, bandageMat, pouchMat, sandalMat,
  ];
  for (const m of veilMats) m.transparent = true;

  // High-collar black upper torso + vibrant orange lower jacket + black central zipper stripe
  const lowerJacket = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.255, 0.42, 12), orangeMat);
  lowerJacket.position.set(0, 1.02, 0);
  bodyPivot.add(lowerJacket);
  const waistHem = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.25, 0.08, 12), blackMat);
  waistHem.position.set(0, 0.83, 0);
  bodyPivot.add(waistHem);
  const upperJacket = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.245, 0.34, 12), blackMat);
  upperJacket.position.set(0, 1.38, 0);
  bodyPivot.add(upperJacket);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.165, 0.14, 12), blackMat);
  collar.position.set(0, 1.56, 0);
  bodyPivot.add(collar);
  // Central zipper stripe
  const zip = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.72, 0.04), blackMat);
  zip.position.set(0, 1.18, 0.24);
  bodyPivot.add(zip);
  // Back hip olive tool pouch
  const hipPouch = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.15, 0.11), pouchMat);
  hipPouch.position.set(0.18, 0.84, -0.24);
  bodyPivot.add(hipPouch);

  // Head + spiky golden hair + spiral metal headband + fluttering tails
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.82, 0);
  bodyPivot.add(headPivot);

  const headCore = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), skinMat);
  headCore.scale.set(0.95, 1.05, 0.98);
  headPivot.add(headCore);
  const faceMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.25, 0.23, 0.42, 16, 1, true, -Math.PI * 0.44, Math.PI * 0.88),
    faceMat
  );
  faceMesh.position.set(0, -0.02, 0.03);
  headPivot.add(faceMesh);

  // Headband cloth + shiny spiral metal plate
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.268, 0.265, 0.095, 16), bandMat);
  band.position.set(0, 0.12, 0);
  headPivot.add(band);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.095, 0.035), plateMat);
  plate.position.set(0, 0.12, 0.265);
  headPivot.add(plate);

  // Fluttering headband cloth tails behind head
  const tailPivot = new THREE.Group();
  tailPivot.position.set(0, 0.11, -0.26);
  for (const side of [-1, 1]) {
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.34, 0.018), bandMat);
    tail.position.set(side * 0.08, -0.1, -0.12);
    tail.rotation.set(0.9, 0, side * -0.35);
    tailPivot.add(tail);
  }
  headPivot.add(tailPivot);

  // Iconic spiky golden-yellow hair crown
  const spikes: Array<[number, number, number, number, number, number, number]> = [
    [0, 0.31, 0.02, 0.12, 0.32, 0.08, 0],
    [-0.14, 0.29, 0.04, 0.11, 0.3, 0.1, 0.45],
    [0.14, 0.29, 0.04, 0.11, 0.3, 0.1, -0.45],
    [-0.24, 0.22, 0.02, 0.095, 0.26, 0.12, 0.9],
    [0.24, 0.22, 0.02, 0.095, 0.26, 0.12, -0.9],
    [-0.08, 0.28, -0.14, 0.12, 0.32, -0.55, 0.25],
    [0.08, 0.28, -0.14, 0.12, 0.32, -0.55, -0.25],
    [0, 0.22, -0.22, 0.11, 0.28, -0.95, 0],
    [-0.22, 0.14, -0.14, 0.09, 0.24, -0.6, 0.85],
    [0.22, 0.14, -0.14, 0.09, 0.24, -0.6, -0.85],
    [-0.14, 0.18, 0.2, 0.07, 0.18, 0.95, 0.35],
    [0.14, 0.18, 0.2, 0.07, 0.18, 0.95, -0.35],
  ];
  for (const [x, y, z, r, h, rx, rz] of spikes) {
    const spike = new THREE.Mesh(new THREE.ConeGeometry(r, h, 5), hairMat);
    spike.position.set(x, y, z);
    spike.rotation.set(rx, 0, rz);
    headPivot.add(spike);
  }

  // Arms: black upper sleeve + orange forearm + shoulder emblem badge + fists
  const makeShinobiArm = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.34, 1.46, 0);
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.078, 0.34, 8), blackMat);
    upper.position.y = -0.15;
    p.add(upper);
    const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.078, 0.068, 0.3, 8), orangeMat);
    forearm.position.y = -0.44;
    p.add(forearm);
    const cuff = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.06, 8), blackMat);
    cuff.position.y = -0.58;
    p.add(cuff);
    const fist = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), skinMat);
    fist.position.y = -0.66;
    p.add(fist);
    if (side === -1) {
      // Shoulder metallic spiral badge on left arm
      const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.03, 10), plateMat);
      badge.rotation.z = Math.PI / 2;
      badge.position.set(-0.085, -0.06, 0);
      p.add(badge);
    }
    bodyPivot.add(p);
    return p;
  };
  const leftArmPivot = makeShinobiArm(-1);
  const rightArmPivot = makeShinobiArm(1);

  // Orange ninja pants + white thigh bandage + black kunai holster + open-toed sandals
  const makeShinobiLeg = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.14, 0.8, 0);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.092, 0.56, 10), orangeMat);
    leg.position.y = -0.28;
    p.add(leg);
    if (side === 1) {
      // Right thigh white bandage + strapped black kunai holster pouch
      const wrap = new THREE.Mesh(new THREE.CylinderGeometry(0.112, 0.106, 0.16, 10), bandageMat);
      wrap.position.y = -0.26;
      p.add(wrap);
      const holster = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.19, 0.09), blackMat);
      holster.position.set(0.12, -0.26, 0);
      p.add(holster);
    }
    // Shinobi calf-strapped sandal + exposed toes
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.082, 0.24, 8), sandalMat);
    boot.position.y = -0.62;
    p.add(boot);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.05, 0.24), sandalMat);
    sole.position.set(0, -0.76, 0.06);
    p.add(sole);
    const toes = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.045, 0.07), skinMat);
    toes.position.set(0, -0.74, 0.16);
    p.add(toes);
    bodyPivot.add(p);
    return p;
  };
  const leftLegPivot = makeShinobiLeg(-1);
  const rightLegPivot = makeShinobiLeg(1);

  // Brief Veil invisibility smoke puff particles
  const puffCount = 30;
  const puffPos = new Float32Array(puffCount * 3);
  const puffRng = mulberry32(8282);
  for (let i = 0; i < puffCount; i++) {
    const a = puffRng() * Math.PI * 2;
    const r = 0.2 + puffRng() * 0.65;
    puffPos[i * 3] = Math.cos(a) * r;
    puffPos[i * 3 + 1] = 0.2 + puffRng() * 1.8;
    puffPos[i * 3 + 2] = Math.sin(a) * r;
  }
  const puffGeo = new THREE.BufferGeometry();
  puffGeo.setAttribute('position', new THREE.BufferAttribute(puffPos, 3));
  const puffMat = new THREE.PointsMaterial({
    color: 0x99f6e4,
    size: 0.34,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const puffPoints = new THREE.Points(puffGeo, puffMat);
  puffPoints.visible = false;
  puffPoints.userData.isVfx = true;
  group.add(puffPoints);

  applyShadows(bodyPivot);
  let veilAmount = 0;
  const characterAccent = createCharacterAccent(group, 0x67e8f9, 0.45);

  // ---- Optional GLB Upgrade + AnimationMixer State Machine ----
  let disposed = false;
  let usingGlb = false;
  let glbRoot: THREE.Object3D | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let activeAction: THREE.AnimationAction | null = null;
  let activeState: 'idle' | 'walk' | 'sprint' | 'stun' | 'dead' | null = null;
  const actions: Partial<Record<'idle' | 'walk' | 'sprint' | 'stun' | 'dead', THREE.AnimationAction>> = {};
  const glbMaterials: THREE.Material[] = [];
  const headMeshes: THREE.Mesh[] = [];
  let lastAnimTime = -1;

  const fadeToState = (next: 'idle' | 'walk' | 'sprint' | 'stun' | 'dead', timeScale = 1.0) => {
    const nextAction =
      actions[next] ??
      (next === 'sprint' ? actions.walk : undefined) ??
      (next === 'stun' ? actions.idle : undefined) ??
      actions.idle;
    if (!nextAction) return;
    nextAction.timeScale = timeScale;
    if (activeState === next && activeAction === nextAction) return;
    if (next === 'dead') {
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = true;
    } else {
      nextAction.setLoop(THREE.LoopRepeat, Infinity);
    }
    nextAction.reset().play();
    if (activeAction && activeAction !== nextAction) {
      activeAction.crossFadeTo(nextAction, 0.16, true);
    }
    activeAction = nextAction;
    activeState = next;
  };

  void getSurvivorCharacterAsset().then((gltf) => {
    if (!gltf || disposed) return;
    const cloned = SkeletonUtils.clone(gltf.scene);

    // Normalize standing height to 1.72m, centered on X/Z with feet grounded flush at y = 0
    const box = new THREE.Box3().setFromObject(cloned);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    const scale = size.y > 0.05 ? 1.72 / size.y : 1;
    const wrapper = new THREE.Group();
    cloned.scale.setScalar(scale);
    cloned.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    wrapper.add(cloned);

    cloned.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.userData.isSharedAsset = true;
      mesh.castShadow = !group.userData.isReplica;
      mesh.receiveShadow = !group.userData.isReplica;
      if (HEAD_UPPER_RE.test(mesh.name || '') || HEAD_UPPER_RE.test(node.parent?.name || '')) {
        mesh.userData.isHeadOrUpper = true;
        headMeshes.push(mesh);
      }

      const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const clonedMats = srcMats.map((m) => {
        const cm = m.clone() as THREE.MeshStandardMaterial;
        if (cm.map) {
          cm.map.colorSpace = THREE.SRGBColorSpace;
          cm.map.anisotropy = characterAnisotropyCap;
        }
        if (cm.emissiveMap) {
          cm.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          cm.emissiveMap.anisotropy = characterAnisotropyCap;
        }
        for (const lin of [cm.roughnessMap, cm.metalnessMap, cm.normalMap]) {
          if (lin) {
            lin.colorSpace = THREE.NoColorSpace;
            lin.anisotropy = characterAnisotropyCap;
          }
        }
        // Keep dense static GLB meshes crisp & opaque unless actually turning invisible or acting as a Replica
        cm.transparent = false;
        cm.opacity = 1.0;
        glbMaterials.push(cm);
        return cm;
      });
      mesh.material = Array.isArray(mesh.material) ? clonedMats : clonedMats[0];
    });

    // Clear fallback procedural children and mount the normalized GLB rig
    while (bodyPivot.children.length > 0) bodyPivot.remove(bodyPivot.children[0]);
    bodyPivot.add(wrapper);
    glbRoot = wrapper;
    usingGlb = true;

    if (gltf.animations && gltf.animations.length > 0) {
      mixer = new THREE.AnimationMixer(wrapper);
      const idleClip = pickClip(gltf.animations, /idle|stand|breath/i) ?? gltf.animations[0];
      const walkClip = pickClip(gltf.animations, /walk|jog/i);
      const runClip = pickClip(gltf.animations, /run|sprint/i);
      const stunClip = pickClip(gltf.animations, /stun|hypno|dizz|freeze|hit/i);
      const deadClip = pickClip(gltf.animations, /dead|death|die|fall|collapse/i);
      if (idleClip) actions.idle = mixer.clipAction(idleClip);
      if (walkClip) actions.walk = mixer.clipAction(walkClip);
      if (runClip) actions.sprint = mixer.clipAction(runClip);
      if (stunClip) actions.stun = mixer.clipAction(stunClip);
      if (deadClip) actions.dead = mixer.clipAction(deadClip);
      fadeToState('idle', 1.0);
    }

    if (group.userData.isReplica) {
      applyReplicaVisual(rigHandle);
    }
  });

  const rigHandle: CharacterRig = {
    group,
    updateAnimation(speed, timeSec, optsOrTarget) {
      const opts = optsOrTarget && !(optsOrTarget instanceof THREE.Vector3) ? optsOrTarget : null;
      const invis = Boolean(opts?.invisibleActive);
      const isReplica = Boolean(group.userData.isReplica);
      const isDead = Boolean(opts?.dead);
      const isStunned = Boolean(opts?.hypnotized || opts?.frozen);
      const isLocal = Boolean(opts?.isLocal);
      const dt = lastAnimTime < 0 ? 0.016 : Math.min(0.1, Math.max(0, timeSec - lastAnimTime));
      lastAnimTime = timeSec;

      veilAmount = THREE.MathUtils.lerp(veilAmount, invis && !isDead ? 1.0 : 0.0, 0.14);
      if (!isReplica && !isDead) characterAccent.update(timeSec, speed, veilAmount);

      // Hide local player's head/upper-body meshes from their own FP lens (keep shadows)
      for (const hm of headMeshes) {
        hm.visible = !(isLocal && !isDead);
      }

      if (usingGlb && mixer) {
        if (isDead) {
          fadeToState('dead', 1.0);
          bodyPivot.scale.set(1, 1, 1);
          if (!actions.dead) {
            bodyPivot.rotation.set(-Math.PI / 2, 0, 0.14);
            bodyPivot.position.y = 0.14;
          }
        } else if (isStunned) {
          fadeToState('stun', 1.0);
          bodyPivot.scale.set(1, 1, 1);
          bodyPivot.rotation.set(opts?.frozen ? 0 : 0.08, 0, opts?.frozen ? 0 : Math.sin(timeSec * 4.5) * 0.1);
        } else if (speed >= 5.6) {
          fadeToState('sprint', Math.max(0.85, Math.min(1.6, speed / 6.4)));
          bodyPivot.scale.set(1, 1, 1);
          bodyPivot.rotation.set(0.12, 0, 0);
        } else if (speed >= 0.15) {
          fadeToState('walk', Math.max(0.75, Math.min(1.5, speed / 4.2)));
          bodyPivot.scale.set(1, 1, 1);
          bodyPivot.rotation.set(0.05, 0, 0);
        } else {
          fadeToState('idle', 1.0);
          const breath = Math.sin(timeSec * 2.3);
          bodyPivot.scale.set(1 - breath * 0.005, 1 + breath * 0.012, 1 - breath * 0.005);
          bodyPivot.rotation.set(0, Math.sin(timeSec * 0.85) * 0.03, 0);
        }
        mixer.update(dt);
        if (!isReplica) {
          const opacity = 1.0 - veilAmount * 0.78;
          const makeTrans = veilAmount > 0.01;
          for (const m of glbMaterials) {
            if (m.transparent !== makeTrans) { m.transparent = makeTrans; m.needsUpdate = true; }
            m.opacity = opacity;
          }
        }
      } else if (usingGlb) {
        // Rich procedural motion layer for static/un-animated GLB (idle breathing, stride bob, sprint lean, stagger, corpse!)
        if (isDead) {
          bodyPivot.scale.set(1, 1, 1);
          bodyPivot.rotation.set(0, 0, 0);
          bodyPivot.position.y = 0;
        } else if (isStunned) {
          bodyPivot.scale.set(1, 1, 1);
          bodyPivot.position.y = opts?.frozen ? 0 : Math.sin(timeSec * 2.2) * 0.012;
          bodyPivot.rotation.set(
            opts?.frozen ? 0 : 0.09 + Math.cos(timeSec * 2.1) * 0.04,
            opts?.frozen ? 0 : Math.sin(timeSec * 1.6) * 0.08,
            opts?.frozen ? 0 : Math.sin(timeSec * 4.2) * 0.12
          );
        } else if (speed >= 0.15 && !isReplica) {
          const freq = 6.8 + Math.min(8.2, speed * 1.15);
          const bobAmp = 0.045 + Math.min(0.055, speed * 0.007);
          const rollAmp = 0.032 + Math.min(0.038, speed * 0.005);
          const leanFwd = Math.min(0.24, 0.05 + speed * 0.026);
          bodyPivot.scale.set(1, 1 + Math.sin(timeSec * freq * 2) * 0.012, 1);
          bodyPivot.position.y = Math.abs(Math.sin(timeSec * freq)) * bobAmp;
          bodyPivot.rotation.set(
            leanFwd,
            Math.cos(timeSec * freq) * 0.05,
            Math.sin(timeSec * freq) * rollAmp
          );
        } else {
          // Gentle idle breathing & micro-sway (used both standing still & for Decoy Replicas)
          const breath = Math.sin(timeSec * 2.4);
          bodyPivot.scale.set(1 - breath * 0.006, 1 + breath * 0.015, 1 - breath * 0.006);
          bodyPivot.position.y = Math.sin(timeSec * 2.4) * 0.008;
          bodyPivot.rotation.set(
            0,
            Math.sin(timeSec * 0.9) * 0.04,
            Math.sin(timeSec * 1.4) * 0.022
          );
        }
        if (!isReplica) {
          const opacity = 1.0 - veilAmount * 0.78;
          const makeTrans = veilAmount > 0.01;
          for (const m of glbMaterials) {
            if (m.transparent !== makeTrans) { m.transparent = makeTrans; m.needsUpdate = true; }
            m.opacity = opacity;
          }
        }
      } else {
        // Procedural Veil Shinobi fallback while GLB streams in
        const activeSpeed = isDead || isStunned ? 0 : speed;
        const swing = activeSpeed > 0.15 ? Math.sin(timeSec * 12) * Math.min(0.65, activeSpeed * 0.11) : 0;
        leftLegPivot.rotation.x = swing;
        rightLegPivot.rotation.x = -swing;
        leftArmPivot.rotation.x = activeSpeed > 0.15 ? 0.85 : -swing * 0.4;
        rightArmPivot.rotation.x = activeSpeed > 0.15 ? 0.85 : swing * 0.4;
        bodyPivot.rotation.x = isDead ? -Math.PI / 2 : activeSpeed > 0.15 ? 0.18 : 0;
        bodyPivot.rotation.z = isStunned && !opts?.frozen ? Math.sin(timeSec * 5.0) * 0.1 : 0;
        bodyPivot.position.y = isDead
          ? 0.14
          : activeSpeed > 0.15
            ? Math.abs(Math.sin(timeSec * 12)) * 0.065
            : Math.sin(timeSec * 2.4) * 0.014;
        tailPivot.rotation.x = Math.sin(timeSec * 6.0) * 0.12 + Math.min(0.45, activeSpeed * 0.06);

        if (!isReplica) {
          const opacity = 1.0 - veilAmount * 0.78;
          for (const m of veilMats) m.opacity = opacity;
        }
      }

      puffPoints.visible = !isReplica && !isDead && veilAmount > 0.05;
      if (puffPoints.visible) {
        puffMat.opacity = veilAmount * (0.45 + Math.sin(timeSec * 8) * 0.15);
        puffPoints.rotation.y = timeSec * 2.2;
      }
    },
    dispose() {
      disposed = true;
      if (mixer) {
        mixer.stopAllAction();
        if (glbRoot) mixer.uncacheRoot(glbRoot);
        mixer = null;
      }
      for (const m of glbMaterials) m.dispose();
      glbMaterials.length = 0;
      characterAccent.dispose();
      puffGeo.dispose();
      puffMat.dispose();
    },
  };
  return rigHandle;
}

// ---------- WARDEN ROBO-CAT RIG (Freeze Ghost Survivor — blue cat, red collar, gold bell, 4D pocket!) ----------

function createRoboCatFaceTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);

  // Clean bright white face mask
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, size, size);

  // Subtle soft cheek shade
  const shade = ctx.createRadialGradient(128, 128, 30, 128, 128, 130);
  shade.addColorStop(0, 'rgba(255,255,255,0)');
  shade.addColorStop(1, 'rgba(203,213,225,0.45)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, size, size);

  // Tall white oval eyes with black outlines (left open with glint, right playful wink!)
  for (const side of [-1, 1]) {
    const ex = 128 + side * 26;
    const ey = 66;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.ellipse(ex, ey, 25, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (side === -1) {
      // Open bright eye + glossy glint
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.ellipse(ex + 6, ey + 6, 9, 14, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex + 9, ey + 1, 3.8, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Playful cheerful wink arc
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(ex - 6, ey + 14, 13, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
  }

  // Vertical philtrum line below nose
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(128, 108);
  ctx.lineTo(128, 148);
  ctx.stroke();

  // Wide joyful open red mouth + orange tongue
  ctx.fillStyle = '#d42020';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(58, 140);
  ctx.quadraticCurveTo(128, 162, 198, 140);
  ctx.quadraticCurveTo(192, 232, 128, 232);
  ctx.quadraticCurveTo(64, 232, 58, 140);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Orange rounded tongue inside mouth
  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.ellipse(128, 212, 42, 22, 0, Math.PI, Math.PI * 2, false);
  ctx.quadraticCurveTo(128, 232, 86, 212);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#7c2d12';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 3 whiskers per cheek
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    for (let w = -1; w <= 1; w++) {
      ctx.beginPath();
      ctx.moveTo(128 + side * 40, 114 + w * 12);
      ctx.lineTo(128 + side * 102, 114 + w * 22);
      ctx.stroke();
    }
  }

  return toTex(c, true, false);
}

function createBellyPocketTexture(): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 6;
  // Iconic semicircular front pocket
  ctx.beginPath();
  ctx.arc(128, 126, 86, 0, Math.PI, false);
  ctx.closePath();
  ctx.stroke();
  return toTex(c, true, false);
}

/**
 * Friendly Blue Robot Cat rig for the Warden (Ghost Freeze) Survivor class:
 * Sky-blue rounded body & head, white face with wink & whiskers, red nose,
 * red collar + golden bell (flares icy cyan when freezing!), white belly pocket,
 * round white ball hands/feet, red tail, and frost stasis ring VFX.
 */
export function createWardenRoboCatRig(): CharacterRig {
  const group = new THREE.Group();
  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  const blueMat = new THREE.MeshPhysicalMaterial({ color: 0x0a84cc, roughness: 0.36, sheen: 0.3, sheenColor: new THREE.Color(0x93c5fd) });
  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.42 });
  const redMat = new THREE.MeshPhysicalMaterial({ color: 0xd92121, roughness: 0.28, sheen: 0.25 });
  const goldPBR = getScratchedGoldPBR();
  const bellMat = new THREE.MeshStandardMaterial({
    map: goldPBR.map,
    roughnessMap: goldPBR.roughnessMap,
    color: 0xfacc15,
    metalness: 0.85,
    roughness: 0.24,
    emissive: 0x5c4200,
    emissiveIntensity: 0.2,
  });
  const faceMat = new THREE.MeshStandardMaterial({ map: createRoboCatFaceTexture(), roughness: 0.38 });
  const pocketMat = new THREE.MeshStandardMaterial({ map: createBellyPocketTexture(), roughness: 0.42 });
  const darkLineMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });

  // Rounded blue chubby torso
  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 16), blueMat);
  torso.scale.set(1.0, 1.08, 0.9);
  torso.position.set(0, 0.78, 0);
  bodyPivot.add(torso);

  // White belly circle + 4D pocket curved smoothly across front
  const belly = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 16, 12, -Math.PI * 0.4, Math.PI * 0.8, Math.PI * 0.16, Math.PI * 0.68),
    pocketMat
  );
  belly.rotation.y = Math.PI / 2;
  belly.position.set(0, 0.76, 0.12);
  bodyPivot.add(belly);

  // Bright red collar + golden bell (flares icy cyan when freezing Ghost!)
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.055, 10, 22), redMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 1.15, 0.02);
  bodyPivot.add(collar);

  const bellGroup = new THREE.Group();
  bellGroup.position.set(0, 1.04, 0.36);
  const bell = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 12), bellMat);
  bellGroup.add(bell);
  const bellBand = new THREE.Mesh(new THREE.TorusGeometry(0.106, 0.014, 6, 16), darkLineMat);
  bellBand.rotation.x = Math.PI / 2;
  bellBand.position.y = 0.01;
  bellGroup.add(bellBand);
  const bellDot = new THREE.Mesh(new THREE.SphereGeometry(0.026, 6, 6), darkLineMat);
  bellDot.position.set(0, -0.055, 0.095);
  bellGroup.add(bellDot);
  bodyPivot.add(bellGroup);

  // Little round red tail on back
  const tail = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), redMat);
  tail.position.set(0, 0.56, -0.4);
  bodyPivot.add(tail);

  // Iconic big round blue head + white face mask + glossy red nose
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.56, 0.02);
  bodyPivot.add(headPivot);

  const headBlue = new THREE.Mesh(new THREE.SphereGeometry(0.49, 24, 20), blueMat);
  headBlue.scale.set(1.06, 0.96, 0.96);
  headPivot.add(headBlue);

  const faceDome = new THREE.Mesh(
    new THREE.SphereGeometry(0.435, 22, 18, -Math.PI * 0.42, Math.PI * 0.84, Math.PI * 0.14, Math.PI * 0.72),
    faceMat
  );
  faceDome.rotation.y = Math.PI / 2;
  faceDome.position.set(0, -0.02, 0.095);
  headPivot.add(faceDome);

  // Glossy bright red ball nose
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 10), redMat);
  nose.position.set(0, 0.05, 0.51);
  headPivot.add(nose);
  const noseGlint = new THREE.Mesh(new THREE.SphereGeometry(0.02, 6, 6), whiteMat);
  noseGlint.position.set(0.024, 0.075, 0.57);
  headPivot.add(noseGlint);

  // Stubby blue arms with round white ball hands
  const makeCatArm = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.38, 0.96, 0.04);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.36, 10), blueMat);
    arm.position.set(side * 0.12, -0.08, 0.04);
    arm.rotation.z = side * 0.9;
    p.add(arm);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.115, 12, 10), whiteMat);
    hand.position.set(side * 0.28, -0.18, 0.06);
    p.add(hand);
    bodyPivot.add(p);
    return p;
  };
  const leftArmPivot = makeCatArm(-1);
  const rightArmPivot = makeCatArm(1);

  // Short blue legs + oval flat white feet
  const makeCatLeg = (side: -1 | 1) => {
    const p = new THREE.Group();
    p.position.set(side * 0.2, 0.42, 0);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.12, 0.26, 10), blueMat);
    leg.position.y = -0.13;
    p.add(leg);
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), whiteMat);
    foot.scale.set(0.95, 0.58, 1.35);
    foot.position.set(0, -0.31, 0.06);
    p.add(foot);
    bodyPivot.add(p);
    return p;
  };
  const leftLegPivot = makeCatLeg(-1);
  const rightLegPivot = makeCatLeg(1);

  // Expanding cyan frost stasis ring + ice crystal motes when freezing the Ghost!
  const freezeRingMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const freezeRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.78, 28), freezeRingMat);
  freezeRing.rotation.x = -Math.PI / 2;
  freezeRing.position.y = 0.05;
  freezeRing.visible = false;
  group.add(freezeRing);

  const iceCount = 24;
  const icePos = new Float32Array(iceCount * 3);
  const iceRng = mulberry32(9909);
  for (let i = 0; i < iceCount; i++) {
    const a = iceRng() * Math.PI * 2;
    const r = 0.45 + iceRng() * 1.1;
    icePos[i * 3] = Math.cos(a) * r;
    icePos[i * 3 + 1] = 0.15 + iceRng() * 2.0;
    icePos[i * 3 + 2] = Math.sin(a) * r;
  }
  const iceGeo = new THREE.BufferGeometry();
  iceGeo.setAttribute('position', new THREE.BufferAttribute(icePos, 3));
  const iceMat = new THREE.PointsMaterial({
    color: 0x7dd3fc,
    size: 0.22,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const icePoints = new THREE.Points(iceGeo, iceMat);
  icePoints.visible = false;
  group.add(icePoints);

  applyShadows(bodyPivot);
  let freezeFlare = 0;
  const goldEmissive = new THREE.Color(0x5c4200);
  const iceEmissive = new THREE.Color(0x38bdf8);
  const characterAccent = createCharacterAccent(group, 0x38bdf8, 0.56);

  return {
    group,
    updateAnimation(speed, timeSec, optsOrTarget) {
      const freezing = Boolean(optsOrTarget && !(optsOrTarget instanceof THREE.Vector3) && optsOrTarget.freezeActive);
      freezeFlare = THREE.MathUtils.lerp(freezeFlare, freezing ? 1.0 : 0.0, freezing ? 0.25 : 0.08);
      characterAccent.update(timeSec, speed, freezeFlare);

      const bounce = speed > 0.2 ? Math.abs(Math.sin(timeSec * 10)) * 0.11 : Math.abs(Math.sin(timeSec * 2.4)) * 0.025;
      bodyPivot.position.y = bounce;
      const swing = speed > 0.2 ? Math.sin(timeSec * 10) * 0.55 : 0;
      leftLegPivot.rotation.x = swing;
      rightLegPivot.rotation.x = -swing;
      leftArmPivot.rotation.x = -swing * 0.5 - freezeFlare * 0.65;
      rightArmPivot.rotation.x = swing * 0.5 - freezeFlare * 0.65;
      headPivot.rotation.z = Math.sin(timeSec * 2.0) * 0.06;
      bellGroup.rotation.z = Math.sin(timeSec * (freezeFlare > 0.1 ? 18 : 3.5)) * (0.08 + freezeFlare * 0.25);

      bellMat.emissive.copy(goldEmissive).lerp(iceEmissive, freezeFlare);
      bellMat.emissiveIntensity = 0.2 + freezeFlare * 2.6;

      freezeRing.visible = freezeFlare > 0.03;
      icePoints.visible = freezeFlare > 0.03;
      if (freezeFlare > 0.03) {
        const cycle = (timeSec * 1.1) % 1.0;
        const sc = 0.8 + cycle * 6.5;
        freezeRing.scale.set(sc, sc, 1);
        freezeRingMat.opacity = (1 - cycle) * 0.65 * freezeFlare;
        iceMat.opacity = freezeFlare * 0.9;
        icePoints.rotation.y = timeSec * 1.6;
      }
    },
    dispose() {
      characterAccent.dispose();
      iceGeo.dispose();
      iceMat.dispose();
      freezeRing.geometry.dispose();
      freezeRingMat.dispose();
    },
  };
}
