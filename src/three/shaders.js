import * as THREE from 'three';

/**
 * Custom GLSL forge heat injection for MeshStandardMaterial.
 * Makes steel plates and bar glow internally like metal pulled from a furnace
 * (#FF5A1F molten orange -> #FFA142 hot amber -> #FFE6B0 white-hot core seams),
 * then cool smoothly back to brushed dark iron as scroll continues.
 */
export function applyForgeHeatShader(material, heatUniform, timeUniform, options = {}) {
  const intensity = options.intensity ?? 1.0;
  const edgeBias = options.edgeBias ?? 1.4;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uForgeHeat = heatUniform;
    shader.uniforms.uForgeTime = timeUniform;
    shader.uniforms.uForgeIntensity = { value: intensity };
    shader.uniforms.uEdgeBias = { value: edgeBias };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vForgeLocalPos;
         varying vec3 vForgeWorldPos;
         varying vec3 vForgeWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         vForgeLocalPos = position;
         vec4 forgeWP = modelMatrix * vec4(transformed, 1.0);
         vForgeWorldPos = forgeWP.xyz;
         vForgeWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uForgeHeat;
         uniform float uForgeTime;
         uniform float uForgeIntensity;
         uniform float uEdgeBias;
         varying vec3 vForgeLocalPos;
         varying vec3 vForgeWorldPos;
         varying vec3 vForgeWorldNormal;

         float forgeHash(vec3 p) {
           p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
           p *= 17.0;
           return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
         }

         float forgeNoise(vec3 x) {
           vec3 i = floor(x);
           vec3 f = fract(x);
           f = f * f * (3.0 - 2.0 * f);
           return mix(
             mix(
               mix(forgeHash(i + vec3(0,0,0)), forgeHash(i + vec3(1,0,0)), f.x),
               mix(forgeHash(i + vec3(0,1,0)), forgeHash(i + vec3(1,1,0)), f.x), f.y
             ),
             mix(
               mix(forgeHash(i + vec3(0,0,1)), forgeHash(i + vec3(1,0,1)), f.x),
               mix(forgeHash(i + vec3(0,1,1)), forgeHash(i + vec3(1,1,1)), f.x), f.y
             ), f.z
           );
         }

         float forgeFbm(vec3 p) {
           float v = 0.0;
           float a = 0.5;
           for (int i = 0; i < 4; i++) {
             v += a * forgeNoise(p);
             p *= 2.06;
             a *= 0.5;
           }
           return v;
         }`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         if (uForgeHeat > 0.002) {
           float n = forgeFbm(vForgeLocalPos * 10.5 + vec3(uForgeTime * 0.16, -uForgeTime * 0.12, uForgeTime * 0.08));
           float veins = smoothstep(0.32, 0.78, n);
           vec3 viewDirF = normalize(cameraPosition - vForgeWorldPos);
           float rim = pow(1.0 - max(dot(normalize(vForgeWorldNormal), viewDirF), 0.0), uEdgeBias);
           float radial = clamp(length(vForgeLocalPos.yz) * 4.4, 0.0, 1.0);
           float internalCore = mix(0.28, 1.0, veins) * (0.45 + 0.55 * rim + 0.25 * (1.0 - radial));
           float heatMask = smoothstep(0.0, 1.0, uForgeHeat) * internalCore * uForgeIntensity;

           vec3 deepEmber = vec3(0.72, 0.08, 0.01);
           vec3 molten = vec3(1.0, 0.353, 0.122);
           vec3 whiteHot = vec3(1.0, 0.72, 0.34);

           vec3 forgeCol = mix(deepEmber, molten, smoothstep(0.12, 0.65, heatMask));
           forgeCol = mix(forgeCol, whiteHot, smoothstep(0.68, 1.25, heatMask));

           totalEmissiveRadiance += forgeCol * heatMask * 2.15;
         }`
      );
  };

  material.customProgramCacheKey = () => `harsha-forge-${intensity}-${edgeBias}`;
  material.needsUpdate = true;
}

