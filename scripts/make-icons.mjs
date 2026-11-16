// Generates the PWA icons from scripts/icon.svg (GDD 19). Run with `npm run icons` after
// changing the SVG and commit the PNGs; the build and CI only copy them from public/.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const src = fileURLToPath(new URL('./icon.svg', import.meta.url));
const out = fileURLToPath(new URL('../public/icons/', import.meta.url));

// The SVG is full-bleed with its artwork inside the maskable safe zone. The maskable icon
// uses it as is; the others are zoomed so the machine is larger (they are not cropped).
// Every icon is opaque, as iOS requires for the home-screen icon.
const ZOOM = 1.25;
const targets = [
  ['icon-192.png', 192, ZOOM],
  ['icon-512.png', 512, ZOOM],
  ['icon-512-maskable.png', 512, 1],
  ['apple-touch-icon.png', 180, ZOOM],
  ['favicon-32.png', 32, ZOOM],
];

await mkdir(out, { recursive: true });
for (const [name, size, zoom] of targets) {
  const big = Math.round(size * zoom);
  const inset = Math.floor((big - size) / 2);
  await sharp(src, { density: 300 })
    .resize(big, big)
    .extract({ left: inset, top: inset, width: size, height: size })
    .flatten({ background: '#002B36' })
    .png()
    .toFile(out + name);
  console.log(`${name} ${size}x${size}`);
}
