import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Euler,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Triangle,
  type BufferGeometry,
} from 'three';
import { z } from 'zod';
import { makeGlb } from './mesh.js';

const axes = (component: z.ZodNumber) =>
  z.strictObject({
    x: component,
    y: component,
    z: component,
  });

export const modelPlan = z.strictObject({
  parts: z
    .array(
      z.strictObject({
        shape: z.enum(['box', 'sphere', 'cylinder', 'cone', 'torus', 'capsule']),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        position: axes(z.number().min(-25).max(25)),
        size: axes(z.number().min(0.001).max(25)),
        rotation: axes(z.number().min(-360).max(360)),
      }),
    )
    .min(1)
    .max(28),
});

const geometryByShape = {
  box: () => new BoxGeometry(1, 1, 1),
  sphere: () => new SphereGeometry(0.5, 24, 16),
  cylinder: () => new CylinderGeometry(0.5, 0.5, 1, 24),
  cone: () => new ConeGeometry(0.5, 1, 24),
  torus: () => new TorusGeometry(0.38, 0.12, 12, 24).scale(1, 1, 1 / 0.24),
  capsule: () => new CapsuleGeometry(0.5, 1, 6, 16).scale(1, 0.5, 1),
};
type Shape = keyof typeof geometryByShape;

export function buildModel(plan: z.infer<typeof modelPlan>) {
  const chunks: Buffer[] = [];
  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number }> = [];
  const accessors: Array<{
    bufferView: number;
    componentType: number;
    count: number;
    type: string;
    min?: number[];
    max?: number[];
  }> = [];
  type Primitive = { attributes: { POSITION: number; NORMAL: number }; indices: number };
  const primitives = new Map<Shape, Primitive>();
  let byteLength = 0;

  function append(
    values: ArrayLike<number>,
    type: 'VEC3' | 'SCALAR',
    bounds?: BufferGeometry['boundingBox'],
  ) {
    const bytes = Buffer.allocUnsafe(values.length * 4);
    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      if (type === 'VEC3') bytes.writeFloatLE(value, index * 4);
      else bytes.writeUInt32LE(value, index * 4);
    }
    const bufferView = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length });
    chunks.push(bytes);
    byteLength += bytes.length;
    return (
      accessors.push({
        bufferView,
        componentType: type === 'VEC3' ? 5126 : 5125,
        count: values.length / (type === 'VEC3' ? 3 : 1),
        type,
        ...(bounds && { min: bounds.min.toArray(), max: bounds.max.toArray() }),
      }) - 1
    );
  }

  function geometryAttributes(shape: Shape) {
    const existing = primitives.get(shape);
    if (existing) return existing;
    const geometry = geometryByShape[shape]();
    geometry.computeBoundingBox();
    const positions = geometry.getAttribute('position');
    const sourceIndices = geometry.getIndex()!;
    const triangle = new Triangle();
    const indices: number[] = [];
    for (let i = 0; i < sourceIndices.count; i += 3) {
      const a = sourceIndices.getX(i);
      const b = sourceIndices.getX(i + 1);
      const c = sourceIndices.getX(i + 2);
      if (triangle.setFromAttributeAndIndices(positions, a, b, c).getArea() > 1e-9)
        indices.push(a, b, c);
    }
    const primitive = {
      attributes: {
        POSITION: append(positions.array, 'VEC3', geometry.boundingBox),
        NORMAL: append(geometry.getAttribute('normal').array, 'VEC3'),
      },
      indices: append(indices, 'SCALAR'),
    };
    primitives.set(shape, primitive);
    geometry.dispose();
    return primitive;
  }

  const nodes = plan.parts.map(({ position, rotation, size }, mesh) => ({
    mesh,
    translation: [position.x, position.y, position.z],
    rotation: new Quaternion()
      .setFromEuler(
        new Euler(
          (rotation.x * Math.PI) / 180,
          (rotation.y * Math.PI) / 180,
          (rotation.z * Math.PI) / 180,
        ),
      )
      .toArray(),
    scale: [size.x, size.y, size.z],
  }));
  const document = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, index) => index) }],
    nodes,
    meshes: plan.parts.map(({ shape }, material) => ({
      primitives: [{ ...geometryAttributes(shape), material }],
    })),
    materials: plan.parts.map(({ color }) => ({
      pbrMetallicRoughness: {
        baseColorFactor: [...new Color(color).toArray(), 1],
        metallicFactor: 0,
        roughnessFactor: 0.7,
      },
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(byteLength, 0);
  binaryHeader.writeUInt32LE(0x004e4942, 4);
  return makeGlb(document, Buffer.concat([binaryHeader, ...chunks]));
}
