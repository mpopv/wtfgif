import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { root } from "../lib/paths.mjs";
import { wasmPackageFiles, wasmVariants } from "./wasm-variants.mjs";

for (const wasmPackage of wasmVariants) {
	const sourceDir = join(root, "crates", "wtfgif-core", wasmPackage.source);
	const targetDir = join(root, "dist", wasmPackage.dist);
	const missing = wasmPackageFiles.filter(
		(file) => !existsSync(join(sourceDir, file)),
	);
	if (missing.length > 0) {
		console.warn(
			`Skipping ${wasmPackage.label} Wasm core copy; run npm run build:wasm first. Missing: ${missing.join(", ")}`,
		);
		continue;
	}

	mkdirSync(targetDir, { recursive: true });
	for (const file of wasmPackageFiles) {
		const source = join(sourceDir, file);
		const target = join(targetDir, file);
		if (file === "wtfgif_core.d.ts" && !wasmPackage.feature) {
			// wasm-bindgen emits WtfGifCore[Symbol.dispose] for the full module.
			writeFileSync(
				target,
				`/// <reference lib="esnext.disposable" />\n${readFileSync(source, "utf8")}`,
			);
		} else {
			copyFileSync(source, target);
		}
	}
	writeFileSync(
		join(targetDir, "package.json"),
		`${JSON.stringify({ type: wasmPackage.moduleType }, null, 2)}\n`,
	);
}

// Vite puts optimized dependencies in a cache without their Wasm files.
// Import the asset URLs explicitly in development. Production keeps the
// standard wasm-bindgen loader and downloads only the selected binary.
for (const [entry, dir] of [
	["index", "wasm-web"],
	["encode", "wasm-quality-web"],
]) {
	writeFileSync(
		join(root, "dist", `${entry}.dev.mjs`),
		`
export * from "./${entry}.mjs";
import { initializeWasmGlobally as init, getWasmStatus } from "./${entry}.mjs";
import * as scalar from "./${dir}/wtfgif_core.js";
import * as simd from "./${dir}-simd/wtfgif_core.js";
import scalarURL from "./${dir}/wtfgif_core_bg.wasm?url";
import simdURL from "./${dir}-simd/wtfgif_core_bg.wasm?url";

export function initializeWasmGlobally(source) {
    if (source !== undefined) return init(source);
    const status = getWasmStatus();
    if (status.initialized) return init();
    const binding = status.simd ? simd : scalar;
    const url = status.simd ? simdURL : scalarURL;
    return init({ ...binding, default: () => binding.default({ module_or_path: url }) });
}
`,
	);
}