/**
 * Custom GLSL volumetric god-ray light shaft pouring through the 5 AM doorway.
 */
export function createLightShaftMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.14 },
      uColor: { value: new THREE.Color('#FFD9B8') },
      uHeatMix: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColor;
      uniform float uHeatMix;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        float vertical = pow(1.0 - vUv.y, 1.45) * smoothstep(0.0, 0.18, vUv.y);
        float edge = pow(abs(dot(vNormal, vViewDir)), 1.65);
        float drift = 0.88 + 0.12 * sin(vUv.x * 16.0 + uTime * 0.25) * cos(vUv.y * 6.0 - uTime * 0.15);
        float alpha = vertical * edge * drift * uOpacity;
        vec3 col = mix(uColor, vec3(1.0, 0.35, 0.12), uHeatMix * 0.55);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Custom GLSL chalk/dust motes floating through the shaft of light.
 */
export function createDustMaterial(pixelRatio = 1) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: pixelRatio },
      uHeat: { value: 0 },
    },
    vertexShader: `
      attribute float aScale;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      varying float vAlpha;
      void main() {
        vec3 pos = position;
        pos.y += sin(uTime * 0.28 + aPhase) * 0.18 + mod(uTime * 0.03 * aScale, 1.4) - 0.7;
        pos.x += cos(uTime * 0.2 + aPhase * 1.3) * 0.14;
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = (aScale * 26.0 * uPixelRatio) / max(-mv.z, 0.6);
        float distFade = smoothstep(14.0, 2.5, -mv.z);
        float twinkle = 0.55 + 0.45 * sin(uTime * 0.9 + aPhase * 3.1);
        vAlpha = distFade * twinkle * 0.42;
      }
    `,
    fragmentShader: `
      uniform float uHeat;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float soft = pow(1.0 - d * 2.0, 2.2);
        vec3 col = mix(vec3(0.95, 0.91, 0.84), vec3(1.0, 0.45, 0.18), uHeat * 0.75);
        gl_FragColor = vec4(col, soft * vAlpha);
      }
    `,
  });
}

/**
 * Custom GLSL rising forge embers/sparks curling off the molten plates at Stop 4 & Stop 5.
 * Invisible when steel is cold (uHeat = 0), blazing upward smoothly when forged.
 */
export function createForgeSparksMaterial(pixelRatio = 1) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uHeat: { value: 0 },
      uPixelRatio: { value: pixelRatio },
    },
    vertexShader: `
      attribute float aSeed;
      attribute float aSpeed;
      attribute float aSide;
      uniform float uTime;
      uniform float uHeat;
      uniform float uPixelRatio;
      varying float vLife;
      varying float vSeed;
      void main() {
        float life = fract(uTime * aSpeed * 0.34 + aSeed);
        vLife = life;
        vSeed = aSeed;
        vec3 pos = position;
        pos.y += life * (1.2 + aSeed * 1.45);
        pos.x += sin(uTime * 1.8 + aSeed * 20.0) * 0.08 * life + aSide * life * 0.18;
        pos.z += cos(uTime * 1.5 + aSeed * 15.0) * 0.07 * life;
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mv;
        float size = mix(24.0, 4.0, life) * (0.65 + 0.7 * fract(aSeed * 7.3));
        gl_PointSize = (size * uPixelRatio * (0.4 + 0.6 * uHeat)) / max(-mv.z, 0.5);
      }
    `,
    fragmentShader: `
      uniform float uHeat;
      varying float vLife;
      varying float vSeed;
      void main() {
        if (uHeat < 0.02) discard;
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float core = pow(1.0 - d * 2.0, 2.8);
        float fade = smoothstep(0.0, 0.12, vLife) * (1.0 - smoothstep(0.42, 1.0, vLife));
        vec3 hotCol = mix(vec3(1.0, 0.86, 0.45), vec3(1.0, 0.34, 0.08), vLife * 1.15);
        gl_FragColor = vec4(hotCol, core * fade * uHeat * 0.95);
      }
    `,
  });
}
