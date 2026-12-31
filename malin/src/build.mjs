// Construit ../index.html : node build.mjs [sortie]   (npm i esbuild)
import { readFileSync as R, writeFileSync as W } from "node:fs";
import { createHash } from "node:crypto";
import { transform } from "esbuild";
const d = new URL(".", import.meta.url), r = (f) => R(new URL(f, d), "utf8");
let js = r("app.js").replace("  /* @include plus.js */", () => r("plus.js"));
const art = R(new URL("observatoire.webp",d)).toString("base64");
js = js.replace("  /* @include observatoire.js */",()=>r("observatoire.js"));
const painting = '<svg width="0" height="0" aria-hidden="true" style="position:absolute"><defs><image id="malin-sky" width="1000" height="1000" href="data:image/webp;base64,'+art+'"/></defs></svg>';
const css = r("style.css") + r("plus.css"), ver = createHash("sha256").update(js + css + art).digest("hex").slice(0, 10);
js = js.replace(/var n3 = "[^"]*"/, `var n3 = "${ver}"`);
const out = await transform(js, { minify: true, charset: "utf8", target: "es2020", legalComments: "none" });
W(process.argv[2] || new URL("../index.html", d), r("head.html") + css + "</style>" + painting + "<script>" + out.code.trim() + "</script></body></html>");
console.log("version", ver, out.code.length);
