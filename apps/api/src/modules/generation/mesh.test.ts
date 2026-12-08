import { describe, expect, it } from 'vitest';
import { exportModel, inspectModel } from './mesh.js';

function tetrahedron(open = false) {
  const binary = Buffer.alloc(72);
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((value, index) =>
    binary.writeFloatLE(value, index * 4),
  );
  [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].forEach((value, index) =>
    binary.writeUInt16LE(value, 48 + index * 2),
  );
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteLength: 48 },
      { buffer: 0, byteOffset: 48, byteLength: 24 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 4,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 1],
      },
      { bufferView: 1, componentType: 5123, count: open ? 9 : 12, type: 'SCALAR' },
    ],
  };
  const text = Buffer.from(JSON.stringify(gltf));
  const length = Math.ceil(text.length / 4) * 4;
  const result = Buffer.alloc(28 + length + binary.length, 32);
  result.write('glTF');
  result.writeUInt32LE(2, 4);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(length, 12);
  result.write('JSON', 16);
  text.copy(result, 20);
  result.writeUInt32LE(binary.length, 20 + length);
  result.writeUInt32LE(0x004e4942, 24 + length);
  binary.copy(result, 28 + length);
  return result;
}

describe('generated mesh conversion and inspection', () => {
  it('inspects closed and open geometry using actual faces and shared edges', async () => {
    await expect(inspectModel(tetrahedron())).resolves.toMatchObject({
      width: 1000,
      height: 1000,
      depth: 1000,
      vertices: 4,
      faces: 4,
      watertight: true,
      components: 1,
      invalidFaces: 0,
      nonManifoldEdges: 0,
      winding: 'outward',
    });
    await expect(inspectModel(tetrahedron(true))).resolves.toMatchObject({
      faces: 3,
      watertight: false,
      boundaryEdges: 3,
    });
  });

  it('converts GLB to genuine, scaled STL and OBJ data and rescales GLB root nodes', async () => {
    const input = tetrahedron();
    const stl = await exportModel(input, 'stl', 0.12);
    expect(stl.length).toBe(84 + 4 * 50);
    expect(stl.readUInt32LE(80)).toBe(4);
    const obj = (await exportModel(input, 'obj', 0.12)).toString('utf8');
    expect(obj.split('\n').filter((line) => line.startsWith('f '))).toHaveLength(4);
    await expect(inspectModel(await exportModel(input, 'glb', 0.12))).resolves.toMatchObject({
      height: 120,
      width: 120,
      depth: 120,
    });
    await expect(exportModel(Buffer.from('fake'), 'stl', 1)).rejects.toThrow(/GLB/);
  });
});
