/**
 * Procedural 3D primitive mesh generators.
 * All geometries use right-handed coordinates, outward unit normals, and CCW front faces.
 */

export interface MeshGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly boundingRadius: number;
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

function assertNonNegativeFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
}

function assertMinInteger(value: number, min: number, name: string): void {
  if (!Number.isInteger(value) || value < min) {
    throw new RangeError(`${name} must be an integer >= ${min}`);
  }
}

function createIndexArray(vertexCount: number, indexCount: number): Uint16Array | Uint32Array {
  return vertexCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
}

/** Creates an axis-aligned box with 24 vertices (crisp per-face normals & UVs) and 36 indices. */
export function createBoxGeometry(width = 1, height = 1, depth = 1): MeshGeometry {
  assertPositiveFinite(width, 'width');
  assertPositiveFinite(height, 'height');
  assertPositiveFinite(depth, 'depth');

  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  const positions = new Float32Array([
    // +Z (front)
    -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
    // -Z (back)
    hx, -hy, -hz, -hx, -hy, -hz, -hx, hy, -hz, hx, hy, -hz,
    // +X (right)
    hx, -hy, hz, hx, -hy, -hz, hx, hy, -hz, hx, hy, hz,
    // -X (left)
    -hx, -hy, -hz, -hx, -hy, hz, -hx, hy, hz, -hx, hy, -hz,
    // +Y (top)
    -hx, hy, hz, hx, hy, hz, hx, hy, -hz, -hx, hy, -hz,
    // -Y (bottom)
    -hx, -hy, -hz, hx, -hy, -hz, hx, -hy, hz, -hx, -hy, hz,
  ]);

  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  ]);

  const uvs = new Float32Array([
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0,
  ]);

  const indices = new Uint16Array(36);
  for (let face = 0; face < 6; face++) {
    const v = face * 4;
    const i = face * 6;
    indices[i] = v;
    indices[i + 1] = v + 1;
    indices[i + 2] = v + 2;
    indices[i + 3] = v;
    indices[i + 4] = v + 2;
    indices[i + 5] = v + 3;
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount: 24,
    indexCount: 36,
    boundingRadius: Math.hypot(hx, hy, hz),
  };
}

/** Creates a subdivided plane on the XZ plane facing +Y with CCW front faces. */
export function createPlaneGeometry(
  width = 1,
  depth = 1,
  segmentsX = 1,
  segmentsZ = 1,
): MeshGeometry {
  assertPositiveFinite(width, 'width');
  assertPositiveFinite(depth, 'depth');
  assertMinInteger(segmentsX, 1, 'segmentsX');
  assertMinInteger(segmentsZ, 1, 'segmentsZ');

  const cols = segmentsX + 1;
  const rows = segmentsZ + 1;
  const vertexCount = cols * rows;
  const indexCount = segmentsX * segmentsZ * 6;

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = createIndexArray(vertexCount, indexCount);

  let pOff = 0;
  let uOff = 0;
  for (let iz = 0; iz <= segmentsZ; iz++) {
    const v = iz / segmentsZ;
    const z = (v - 0.5) * depth;
    for (let ix = 0; ix <= segmentsX; ix++) {
      const u = ix / segmentsX;
      const x = (u - 0.5) * width;
      positions[pOff] = x;
      positions[pOff + 1] = 0;
      positions[pOff + 2] = z;
      normals[pOff] = 0;
      normals[pOff + 1] = 1;
      normals[pOff + 2] = 0;
      pOff += 3;
      uvs[uOff] = u;
      uvs[uOff + 1] = v;
      uOff += 2;
    }
  }

  let iOff = 0;
  for (let iz = 0; iz < segmentsZ; iz++) {
    for (let ix = 0; ix < segmentsX; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[iOff++] = a;
      indices[iOff++] = c;
      indices[iOff++] = b;
      indices[iOff++] = b;
      indices[iOff++] = c;
      indices[iOff++] = d;
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount,
    indexCount,
    boundingRadius: Math.hypot(width * 0.5, depth * 0.5),
  };
}

/** Creates a UV sphere centered at the origin with outward unit normals and CCW front faces. */
export function createSphereGeometry(
  radius = 0.5,
  widthSegments = 20,
  heightSegments = 14,
): MeshGeometry {
  assertPositiveFinite(radius, 'radius');
  assertMinInteger(widthSegments, 3, 'widthSegments');
  assertMinInteger(heightSegments, 2, 'heightSegments');

  const cols = widthSegments + 1;
  const rows = heightSegments + 1;
  const vertexCount = cols * rows;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  let pOff = 0;
  let uOff = 0;
  for (let iy = 0; iy <= heightSegments; iy++) {
    const v = iy / heightSegments;
    const theta = v * Math.PI;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    for (let ix = 0; ix <= widthSegments; ix++) {
      const u = ix / widthSegments;
      const phi = u * Math.PI * 2;
      const nx = sinTheta * Math.cos(phi);
      const ny = cosTheta;
      const nz = -sinTheta * Math.sin(phi);

      positions[pOff] = radius * nx;
      positions[pOff + 1] = radius * ny;
      positions[pOff + 2] = radius * nz;
      normals[pOff] = nx;
      normals[pOff + 1] = ny;
      normals[pOff + 2] = nz;
      pOff += 3;

      uvs[uOff] = u;
      uvs[uOff + 1] = v;
      uOff += 2;
    }
  }

  // 跳过南北极的零面积退化三角形，保持有效面片与一致的 CCW 绕序。
  const indexList: number[] = [];
  for (let iy = 0; iy < heightSegments; iy++) {
    for (let ix = 0; ix < widthSegments; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      if (iy !== 0) {
        indexList.push(a, c, b);
      }
      if (iy !== heightSegments - 1) {
        indexList.push(b, c, d);
      }
    }
  }

  const indexCount = indexList.length;
  const indices = createIndexArray(vertexCount, indexCount);
  indices.set(indexList);

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount,
    indexCount,
    boundingRadius: radius,
  };
}

