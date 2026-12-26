import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const hdriDir = path.join(rootDir, 'public', 'assets', 'hdri');
const texDir = path.join(rootDir, 'public', 'assets', 'textures');

const USER_AGENT = 'HarshasGymConcept/1.0 (+https://polyhaven.com)';

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(dest, buf);
  return buf.length;
}

async function pickAndDownloadHdri(candidates, outName) {
  for (const id of candidates) {
    try {
      const files = await fetchJson(`https://api.polyhaven.com/files/${id}`);
      const hdrUrl =
        files?.hdri?.['1k']?.hdr?.url ||
        files?.hdri?.['2k']?.hdr?.url;
      if (!hdrUrl) continue;
      const dest = path.join(hdriDir, outName);
      const bytes = await downloadFile(hdrUrl, dest);
      console.log(`HDRI ${id} -> ${outName} (${Math.round(bytes / 1024)} KB)`);
      return id;
    } catch (err) {
      console.warn(`HDRI candidate ${id} failed: ${err.message}`);
    }
  }
  throw new Error('Could not download any HDRI candidate');
}

function findMapUrl(files, keys, res = '1k') {
  for (const key of keys) {
    const entry = files?.[key]?.[res];
    if (entry?.jpg?.url) return { url: entry.jpg.url, ext: 'jpg' };
    if (entry?.png?.url) return { url: entry.png.url, ext: 'png' };
  }
  return null;
}

async function pickAndDownloadTexture(candidates, prefix, maps) {
  for (const id of candidates) {
    try {
      const files = await fetchJson(`https://api.polyhaven.com/files/${id}`);
      const resolved = {};
      let ok = true;
      for (const [slot, keys] of Object.entries(maps)) {
        const hit = findMapUrl(files, keys, '1k');
        if (!hit) {
          ok = false;
          break;
        }
        resolved[slot] = hit;
      }
      if (!ok) continue;

      for (const [slot, hit] of Object.entries(resolved)) {
        const dest = path.join(texDir, `${prefix}_${slot}.${hit.ext}`);
        const bytes = await downloadFile(hit.url, dest);
        console.log(`TEX ${id} [${slot}] -> ${prefix}_${slot}.${hit.ext} (${Math.round(bytes / 1024)} KB)`);
      }
      return id;
    } catch (err) {
      console.warn(`Texture candidate ${id} failed: ${err.message}`);
    }
  }
  console.warn(`Skipping ${prefix}: no matching Poly Haven asset found.`);
  return null;
}

async function main() {
  await fs.mkdir(hdriDir, { recursive: true });
  await fs.mkdir(texDir, { recursive: true });

  const manifest = {};

  manifest.hdri = await pickAndDownloadHdri(
    ['studio_small_08', 'studio_small_09', 'industrial_workshop_foundry', 'artist_workshop', 'warehouse_01'],
    'gym_env.hdr'
  );

  manifest.concrete = await pickAndDownloadTexture(
    ['concrete_floor_worn_001', 'concrete_floor_02', 'concrete_wall_008', 'rough_concrete'],
    'concrete',
    {
      diff: ['Diffuse', 'diff'],
      rough: ['Rough', 'rough'],
      nor: ['nor_gl', 'Normal', 'nor_dx'],
    }
  );

  manifest.metal = await pickAndDownloadTexture(
    ['metal_plate', 'corrugated_iron', 'blue_metal_plate', 'metal_plate_02'],
    'metal',
    {
      diff: ['Diffuse', 'diff'],
      rough: ['Rough', 'rough'],
      nor: ['nor_gl', 'Normal', 'nor_dx'],
    }
  );

  manifest.rubber = await pickAndDownloadTexture(
    ['rubber_tiles', 'black_painted_planks', 'asphalt_02', 'dark_planks'],
    'rubber',
    {
      diff: ['Diffuse', 'diff'],
      rough: ['Rough', 'rough'],
      nor: ['nor_gl', 'Normal', 'nor_dx'],
    }
  );

  await fs.writeFile(
    path.join(rootDir, 'public', 'assets', 'manifest.json'),
    JSON.stringify(manifest, null, 2)
  );
  console.log('Saved public/assets/manifest.json:', manifest);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
