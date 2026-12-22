import * as THREE from 'three';

export interface CharacterRig {
  group: THREE.Group;
  updateAnimation: (speed: number, timeSec: number) => void;
}

export function createSurvivorRig(): CharacterRig {
  const group = new THREE.Group();

  const jacketMat = new THREE.MeshStandardMaterial({ color: 0x3b5978, roughness: 0.7 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xd9b394, roughness: 0.65 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.85 });

  // Torso
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.9, 0.42), jacketMat);
  torso.position.y = 1.05;
  torso.castShadow = true;
  group.add(torso);

  // Head + visor accent so facing direction is obvious
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 14), skinMat);
  head.position.y = 1.82;
  head.castShadow = true;
  group.add(head);

  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.11, 0.12),
    new THREE.MeshStandardMaterial({ color: 0x93c5fd, emissive: 0x2563eb, emissiveIntensity: 0.8 })
  );
  visor.position.set(0, 1.84, 0.24);
  group.add(visor);

  // Flashlight prop in right hand (+Z is forward)
  const torch = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.42, 8), darkMat);
  torch.rotation.x = Math.PI / 2;
  torch.position.set(0.46, 1.12, 0.34);
  group.add(torch);

  // Pivoted limbs for walk cycle
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.5, 1.42, 0);
  const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.68, 0.22), jacketMat);
  leftArm.position.y = -0.3;
  leftArm.castShadow = true;
  leftArmPivot.add(leftArm);
  group.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(0.5, 1.42, 0);
  const rightArm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.68, 0.22), jacketMat);
  rightArm.position.y = -0.3;
  rightArm.castShadow = true;
  rightArmPivot.add(rightArm);
  group.add(rightArmPivot);

  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(-0.2, 0.62, 0);
  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.62, 0.28), darkMat);
  leftLeg.position.y = -0.31;
  leftLeg.castShadow = true;
  leftLegPivot.add(leftLeg);
  group.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(0.2, 0.62, 0);
  const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.62, 0.28), darkMat);
  rightLeg.position.y = -0.31;
  rightLeg.castShadow = true;
  rightLegPivot.add(rightLeg);
  group.add(rightLegPivot);

  return {
    group,
    updateAnimation(speed, timeSec) {
      const swing = speed > 0.2 ? Math.sin(timeSec * 11) * 0.55 : 0;
      leftLegPivot.rotation.x = swing;
      rightLegPivot.rotation.x = -swing;
      leftArmPivot.rotation.x = -swing * 0.7;
      rightArmPivot.rotation.x = -0.35; // holds flashlight forward
      group.position.y = speed > 0.2 ? Math.abs(Math.sin(timeSec * 11)) * 0.06 : 0;
    },
  };
}

export function createGhostRig(): CharacterRig {
  const group = new THREE.Group();

  const cloakMat = new THREE.MeshStandardMaterial({
    color: 0x260910,
    emissive: 0x6b0f1d,
    emissiveIntensity: 1.25,
    roughness: 0.4,
    transparent: true,
    opacity: 0.92,
  });

  // Floating cloak body
  const cloak = new THREE.Mesh(new THREE.ConeGeometry(0.78, 1.85, 10, 1, true), cloakMat);
  cloak.material.side = THREE.DoubleSide;
  cloak.position.y = 1.05;
  group.add(cloak);

  // Hooded head
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.38, 14, 14), cloakMat);
  hood.position.y = 1.98;
  group.add(hood);

  // Glowing eyes
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xff4d6d });
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
  const eyeR = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
  eyeL.position.set(-0.14, 2.0, 0.31);
  eyeR.position.set(0.14, 2.0, 0.31);
  group.add(eyeL, eyeR);

  // Floating halo ring
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.45, 0.035, 8, 24),
    new THREE.MeshBasicMaterial({ color: 0xff2a44 })
  );
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 2.55;
  group.add(halo);

  // Ground terror ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 0.92, 24),
    new THREE.MeshBasicMaterial({ color: 0xd91c3a, side: THREE.DoubleSide, transparent: true, opacity: 0.55 })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.04;
  group.add(ring);

  return {
    group,
    updateAnimation(speed, timeSec) {
      group.position.y = 0.18 + Math.sin(timeSec * 3.2) * 0.14;
      halo.rotation.z = timeSec * 1.4;
      const pulse = 1 + Math.sin(timeSec * 5) * (speed > 0.2 ? 0.16 : 0.06);
      ring.scale.set(pulse, pulse, 1);
    },
  };
}

function createPlaidTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#8b1e1e';
  ctx.fillRect(0, 0, 128, 128);

  // Horizontal & vertical check stripes
  ctx.fillStyle = 'rgba(20, 12, 14, 0.55)';
  for (let i = 0; i < 128; i += 24) {
    ctx.fillRect(i, 0, 8, 128);
    ctx.fillRect(0, i, 128, 8);
  }

  ctx.fillStyle = 'rgba(218, 165, 130, 0.25)';
  for (let i = 8; i < 128; i += 48) {
    ctx.fillRect(i, 0, 3, 128);
    ctx.fillRect(0, i, 128, 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1.5);
  return tex;
}

