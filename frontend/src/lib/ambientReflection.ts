import type { Material } from 'three'

/**
 * Keeps ambient light to a material's matte part.
 *
 * From three.js 0.188 a physical material also reflects ambient and hemisphere light, as if the
 * room around it were evenly bright. The card scenes use ambient light to show artwork at its own
 * colour and a studio environment for everything shiny; reflected as well, the ambient light greys
 * the print under its gloss and turns the metal white. On earlier versions this changes nothing.
 */
export function withoutAmbientReflection<T extends Material>(material: T): T {
  material.onBeforeCompile = (shader) => {
    // The chunk ends with the lights' reflections; the environment map's are added after it.
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <lights_fragment_begin>',
      `#include <lights_fragment_begin>
#if defined( RE_IndirectSpecular )
	radiance = vec3( 0.0 );
	#ifdef USE_CLEARCOAT
		clearcoatRadiance = vec3( 0.0 );
	#endif
#endif`,
    )
  }
  material.customProgramCacheKey = () => 'without-ambient-reflection'
  return material
}
