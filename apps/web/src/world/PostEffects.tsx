import { useFrame } from '@react-three/fiber';
import { isLight, scenePalette, useAppearance } from '../design/appearance';
import { Bloom, ChromaticAberration, EffectComposer, Vignette } from '@react-three/postprocessing';
import type { ChromaticAberrationEffect } from 'postprocessing';
import { useRef, useState } from 'react';
import { Vector2 } from 'three';
import { postProcessing } from '../design/tokens';
import { transitionEffect } from './transition-effect';

interface PostEffectsProps {
  bloomIntensity: number;
  bloomThreshold: number;
}

/** Channel offset at full transition strength (fraction of the screen). */
const MAX_ABERRATION = new Vector2(0.012, 0.006);

/**
 * Bloom and vignette, plus chromatic aberration that is zero except during
 * the jack-in transition. Not mounted at all in lite mode.
 */
export function PostEffects({ bloomIntensity, bloomThreshold }: PostEffectsProps) {
  // On a light theme the background itself is bright: only real light (edges, rings) may bloom.
  useAppearance((store) => store.version);
  const light = isLight(scenePalette);
  const aberrationRef = useRef<ChromaticAberrationEffect>(null);
  // One stable vector, mutated each frame (never re-created on render).
  const [offset] = useState(() => new Vector2(0, 0));

  useFrame(() => {
    offset.copy(MAX_ABERRATION).multiplyScalar(transitionEffect.aberration);
    if (aberrationRef.current) aberrationRef.current.offset = offset;
  });

  return (
    <EffectComposer multisampling={4} enableNormalPass={false}>
      <Bloom
        mipmapBlur
        intensity={light ? bloomIntensity * 0.5 : bloomIntensity}
        luminanceThreshold={light ? Math.max(bloomThreshold, 1) : bloomThreshold}
        luminanceSmoothing={postProcessing.bloomSmoothing}
      />
      <ChromaticAberration
        ref={aberrationRef}
        offset={offset}
        radialModulation={false}
        modulationOffset={0}
      />
      <Vignette
        eskil={false}
        offset={0.25}
        darkness={light ? postProcessing.vignetteDarkness * 0.3 : postProcessing.vignetteDarkness}
      />
    </EffectComposer>
  );
}
