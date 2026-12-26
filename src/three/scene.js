import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { createGymWorld } from './geometry.js';

/**
 * Desktop & Mobile camera choreography for "THE SCROLL IS ONE LIFT"
 * Progress t in [0..1] maps continuously and reversibly through all 5 stops:
 *   0.00 -> Stop 1: The Door (wide atmospheric gym, shaft of light, dust, bar resting)
 *   0.22 -> Stop 2: The Steel (tight macro on diamond knurling + embossed "ROHIT GYM / 20 KG")
 *   0.48 -> Stop 3: The Rack (walking past the uprights, holes & bolts framing the programs)
 *   0.74 -> Stop 4: The Fire (low dramatic side angle as custom GLSL forge heat ignites the iron)
 *   1.00 -> Stop 5: The Lift (loaded 180 kg bar bends slightly and rises off the floor to the top)
 */
const DESKTOP_KEYFRAMES = [
  { t: 0.0, pos: [-2.05, 1.38, 3.85], look: [0.05, 0.56, -0.2], fov: 40 },
  { t: 0.16, pos: [-1.42, 0.54, 1.72], look: [-0.34, 0.08, 0.24], fov: 37 },
  { t: 0.36, pos: [1.58, 1.46, 1.72], look: [-0.15, 1.12, -0.95], fov: 42 },
  { t: 0.58, pos: [0.98, 1.66, 2.02], look: [-0.22, 1.05, -0.95], fov: 42 },
  { t: 0.78, pos: [-1.45, 0.78, 2.38], look: [0.08, 0.24, 0.24], fov: 39 },
  { t: 1.0, pos: [-0.88, 1.14, 3.42], look: [0.0, 0.98, 0.18], fov: 40 },
];

const MOBILE_KEYFRAMES = [
  { t: 0.0, pos: [-1.18, 1.56, 5.15], look: [0.0, 0.44, -0.2], fov: 50 },
  { t: 0.16, pos: [-1.35, 0.62, 2.75], look: [-0.42, 0.1, 0.24], fov: 46 },
  { t: 0.36, pos: [1.18, 1.72, 3.45], look: [0.0, 0.98, -0.95], fov: 50 },
  { t: 0.58, pos: [0.68, 1.84, 3.55], look: [0.0, 0.96, -1.0], fov: 50 },
  { t: 0.78, pos: [-0.95, 0.98, 4.15], look: [0.0, 0.16, 0.24], fov: 52 },
  { t: 1.0, pos: [-0.36, 1.24, 5.05], look: [0.0, 0.86, 0.18], fov: 50 },
];

function sampleKeyframes(keyframes, t) {
  const clamped = THREE.MathUtils.clamp(t, 0, 1);
  let a = keyframes[0];
  let b = keyframes[keyframes.length - 1];
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (clamped >= keyframes[i].t && clamped <= keyframes[i + 1].t) {
      a = keyframes[i];
      b = keyframes[i + 1];
      break;
    }
  }
  const span = Math.max(b.t - a.t, 0.0001);
  const local = THREE.MathUtils.smoothstep((clamped - a.t) / span, 0, 1);
  return {
    pos: [
      THREE.MathUtils.lerp(a.pos[0], b.pos[0], local),
      THREE.MathUtils.lerp(a.pos[1], b.pos[1], local),
      THREE.MathUtils.lerp(a.pos[2], b.pos[2], local),
    ],
    look: [
      THREE.MathUtils.lerp(a.look[0], b.look[0], local),
      THREE.MathUtils.lerp(a.look[1], b.look[1], local),
      THREE.MathUtils.lerp(a.look[2], b.look[2], local),
    ],
    fov: THREE.MathUtils.lerp(a.fov, b.fov, local),
  };
}

export class GymScene {
  constructor(canvas, { reducedMotion = false, onProgress = () => {} } = {}) {
    this.canvas = canvas;
    this.reducedMotion = reducedMotion;
    this.onProgress = onProgress;
    this.isMobile = window.innerWidth <= 720;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);

    this.targetScroll = 0;
    this.smoothScroll = 0;
    this.mouseX = 0;
    this.mouseY = 0;
    this.smoothMouseX = 0;
    this.smoothMouseY = 0;
    this.scrollVelocity = 0;
    this.introProgress = this.reducedMotion ? 1 : 0;
    this.introActive = false;
    this.isVisible = true;
    this.disposed = false;
    this.clock = new THREE.Clock();
    this.fpsSamples = [];
    this.lastFrameTime = performance.now();
    this.rafId = null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0B0B0C');
    this.scene.fog = new THREE.FogExp2('#0B0B0C', 0.095);

