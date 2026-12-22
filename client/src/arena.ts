import * as THREE from 'three';

export interface WallBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function buildArena(scene: THREE.Scene): WallBox[] {
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(44, 44),
    new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.92 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.85 });
  const wallDefs: Array<[number, number, number, number]> = [
    [0, -22, 44, 1.2],
    [0, 22, 44, 1.2],
    [-22, 0, 1.2, 44],
    [22, 0, 1.2, 44],
    [-8, -6, 7, 1.2],
    [9, 5, 6, 1.2],
    [0, -13, 1.2, 6],
    [-11, 10, 1.2, 7],
  ];

  const boxes: WallBox[] = [];
  for (const [x, z, w, d] of wallDefs) {
    const height = 3.2;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), wallMat);
    mesh.position.set(x, height / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);

    boxes.push({
      minX: x - w / 2,
      maxX: x + w / 2,
      minZ: z - d / 2,
      maxZ: z + d / 2,
    });
  }

  return boxes;
}

export function resolveCircleCollisions(
  pos: THREE.Vector3,
  radius: number,
  boxes: WallBox[]
): void {
  for (const b of boxes) {
    const closestX = Math.max(b.minX, Math.min(pos.x, b.maxX));
    const closestZ = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
    const dx = pos.x - closestX;
    const dz = pos.z - closestZ;
    const distSq = dx * dx + dz * dz;

    if (distSq < radius * radius) {
      const dist = Math.sqrt(distSq) || 0.0001;
      const overlap = radius - dist;
      pos.x += (dx / dist) * overlap;
      pos.z += (dz / dist) * overlap;
    }
  }
}
