import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// PDF.js fetches these by name from a folder it's told about, so they can't
// go through the bundler, which would rename them: character maps, the
// fonts a PDF may use without carrying them, and the image decoders. The
// version is in the folder's name because /assets/ is cached for good.
function pdfjsFiles(): Plugin {
  const manifest = createRequire(import.meta.url).resolve("pdfjs-dist/package.json");
  const root = dirname(manifest);
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  const base = `assets/pdfjs-${version}`;
  const names = ["cmaps", "standard_fonts", "wasm"].flatMap((folder) =>
    readdirSync(join(root, folder))
      // WebAssembly is off (lib/pdf.ts), so only its replacements ship.
      .filter((name) => folder !== "wasm" || /_nowasm_fallback\.js$|^LICENSE.*(JBIG2|OPENJPEG)$/.test(name))
      // Liberation Sans is GPL, and NMBM were told nothing they ship is
      // (docs/THIRD_PARTY.md). A PDF that asks for Helvetica or Arial
      // without carrying it gets the device's own.
      .filter((name) => !/liberation/i.test(name))
      .map((name) => `${folder}/${name}`),
  );
  return {
    name: "pdfjs-files",
    generateBundle() {
      for (const name of names) {
        this.emitFile({ type: "asset", fileName: `${base}/${name}`, source: readFileSync(join(root, name)) });
      }
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const name = names.find((n) => req.url === `/${base}/${n}`);
        if (!name) return next();
        if (name.endsWith(".js")) res.setHeader("content-type", "text/javascript");
        res.end(readFileSync(join(root, name)));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), pdfjsFiles()],
  build: {
    // The browsers the app has always been built for. Vite's own default
    // moves up with each version and would leave out an older iPad, which
    // is what a kiosk or a client's phone may well be.
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8080",
      "/auth": "http://localhost:8080",
    },
  },
});
