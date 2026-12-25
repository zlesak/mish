import * as THREE from 'three';

/**
 * The scene has only ambient light, so that textures and the colours of areas are drawn as they are; a surface without
 * a colour map would then be one flat colour, mostly white. Such a surface is shaded here by its direction towards the
 * camera and a light that moves with it (#838), readable from every side. A colour of its own (material or vertices)
 * stays as bright on a lit face as the ambient light made it (its irradiance over π), white or nearly so is taken down
 * to a grey, readable on a light and on a dark background.
 *
 * Only the diffuse light is changed: what the material draws over it (occlusion, transmission, emission, sheen,
 * clearcoat) stays. No light is added to the scene, and the code is compiled out of a material with a colour map or a
 * light map.
 */
const SHADE = /* glsl */ `
#if ! defined( USE_MAP ) && ! defined( USE_LIGHTMAP )
	vec3 mishBase = diffuseColor.rgb * 1.6;
	float mishWhite = smoothstep( 0.3, 0.6, min( mishBase.r, min( mishBase.g, mishBase.b ) ) );
	mishBase *= mix( 1.0, min( 1.0, 0.58 / max( max( mishBase.r, max( mishBase.g, mishBase.b ) ), 0.0001 ) ), mishWhite );
	float mishShade = 0.12 + 0.3 * abs( normal.z ) + 0.58 * max( dot( normal, normalize( vec3( -0.4, 0.5, 0.75 ) ) ), 0.0 );
	reflectedLight.indirectDiffuse = mishBase * mishShade;
#endif
`;

function compileShaded(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <lights_fragment_end>',
    `#include <lights_fragment_end>${SHADE}`,
  );
}

const shadedKey = () => 'mish-shape';

/**
 * The materials the loaders make that know the direction of the surface (glTF, OBJ); an unlit one is left as its file
 * has it.
 */
const isLit = (material: THREE.Material) =>
  material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshPhongMaterial;

/** Shades the materials under `object` (or the given ones) that have no colour map; the others are not touched. */
export function shadeUntextured(object: THREE.Object3D | THREE.Material | THREE.Material[]): void {
  if (Array.isArray(object)) return object.forEach(shadeUntextured);
  if (object instanceof THREE.Object3D) {
    return object.traverse((child) => {
      const { material } = child as THREE.Mesh;
      if (material) shadeUntextured(material);
    });
  }
  if (!isLit(object) || (object as THREE.MeshStandardMaterial).map) return;
  object.onBeforeCompile = compileShaded;
  object.customProgramCacheKey = shadedKey;
  object.needsUpdate = true;
}
