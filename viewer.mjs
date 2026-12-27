import { build } from "esbuild";
import { writeFileSync } from "node:fs";

const { outputFiles } = await build({
  entryPoints: ["app/viewer.tsx"], bundle: true, minify: true, write: false, outdir: "out", jsx: "automatic",
  target: "es2022", legalComments: "none", loader: { ".woff2": "dataurl" }, define: { "process.env.NODE_ENV": '"production"' },
});
const text = (end) => outputFiles.find((f) => f.path.endsWith(end)).text;
writeFileSync("tracelens/viewer.html", `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TraceLens</title>
<style>${text(".css")}</style>
<div id="root"></div>
<script>window.TRACELENS = /*RUN*/null</script>
<script>${text(".js").replaceAll("</script", "<\\/script")}</script>
</html>
`);
