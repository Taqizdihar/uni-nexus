import { useEffect, useRef, useState } from 'react';
import { Maximize, Minus, Plus, RotateCcw } from 'lucide-react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

type Mode = 'solid' | 'wireframe' | 'texture';
type PreviewControls = {
  reset: () => void;
  zoom: (factor: number) => void;
  mode: (value: Mode) => void;
};

function disposeModel(model: THREE.Object3D) {
  const textures = new Set<THREE.Texture>();
  const materials = new Set<THREE.Material>();
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    for (const material of Array.isArray(object.material) ? object.material : [object.material])
      materials.add(material);
  });
  for (const material of materials) {
    for (const property of Object.values(material) as unknown[])
      if (property instanceof THREE.Texture) textures.add(property);
    material.dispose();
  }
  for (const texture of textures) {
    texture.dispose();
    if (typeof ImageBitmap !== 'undefined' && texture.source.data instanceof ImageBitmap)
      texture.source.data.close();
  }
}

async function renderPreview(
  bytes: Blob,
  canvasHost: HTMLDivElement,
  abort: AbortSignal,
  available: (textures: boolean, controls: PreviewControls) => void,
) {
  const { scene: model } = await new GLTFLoader().parseAsync(await bytes.arrayBuffer(), '');
  if (abort.aborted) {
    disposeModel(model);
    return () => undefined;
  }
  const materials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const previewScene = new THREE.Scene();
  previewScene.background = new THREE.Color('#f2f4f7');
  const box = new THREE.Box3().setFromObject(model);
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) {
    disposeModel(model);
    throw new Error('Model tidak memiliki dimensi yang dapat ditampilkan.');
  }
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    disposeModel(model);
    throw new Error('Pratinjau membutuhkan WebGL. Berkas tetap dapat diunduh.');
  }
  const camera = new THREE.PerspectiveCamera(
    42,
    1,
    Math.max(sphere.radius / 1000, 0.000001),
    sphere.radius * 100,
  );
  camera.position
    .copy(sphere.center)
    .addScaledVector(new THREE.Vector3(0.9, 0.55, 1).normalize(), sphere.radius * 3.6);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.domElement.setAttribute('aria-label', 'Pratinjau model 3D');
  canvasHost.append(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(sphere.center);
  controls.minDistance = sphere.radius * 0.05;
  controls.maxDistance = sphere.radius * 60;
  controls.enableDamping = true;
  controls.update();
  controls.saveState();
  const observer = new ResizeObserver(([entry]) => {
    const width = Math.max(1, entry?.contentRect.width ?? 1);
    const height = Math.max(1, entry?.contentRect.height ?? 1);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
  });
  observer.observe(canvasHost);
  const sunlight = new THREE.DirectionalLight('#fff5db', 3);
  sunlight.position.set(3, 5, 4);
  previewScene.add(model, sunlight, new THREE.HemisphereLight('#f0f7ff', '#8090a5', 2.5));
  let textured = false;
  model.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    materials.set(object, object.material);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if ((Object.values(material) as unknown[]).some((value) => value instanceof THREE.Texture))
        textured = true;
    }
  });
  const solid = new THREE.MeshStandardMaterial({
    color: '#8798ae',
    roughness: 0.8,
    side: THREE.DoubleSide,
  });
  const meshWire = new THREE.MeshBasicMaterial({ color: '#41556d', wireframe: true });
  const mode = (view: Mode) => {
    for (const [object, original] of materials)
      object.material = view === 'texture' ? original : view === 'wireframe' ? meshWire : solid;
  };
  mode(textured ? 'texture' : 'solid');
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(previewScene, camera);
  });
  available(textured, {
    reset: () => controls.reset(),
    zoom: (factor) => {
      const distance = camera.position.clone().sub(controls.target);
      distance.setLength(
        THREE.MathUtils.clamp(
          distance.length() * factor,
          controls.minDistance,
          controls.maxDistance,
        ),
      );
      camera.position.copy(controls.target).add(distance);
      controls.update();
    },
    mode,
  });
  return () => {
    observer.disconnect();
    controls.dispose();
    renderer.setAnimationLoop(null);
    for (const [object, original] of materials) object.material = original;
    disposeModel(model);
    solid.dispose();
    meshWire.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
}

export function ModelViewer({ file }: { file: Blob }) {
  const panel = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const controls = useRef<PreviewControls>(null);
  const [error, setError] = useState('');
  const [fullscreenError, setFullscreenError] = useState('');
  const [mode, setMode] = useState<Mode>('solid');
  const [ready, setReady] = useState(false);
  const [textured, setTextured] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let dispose: (() => void) | undefined;
    if (canvas.current) {
      void renderPreview(file, canvas.current, controller.signal, (hasTexture, viewer) => {
        if (controller.signal.aborted) return;
        controls.current = viewer;
        setTextured(hasTexture);
        setMode(hasTexture ? 'texture' : 'solid');
        setReady(true);
      })
        .then((cleanup) => {
          if (controller.signal.aborted) cleanup();
          else dispose = cleanup;
        })
        .catch((failure: unknown) => {
          if (!controller.signal.aborted)
            setError(
              failure instanceof Error ? failure.message : 'Pratinjau model tidak tersedia.',
            );
        });
    }
    return () => {
      controller.abort();
      dispose?.();
      controls.current = null;
    };
  }, [file]);
  return (
    <div className="model-viewer" ref={panel}>
      <div className="model-viewer-toolbar">
        <div className="button-row">
          <button
            type="button"
            className="icon-button"
            aria-label="Perbesar"
            disabled={!ready}
            onClick={() => controls.current?.zoom(0.8)}
          >
            <Plus size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Perkecil"
            disabled={!ready}
            onClick={() => controls.current?.zoom(1.25)}
          >
            <Minus size={18} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Atur Ulang Kamera"
            disabled={!ready}
            onClick={() => controls.current?.reset()}
          >
            <RotateCcw size={17} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Layar Penuh"
            disabled={!ready}
            onClick={() => {
              void (
                document.fullscreenElement
                  ? document.exitFullscreen()
                  : panel.current?.requestFullscreen()
              )?.catch(() => setFullscreenError('Pratinjau layar penuh tidak tersedia.'));
            }}
          >
            <Maximize size={17} />
          </button>
        </div>
        <label className="model-view-mode">
          <span>Tampilan</span>
          <select
            value={mode}
            disabled={!ready}
            onChange={(event) => {
              const next = event.target.value as Mode;
              controls.current?.mode(next);
              setMode(next);
            }}
          >
            <option value="solid">Padat</option>
            <option value="wireframe">Garis Rangka</option>
            {textured && <option value="texture">Tekstur</option>}
          </select>
        </label>
      </div>
      <div className="model-canvas" ref={canvas}>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          !ready && <p aria-live="polite">Memuat pratinjau model…</p>
        )}
      </div>
      {fullscreenError && <p role="alert">{fullscreenError}</p>}
      {ready && (
        <p className="helper-note">
          Seret untuk memutar, gulir untuk mengubah zoom, dan seret dengan tombol kanan untuk
          menggeser.
        </p>
      )}
    </div>
  );
}
