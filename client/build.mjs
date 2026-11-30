// Client bundle for Voice Hisaab (standalone).
//
// Bun.build with the HTML entrypoint: Bun bundles the <script> in
// index.html (src/main.tsx) plus the Tailwind stylesheet it imports, and
// writes a ready-to-serve dist/ (index.html + hashed assets).

import tailwind from "bun-plugin-tailwind";

const result = await Bun.build({
  entrypoints: ["./index.html"],
  outdir: "./dist",
  target: "browser",
  minify: true,
  plugins: [tailwind],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.log(
  "Client built:",
  result.outputs.map((o) => o.path).join(", "),
);