    this.camera = new THREE.PerspectiveCamera(
      this.isMobile ? 50 : 40,
      window.innerWidth / window.innerHeight,
      0.08,
      36
    );

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.isMobile,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.isMobile ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this._setupLights();
    this._setupComposer();
    this._bindEvents();
  }

  _setupLights() {
    // Low cool-steel ambient fill (shadows stay deep but readable)
    this.hemiLight = new THREE.HemisphereLight('#8A8F98', '#0D0E10', 0.42);
    this.scene.add(this.hemiLight);

    // One strong warm key light pouring from the 5 AM doorway slit
    this.keyLight = new THREE.DirectionalLight('#FFD8B5', 3.4);
    this.keyLight.position.set(3.2, 4.4, -1.6);
    this.keyLight.castShadow = true;
    const shadowSize = this.isMobile ? 1024 : 2048;
    this.keyLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 14;
    this.keyLight.shadow.camera.left = -3.8;
    this.keyLight.shadow.camera.right = 3.8;
    this.keyLight.shadow.camera.top = 3.8;
    this.keyLight.shadow.camera.bottom = -1.2;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.normalBias = 0.025;
    this.scene.add(this.keyLight);

    // Crisp cool-steel rim / edge light separating silhouettes from #0B0B0C
    this.rimLight = new THREE.DirectionalLight('#B8C4D4', 1.45);
    this.rimLight.position.set(-3.4, 2.8, 2.6);
    this.scene.add(this.rimLight);

    // Overhead product-shot strip highlight focused on the bar knurling
    this.barHighlight = new THREE.SpotLight('#F2F0EB', 4.5, 9, Math.PI * 0.24, 0.72, 1.3);
    this.barHighlight.position.set(-0.4, 3.2, 1.45);
    this.barHighlight.target.position.set(-0.2, 0.35, 0.08);
    this.scene.add(this.barHighlight);
    this.scene.add(this.barHighlight.target);

    // Molten orange forge bounce light (breathes up only during Stop 4 "The Fire")
    this.forgeLight = new THREE.PointLight('#FF5A1F', 0.35, 8.5, 1.6);
    this.forgeLight.position.set(0.0, 0.52, 0.25);
    this.scene.add(this.forgeLight);
  }

  _setupComposer() {
    // Postprocessing used lightly: subtle bloom ONLY catches peak forge embers
    if (this.isMobile) {
      this.composer = null;
      return;
    }
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      0.32,
      0.55,
      0.86
    );
    this.composer.addPass(this.bloomPass);
  }

  async init() {
    this.onProgress(12, 'Loading environment');
    await this._loadEnvironmentMap();
    this.onProgress(52, 'Forging barbell');
    this.world = await createGymWorld(this.scene, {
      isMobile: this.isMobile,
      pixelRatio: this.pixelRatio,
    });
    this.onProgress(86, 'Locking collars');
    this._applyCameraState(0);
    // Render one clean warm-up frame before revealing
    this._renderFrame(0.016);
    this.onProgress(100, 'Ready');
    this.start();
  }

  _loadEnvironmentMap() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    return new Promise((resolve) => {
      const rgbe = new RGBELoader();
      rgbe.load(
        '/assets/hdri/gym_env.hdr',
        (hdr) => {
          hdr.mapping = THREE.EquirectangularReflectionMapping;
          const envRT = pmrem.fromEquirectangular(hdr);
          this.scene.environment = envRT.texture;
          this.scene.environmentIntensity = 0.58;
          hdr.dispose();
          pmrem.dispose();
          resolve(true);
        },
        (evt) => {
          if (evt.total > 0) {
            const pct = 12 + Math.round((evt.loaded / evt.total) * 34);
            this.onProgress(Math.min(46, pct), 'Loading reflections');
          }
        },
        () => {
          // Graceful local fallback: RoomEnvironment yields crisp studio metal reflections
          const envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
          this.scene.environment = envRT.texture;
          this.scene.environmentIntensity = 0.45;
          pmrem.dispose();
          resolve(false);
        }
      );
    });
  }

  setScrollProgress(p) {
    this.targetScroll = THREE.MathUtils.clamp(p, 0, 1);
  }

  _bindEvents() {
    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.isMobile = w <= 720;
      this.pixelRatio = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(this.pixelRatio);
      this.renderer.setSize(w, h);
      if (this.composer) {
        this.composer.setSize(w, h);
      }
      if (this.world?.dustMat) {
        this.world.dustMat.uniforms.uPixelRatio.value = this.pixelRatio;
      }
      if (this.world?.sparksMat) {
        this.world.sparksMat.uniforms.uPixelRatio.value = this.pixelRatio;
      }
    };

    this._onMouseMove = (e) => {
      this.mouseX = (e.clientX / window.innerWidth) * 2 - 1;
      this.mouseY = (e.clientY / window.innerHeight) * 2 - 1;
    };

    this._onVisibility = () => {
      this.isVisible = !document.hidden;
      if (this.isVisible) {
        this.lastFrameTime = performance.now();
      }
    };

    window.addEventListener('resize', this._onResize, { passive: true });
    window.addEventListener('pointermove', this._onMouseMove, { passive: true });
    document.addEventListener('visibilitychange', this._onVisibility);
  }

  _applyCameraState(t) {
    const kf = this.isMobile ? MOBILE_KEYFRAMES : DESKTOP_KEYFRAMES;
    const sample = sampleKeyframes(kf, t);

    // Subtle mouse parallax + alive handheld breath (calmed down in reduced motion mode)
    const elapsed = this.clock.getElapsedTime();
    const parallax = this.reducedMotion ? 0 : 1;
    const breathX = Math.sin(elapsed * 0.55) * 0.032 * parallax;
    const breathY = Math.cos(elapsed * 0.42) * 0.022 * parallax;

    // Subtle heavy bar tremor right as the 180 kg lift breaks off the floor (0.84 -> 0.92)
    const pullBreak = THREE.MathUtils.smoothstep(t, 0.82, 0.87) * (1.0 - THREE.MathUtils.smoothstep(t, 0.91, 0.96));
    const tremorX = Math.sin(elapsed * 52.0) * 0.008 * pullBreak * parallax;
    const tremorY = Math.cos(elapsed * 61.0) * 0.008 * pullBreak * parallax;

    const px = sample.pos[0] + this.smoothMouseX * 0.16 * parallax + breathX + tremorX;
    const py = sample.pos[1] - this.smoothMouseY * 0.09 * parallax + breathY + tremorY;
    const pz = sample.pos[2];

    this.camera.position.set(px, py, pz);
    this.camera.lookAt(
      sample.look[0] + this.smoothMouseX * 0.06 * parallax,
      sample.look[1] - this.smoothMouseY * 0.04 * parallax,
      sample.look[2]
    );
    // Subtle cinema dolly FOV kick from scroll velocity
    const fovKick = Math.min(2.2, Math.abs(this.scrollVelocity) * 14) * parallax;
    const targetFov = sample.fov + fovKick;
    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    // Light reacts softly to the mouse + rakes across power rack holes during Stop 3
    const rackSweep = THREE.MathUtils.smoothstep(t, 0.25, 0.42) * (1.0 - THREE.MathUtils.smoothstep(t, 0.56, 0.7));
    this.barHighlight.position.x = -0.4 + this.smoothMouseX * 0.68 * parallax + Math.sin(elapsed * 0.9) * 0.45 * rackSweep;
    this.barHighlight.position.z = 1.45 - this.smoothMouseY * 0.35 * parallax - rackSweep * 0.65;
    this.barHighlight.intensity = 4.5 + rackSweep * 2.8;

    if (!this.world) return;

    // Physical 3D plate slide-on reveal right as the site opens (0 -> 1 over 1.6s)
    this.world.barbell.setLoadProgress(this.introProgress);

    // 1) Subtle bar rotation during early stops so embossed metal sweeps the key light
    const spinT = THREE.MathUtils.clamp(t / 0.38, 0, 1);
    this.world.barbell.group.rotation.x = spinT * 0.44 + Math.sin(elapsed * 0.5) * 0.015 * parallax;

    // 2) Stop 4 "THE FIRE" (0.68 -> 0.96): peaks squarely when "Steel is made in fire." settles!
    const heatIn = THREE.MathUtils.smoothstep(t, 0.68, 0.81);
    const heatOut = 1.0 - THREE.MathUtils.smoothstep(t, 0.88, 0.96);
    const baseHeat = THREE.MathUtils.clamp(heatIn * heatOut, 0, 1);
    // Subtle molten furnace pulse
    const furnacePulse = baseHeat > 0.02 ? 0.92 + 0.08 * Math.sin(elapsed * 2.6) : 1.0;
    const heat = baseHeat * furnacePulse;

    this.world.heatUniform.value = heat;
    this.world.dustMat.uniforms.uHeat.value = heat;
    this.world.shaftMat.uniforms.uHeatMix.value = heat;
    this.world.emberMat.opacity = heat * 0.78;
    if (this.world.sparksMat) {
      this.world.sparksMat.uniforms.uHeat.value = Math.max(heat, t > 0.88 ? 0.36 : 0);
      this.world.sparks.position.y = Math.max(0, this.world.barbell.group.position.y - this.world.barbell.restHeight);
    }

    // Gentle dawn-wind sway on volumetric doorway light shaft
    if (this.world.shaft && !this.reducedMotion) {
      this.world.shaft.rotation.z = -0.38 + Math.sin(elapsed * 0.38) * 0.018;
    }

    // Forge point light warms the steel and rubber floor with rich ember bounce
    this.forgeLight.intensity = 0.22 + heat * 9.8;
    this.forgeLight.position.y = 0.44 + heat * 0.16;
    this.forgeLight.position.z = 0.38;
    this.keyLight.intensity = THREE.MathUtils.lerp(3.4, 1.5, heat * 0.72);

    // 3) Stop 5 "THE LIFT" (0.83 -> 1.00): bar bends slightly, peels off the floor, rises to top
    const bendT = THREE.MathUtils.smoothstep(t, 0.81, 0.91);
    const liftT = THREE.MathUtils.smoothstep(t, 0.85, 1.0);
    const easedLift = Math.pow(liftT, 1.3);

    this.world.barbell.setBend(bendT * (0.4 + easedLift * 0.65));
    this.world.barbell.group.position.y = this.world.barbell.restHeight + easedLift * 1.12;
    this.world.barbell.group.position.z = 0.24 - easedLift * 0.04;
    // Slight resting warm glow lingers on the edges as it locks at top
    if (t > 0.9) {
      this.world.heatUniform.value = Math.max(this.world.heatUniform.value, 0.09);
      this.forgeLight.intensity = Math.max(this.forgeLight.intensity, 1.35);
    }

    // Subtle light shaft fade during close-up so it never washes out embossed lettering
    const closeupFade = 1.0 - THREE.MathUtils.smoothstep(t, 0.14, 0.23) * (1.0 - THREE.MathUtils.smoothstep(t, 0.28, 0.38));
    this.world.shaftMat.uniforms.uOpacity.value = 0.13 * (0.45 + 0.55 * closeupFade);
  }

  _renderFrame(dt) {
    const t = this.clock.getElapsedTime();
    if (this.world) {
      this.world.timeUniform.value = t;
      this.world.dustMat.uniforms.uTime.value = this.reducedMotion ? 0 : t;
      this.world.shaftMat.uniforms.uTime.value = this.reducedMotion ? 0 : t;
      if (this.world.sparksMat) {
        this.world.sparksMat.uniforms.uTime.value = this.reducedMotion ? 0 : t;
      }
    }

    if (this.introActive && this.introProgress < 1) {
      this.introProgress = Math.min(1, this.introProgress + dt * 0.82);
    }

    const prevScroll = this.smoothScroll;
    const damp = this.reducedMotion ? 1.0 : Math.min(1, dt * 8.5);
    this.smoothScroll += (this.targetScroll - this.smoothScroll) * damp;
    this.scrollVelocity = (this.smoothScroll - prevScroll) / Math.max(dt, 0.008);
    this.smoothMouseX += (this.mouseX - this.smoothMouseX) * Math.min(1, dt * 5.0);
    this.smoothMouseY += (this.mouseY - this.smoothMouseY) * Math.min(1, dt * 5.0);

    this._applyCameraState(this.smoothScroll);

    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  playPlateIntro() {
    if (this.reducedMotion) {
      this.introProgress = 1;
      return;
    }
    this.introProgress = 0.0;
    this.introActive = true;
  }

  start() {
    const tick = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);
      if (!this.isVisible) return;

      const now = performance.now();
      const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
      this.lastFrameTime = now;

      if (dt > 0.001) {
        this.fpsSamples.push(1 / dt);
        if (this.fpsSamples.length > 60) this.fpsSamples.shift();
      }

      this._renderFrame(dt);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  jumpToProgress(p) {
    this.targetScroll = THREE.MathUtils.clamp(p, 0, 1);
    this.smoothScroll = this.targetScroll;
    this._renderFrame(0.016);
  }

  getAverageFps() {
    if (!this.fpsSamples.length) return 0;
    return Math.round(this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('pointermove', this._onMouseMove);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.renderer.dispose();
  }
}