export function createPlushGhostRig(): CharacterRig {
  const group = new THREE.Group();

  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xe6c2ad,
    roughness: 0.92,
    emissive: 0x1a0709,
    emissiveIntensity: 0.25,
  });
  const hairMat = new THREE.MeshStandardMaterial({ color: 0xa34719, roughness: 0.98 });
  const plaidMat = new THREE.MeshStandardMaterial({ map: createPlaidTexture(), roughness: 0.9 });
  const scarfMat = new THREE.MeshStandardMaterial({ color: 0x163d8a, roughness: 0.85 });
  const bootMat = new THREE.MeshStandardMaterial({ color: 0x2c2e33, roughness: 0.95 });
  const crimsonMat = new THREE.MeshStandardMaterial({
    color: 0x7a0c18,
    emissive: 0x52060e,
    emissiveIntensity: 0.8,
    roughness: 0.7,
  });

  // Head + ears
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.46, 18, 16), skinMat);
  head.scale.set(1.05, 1.0, 0.95);
  head.position.set(0, 1.72, 0);
  head.castShadow = true;
  group.add(head);

  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), skinMat);
    ear.position.set(side * 0.46, 1.74, -0.02);
    group.add(ear);
  }

  // Fuzzy rust-orange hair tufts
  const hairCluster = new THREE.Group();
  hairCluster.position.set(0, 2.08, -0.02);
  const tuftOffsets: Array<[number, number, number, number]> = [
    [0, 0.08, 0.04, 0.28],
    [-0.28, 0.02, 0.06, 0.24],
    [0.28, 0.02, 0.06, 0.24],
    [-0.16, 0.12, 0.18, 0.2],
    [0.16, 0.12, 0.18, 0.2],
    [0, 0.02, -0.24, 0.25],
    [-0.36, -0.06, -0.06, 0.2],
    [0.36, -0.06, -0.06, 0.2],
  ];
  for (const [x, y, z, r] of tuftOffsets) {
    const tuft = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), hairMat);
    tuft.position.set(x, y, z);
    tuft.castShadow = true;
    hairCluster.add(tuft);
  }
  group.add(hairCluster);

  // Heavy-lidded eyes, red eyeliner, brows, big nose, grin
  for (const side of [-1, 1]) {
    const eyeWhite = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 12), skinMat);
    eyeWhite.scale.set(1.1, 0.85, 0.65);
    eyeWhite.position.set(side * 0.16, 1.75, 0.39);
    group.add(eyeWhite);

    const pupil = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0x1b1210 })
    );
    pupil.position.set(side * 0.16, 1.74, 0.44);
    group.add(pupil);

    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.035, 0.08), crimsonMat);
    lid.position.set(side * 0.16, 1.81, 0.43);
    lid.rotation.z = -side * 0.12;
    group.add(lid);

    const brow = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.06), crimsonMat);
    brow.position.set(side * 0.19, 1.94, 0.41);
    brow.rotation.z = side * 0.16;
    group.add(brow);
  }

  const nose = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.14, 6, 10), skinMat);
  nose.position.set(0, 1.67, 0.48);
  nose.rotation.x = 0.25;
  group.add(nose);

  const mouth = new THREE.Mesh(
    new THREE.TorusGeometry(0.11, 0.028, 8, 16, Math.PI),
    crimsonMat
  );
  mouth.rotation.x = Math.PI;
  mouth.position.set(0, 1.54, 0.41);
  group.add(mouth);

  // Plaid shirt torso + blue scarf collar
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.46, 0.72, 14), plaidMat);
  torso.position.set(0, 1.04, 0);
  torso.castShadow = true;
  group.add(torso);

  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.31, 0.085, 8, 18), scarfMat);
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, 1.38, 0.02);
  group.add(collar);

  const tieTail = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.34, 6), scarfMat);
  tieTail.rotation.x = Math.PI - 0.2;
  tieTail.position.set(0, 1.18, 0.34);
  group.add(tieTail);

  // Short plush arms
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.44, 1.25, 0);
  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.28, 6, 8), skinMat);
  leftArm.position.set(-0.08, -0.18, 0.08);
  leftArm.rotation.z = 0.45;
  leftArmPivot.add(leftArm);
  group.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(0.44, 1.25, 0);
  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.28, 6, 8), skinMat);
  rightArm.position.set(0.08, -0.18, 0.08);
  rightArm.rotation.z = -0.45;
  rightArmPivot.add(rightArm);
  group.add(rightArmPivot);

  // Blue pants & dark boots
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.42, 10), scarfMat);
    leg.position.set(side * 0.23, 0.52, 0.06);
    leg.rotation.x = -0.35;
    group.add(leg);

    const boot = new THREE.Mesh(new THREE.SphereGeometry(0.21, 12, 10), bootMat);
    boot.scale.set(0.95, 0.78, 1.25);
    boot.position.set(side * 0.26, 0.25, 0.26);
    boot.castShadow = true;
    group.add(boot);
  }

  // Subtle horror ghost aura ring on floor
  const aura = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 0.94, 28),
    new THREE.MeshBasicMaterial({
      color: 0xd91c3a,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.45,
    })
  );
  aura.rotation.x = -Math.PI / 2;
  aura.position.y = 0.03;
  group.add(aura);

  return {
    group,
    updateAnimation(speed, timeSec) {
      // Float + uncanny head tilt
      group.position.y = 0.12 + Math.sin(timeSec * 3.0) * 0.09;
      head.rotation.z = Math.sin(timeSec * 1.9) * 0.14;
      hairCluster.rotation.z = Math.sin(timeSec * 1.9) * 0.14;

      const swing = speed > 0.2 ? Math.sin(timeSec * 9) * 0.35 : Math.sin(timeSec * 2) * 0.06;
      leftArmPivot.rotation.x = swing;
      rightArmPivot.rotation.x = -swing;

      const pulse = 1 + Math.sin(timeSec * 4.5) * 0.12;
      aura.scale.set(pulse, pulse, 1);
    },
  };
}
