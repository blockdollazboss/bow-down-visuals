/**
 * vault-figure-scene.ts — load a Creative Vault character's 3D body
 * (model_url, migration 0352) into a stand-ready three.js group.
 *
 * This is the fixture bodies' loader (guard-fixtures-scene.ts),
 * generalized from the three house bodies to any creator's GLB:
 * the same normalization (guard-fixtures.fixtureNormalization —
 * scale to the house figure height, centre, ground the feet), the
 * same attempt ceiling (a hung load must not hang the figure), and
 * the same texture honesty (a parse that lands without the
 * textures its file declares is a FAILED load, not a white statue).
 *
 * The contract is the fallback law: this resolves the normalized
 * body group, or NULL — it never rejects and never returns a
 * partial figure. The caller (hall-scene's reconcile) stands the
 * flat portrait/loop whenever null comes back, so a bad body can
 * never break a figure that a portrait would have carried.
 *
 * One attempt, not the fixtures' four-source plan: a vault model
 * lives at ONE url (there is no CDN/origin pair to alternate), and
 * the pick-change guard in the caller already prevents retry
 * storms — a failed body is retried when the pick changes, not on
 * a cadence.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { DEFAULT_FIGURE_HEIGHT } from "./figure";
import {
  FIXTURE_ATTEMPT_TIMEOUT_MS,
  bodyTexturesLanded,
  fixtureNormalization,
  withFixtureAttemptTimeout,
} from "./guard-fixtures";

const loader = new GLTFLoader();

/**
 * Load + normalize a vault character's GLB body. Resolves null on
 * ANY failure: network, parse, a texture-less parse, degenerate
 * bounds, or the attempt ceiling.
 */
export async function loadVaultModelBody(
  url: string,
  targetHeight: number = DEFAULT_FIGURE_HEIGHT,
): Promise<THREE.Group | null> {
  try {
    const gltf = await withFixtureAttemptTimeout(
      () => loader.loadAsync(url),
      FIXTURE_ATTEMPT_TIMEOUT_MS,
      {
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      },
    );
    /* Texture honesty (the fixtures' rule): a body whose file
     * declares textures but whose parsed materials carry none has
     * NOT loaded — the flat fallback stands instead of a white
     * statue. A body that declares no textures is honest as-is. */
    const declared =
      (gltf as { parser?: { json?: { textures?: unknown[] } } }).parser?.json?.textures
        ?.length ?? 0;
    const materials: THREE.Material[] = [];
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        const m = mesh.material;
        if (Array.isArray(m)) materials.push(...m);
        else if (m) materials.push(m);
      }
    });
    if (!bodyTexturesLanded(declared, materials)) return null;

    /* Normalize exactly like a fixture body: scale the raw height
     * to the target, centre X/Z, ground the feet at y = 0. A
     * degenerate body (empty / zero-height bounds) is a failed
     * load — the fallback stands. */
    const bounds = new THREE.Box3().setFromObject(gltf.scene);
    const norm = fixtureNormalization(
      { min: bounds.min, max: bounds.max },
      targetHeight,
    );
    if (!norm) return null;
    const inner = new THREE.Group();
    inner.position.set(norm.offset.x, norm.offset.y, norm.offset.z);
    inner.add(gltf.scene);
    const outer = new THREE.Group();
    outer.scale.setScalar(norm.scale);
    outer.add(inner);
    outer.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
      }
    });
    return outer;
  } catch {
    return null;
  }
}
