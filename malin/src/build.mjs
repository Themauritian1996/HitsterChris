// Construit ../index.html : node build.mjs [sortie]   (npm i esbuild)
import { readFileSync as R, writeFileSync as W } from "node:fs";
import { createHash } from "node:crypto";
import { transform } from "esbuild";
const d = new URL(".", import.meta.url), r = (f) => R(new URL(f, d), "utf8");
let js = r("app.js").replace("  /* @include plus.js */", () => r("plus.js"));
const css = r("style.css") + r("plus.css"), ver = createHash("sha256").update(js + css).digest("hex").slice(0, 10);
js = js.replace(/var n3 = "[^"]*"/, `var n3 = "${ver}"`);
const out = await transform(js, { minify: true, charset: "utf8", target: "es2020", legalComments: "none" });
W(process.argv[2] || new URL("../index.html", d), r("head.html") + css + "</style><script>" + out.code.trim() + "</script></body></html>");
console.log("version", ver, out.code.length);
