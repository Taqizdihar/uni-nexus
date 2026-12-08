import { Box3, Group, Mesh, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { AppError } from '../../lib/errors.js';

type GltfDocument = {
  asset?: { version?: string };
  buffers?: Array<{ uri?: string; byteLength?: number }>;
  images?: Array<{ uri?: string }>;
  accessors?: Array<{ count?: number }>;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: Array<{ children?: number[]; scale?: number[] }>;
  extensionsRequired?: string[];
  extensionsUsed?: string[];
  meshes?: Array<{ primitives: Array<{ material?: number; mode?: number }> }>;
  textures?: unknown;
  materials?: unknown;
  animations?: unknown;
  samplers?: unknown;
};

const wrongModel = () =>
  new AppError(422, 'Layanan mengembalikan GLB yang rusak atau memakai berkas eksternal.');
const embeddedImage = /^data:image\/(?:png|jpeg|webp);base64,/;

function glbParts(model: Buffer) {
  if (
    model.length < 24 ||
    model.readUInt32LE(0) !== 0x46546c67 ||
    model.readUInt32LE(4) !== 2 ||
    model.readUInt32LE(8) !== model.length
  )
    throw wrongModel();
  const jsonEnd = model.readUInt32LE(12) + 20;
  if (jsonEnd > model.length || model.readUInt32LE(16) !== 0x4e4f534a) throw wrongModel();
  let document: GltfDocument;
  try {
    document = JSON.parse(model.subarray(20, jsonEnd).toString('utf8')) as GltfDocument;
  } catch {
    throw wrongModel();
  }
  if (
    document?.asset?.version !== '2.0' ||
    document.buffers?.some((buffer) => buffer.uri !== undefined) ||
    document.images?.some((image) => image.uri && !embeddedImage.test(image.uri)) ||
    document.accessors?.some(
      (accessor) => !Number.isInteger(accessor.count) || (accessor.count ?? 0) > 3_000_000,
    )
  )
    throw wrongModel();
  const binary = model.subarray(jsonEnd);
  if (
    binary.length < 8 ||
    binary.readUInt32LE(4) !== 0x004e4942 ||
    binary.readUInt32LE(0) !== binary.length - 8 ||
    (document.buffers?.[0]?.byteLength ?? 0) > binary.length - 8
  )
    throw wrongModel();
  return { document, binary };
}

export function validateGlb(model: Buffer) {
  glbParts(model);
}

export function makeGlb(document: GltfDocument, binary: Buffer) {
  const encoded = Buffer.from(JSON.stringify(document), 'utf8');
  const length = Math.ceil(encoded.length / 4) * 4;
  const result = Buffer.alloc(20 + length + binary.length, 32);
  result.writeUInt32LE(0x46546c67);
  result.writeUInt32LE(2, 4);
  result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(length, 12);
  result.writeUInt32LE(0x4e4f534a, 16);
  encoded.copy(result, 20);
  binary.copy(result, 20 + length);
  return result;
}

async function geometryScene(model: Buffer) {
  const { document, binary } = glbParts(model);
  const unsupported =
    document.extensionsRequired?.filter((name) => name !== 'KHR_mesh_quantization') ?? [];
  if (unsupported.length)
    throw new AppError(
      422,
      'Kompresi model ini memerlukan dekoder tambahan untuk pemeriksaan dan konversi.',
    );
  delete document.images;
  delete document.textures;
  delete document.materials;
  delete document.samplers;
  delete document.animations;
  document.extensionsUsed = document.extensionsUsed?.filter(
    (name) => name === 'KHR_mesh_quantization',
  );
  for (const mesh of document.meshes ?? []) {
    for (const primitive of mesh.primitives) delete primitive.material;
  }
  const bytes = makeGlb(document, binary);
  const scene = (await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')).scene;
  scene.updateMatrixWorld(true);
  return scene;
}

export type MeshReport = {
  width: number;
  height: number;
  depth: number;
  vertices: number;
  faces: number;
  invalidFaces: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  reversedEdges: number;
  components: number;
  watertight: boolean;
  winding: 'outward' | 'inward' | 'undetermined';
  upAxis: 'Y';
};

export async function inspectModel(model: Buffer): Promise<MeshReport> {
  const scene = await geometryScene(model);
  const bounds = new Box3().setFromObject(scene, true);
  const size = bounds.getSize(new Vector3());
  if (![size.x, size.y, size.z].every(Number.isFinite) || size.length() === 0)
    throw new AppError(422, 'Dimensi mesh tidak valid.');
  const epsilon = Math.max(size.length() * 1e-7, 1e-12);
  const welded = new Map<string, number>();
  const edges = new Map<string, { face: number; count: number; balance: number }>();
  const parent: number[] = [];
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  const ab = new Vector3(),
    ac = new Vector3();
  let invalidFaces = 0,
    vertices = 0,
    signedVolume = 0;
  function root(index: number) {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  }
  function vertexNumber(point: Vector3) {
    const key = [point.x, point.y, point.z].map((value) => Math.round(value / epsilon)).join(',');
    const id = welded.get(key) ?? welded.size;
    welded.set(key, id);
    return id;
  }
  scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const { geometry } = object;
    const position = geometry.getAttribute('position');
    if (!position) return;
    const index = geometry.getIndex();
    const count = index?.count ?? position.count;
    vertices += position.count;
    for (let i = 0; i < count; i += 3) {
      if (parent.length + invalidFaces >= 1_000_000)
        throw new AppError(422, 'Mesh terlalu besar untuk pemeriksaan geometri lokal.');
      const references = [0, 1, 2].map((offset) => index?.getX(i + offset) ?? i + offset);
      if (
        i + 2 >= count ||
        references.some((id) => !Number.isInteger(id) || id < 0 || id >= position.count)
      ) {
        invalidFaces++;
        continue;
      }
      a.fromBufferAttribute(position, references[0]!).applyMatrix4(object.matrixWorld);
      b.fromBufferAttribute(position, references[1]!).applyMatrix4(object.matrixWorld);
      c.fromBufferAttribute(position, references[2]!).applyMatrix4(object.matrixWorld);
      if (
        ![a, b, c].every((point) => [point.x, point.y, point.z].every(Number.isFinite)) ||
        ab.subVectors(b, a).cross(ac.subVectors(c, a)).lengthSq() <= epsilon ** 4
      ) {
        invalidFaces++;
        continue;
      }
      const ids = [vertexNumber(a), vertexNumber(b), vertexNumber(c)];
      if (new Set(ids).size !== 3) {
        invalidFaces++;
        continue;
      }
      const face = parent.length;
      parent.push(face);
      signedVolume += a.dot(ab.crossVectors(b, c)) / 6;
      for (let corner = 0; corner < 3; corner++) {
        const left = ids[corner]!,
          right = ids[(corner + 1) % 3]!;
        const direction = left < right ? 1 : -1;
        const key = Math.min(left, right) + ':' + Math.max(left, right);
        const edge = edges.get(key);
        if (edge) {
          const previousRoot = root(edge.face);
          const currentRoot = root(face);
          if (previousRoot !== currentRoot) parent[currentRoot] = previousRoot;
          edge.count++;
          edge.balance += direction;
        } else edges.set(key, { face, count: 1, balance: direction });
      }
    }
  });
  let boundaryEdges = 0,
    nonManifoldEdges = 0,
    reversedEdges = 0;
  for (const edge of edges.values()) {
    if (edge.count === 1) boundaryEdges++;
    if (edge.count > 2) nonManifoldEdges++;
    if (edge.count === 2 && edge.balance !== 0) reversedEdges++;
  }
  const components = new Set(parent.map((_, index) => root(index))).size;
  const watertight =
    parent.length > 0 && !boundaryEdges && !nonManifoldEdges && !reversedEdges && !invalidFaces;
  return {
    width: size.x * 1000,
    height: size.y * 1000,
    depth: size.z * 1000,
    vertices,
    faces: parent.length,
    invalidFaces,
    boundaryEdges,
    nonManifoldEdges,
    reversedEdges,
    components,
    watertight,
    winding:
      watertight && components === 1 && signedVolume !== 0
        ? signedVolume > 0
          ? 'outward'
          : 'inward'
        : 'undetermined',
    upAxis: 'Y',
  };
}

export async function exportModel(model: Buffer, format: 'glb' | 'stl' | 'obj', scale: number) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 100_000)
    throw new AppError(422, 'Skala model di luar batas.');
  if (format === 'glb') {
    const { document, binary } = glbParts(model);
    if (scale === 1) return model;
    const nodes = (document.nodes ??= []);
    for (const scene of document.scenes ?? []) {
      const root = nodes.length;
      nodes.push({ children: scene.nodes ?? [], scale: [scale, scale, scale] });
      scene.nodes = [root];
    }
    return makeGlb(document, binary);
  }
  const scene = await geometryScene(model);
  const output = new Group();
  output.add(scene);
  output.scale.setScalar(scale * 1000);
  output.rotation.x = Math.PI / 2;
  output.updateMatrixWorld(true);
  if (format === 'obj') return Buffer.from(new OBJExporter().parse(output), 'utf8');
  const stl = new STLExporter().parse(output, { binary: true });
  return Buffer.from(stl.buffer, stl.byteOffset, stl.byteLength);
}