/** Creates a cylinder (or truncated cone) centered at the origin with side wall and caps. */
export function createCylinderGeometry(
  radiusTop = 0.5,
  radiusBottom = 0.5,
  height = 1,
  radialSegments = 16,
): MeshGeometry {
  assertNonNegativeFinite(radiusTop, 'radiusTop');
  assertNonNegativeFinite(radiusBottom, 'radiusBottom');
  if (radiusTop === 0 && radiusBottom === 0) {
    throw new RangeError('radiusTop and radiusBottom cannot both be zero');
  }
  assertPositiveFinite(height, 'height');
  assertMinInteger(radialSegments, 3, 'radialSegments');

  const halfH = height * 0.5;
  const hasTopCap = radiusTop > 0;
  const hasBottomCap = radiusBottom > 0;

  const sideRingVerts = radialSegments + 1;
  const capVerts = radialSegments + 2; // center + ring
  const vertexCount =
    sideRingVerts * 2 + (hasTopCap ? capVerts : 0) + (hasBottomCap ? capVerts : 0);
  const indexCount =
    radialSegments * 6 +
    (hasTopCap ? radialSegments * 3 : 0) +
    (hasBottomCap ? radialSegments * 3 : 0);

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = createIndexArray(vertexCount, indexCount);

  let vIdx = 0;
  let iOff = 0;

  const pushVertex = (
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
  ): number => {
    const pOff = vIdx * 3;
    const uOff = vIdx * 2;
    positions[pOff] = px;
    positions[pOff + 1] = py;
    positions[pOff + 2] = pz;
    normals[pOff] = nx;
    normals[pOff + 1] = ny;
    normals[pOff + 2] = nz;
    uvs[uOff] = u;
    uvs[uOff + 1] = v;
    return vIdx++;
  };

  // Side wall
  const slope = (radiusBottom - radiusTop) / height;
  const invSlopeLen = 1 / Math.hypot(1, slope);
  const nySide = slope * invSlopeLen;

  const topRingStart = vIdx;
  for (let ix = 0; ix <= radialSegments; ix++) {
    const u = ix / radialSegments;
    const phi = u * Math.PI * 2;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    pushVertex(
      radiusTop * cos,
      halfH,
      -radiusTop * sin,
      cos * invSlopeLen,
      nySide,
      -sin * invSlopeLen,
      u,
      0,
    );
  }
  const bottomRingStart = vIdx;
  for (let ix = 0; ix <= radialSegments; ix++) {
    const u = ix / radialSegments;
    const phi = u * Math.PI * 2;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    pushVertex(
      radiusBottom * cos,
      -halfH,
      -radiusBottom * sin,
      cos * invSlopeLen,
      nySide,
      -sin * invSlopeLen,
      u,
      1,
    );
  }
  for (let ix = 0; ix < radialSegments; ix++) {
    const a = topRingStart + ix;
    const b = a + 1;
    const c = bottomRingStart + ix;
    const d = c + 1;
    indices[iOff++] = a;
    indices[iOff++] = c;
    indices[iOff++] = b;
    indices[iOff++] = b;
    indices[iOff++] = c;
    indices[iOff++] = d;
  }

  // Top cap (+Y)
  if (hasTopCap) {
    const centerIdx = pushVertex(0, halfH, 0, 0, 1, 0, 0.5, 0.5);
    const ringStart = vIdx;
    for (let ix = 0; ix <= radialSegments; ix++) {
      const phi = (ix / radialSegments) * Math.PI * 2;
      const cos = Math.cos(phi);
      const sin = Math.sin(phi);
      pushVertex(
        radiusTop * cos,
        halfH,
        -radiusTop * sin,
        0,
        1,
        0,
        0.5 + 0.5 * cos,
        0.5 - 0.5 * sin,
      );
    }
    for (let ix = 0; ix < radialSegments; ix++) {
      indices[iOff++] = centerIdx;
      indices[iOff++] = ringStart + ix;
      indices[iOff++] = ringStart + ix + 1;
    }
  }

  // Bottom cap (-Y)
  if (hasBottomCap) {
    const centerIdx = pushVertex(0, -halfH, 0, 0, -1, 0, 0.5, 0.5);
    const ringStart = vIdx;
    for (let ix = 0; ix <= radialSegments; ix++) {
      const phi = (ix / radialSegments) * Math.PI * 2;
      const cos = Math.cos(phi);
      const sin = Math.sin(phi);
      pushVertex(
        radiusBottom * cos,
        -halfH,
        -radiusBottom * sin,
        0,
        -1,
        0,
        0.5 + 0.5 * cos,
        0.5 + 0.5 * sin,
      );
    }
    for (let ix = 0; ix < radialSegments; ix++) {
      indices[iOff++] = centerIdx;
      indices[iOff++] = ringStart + ix + 1;
      indices[iOff++] = ringStart + ix;
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount,
    indexCount,
    boundingRadius: Math.hypot(Math.max(radiusTop, radiusBottom), halfH),
  };
}
