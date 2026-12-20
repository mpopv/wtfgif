import { deepStrictEqual } from "node:assert";
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GifReader } from "omggif";
import { chromium } from "playwright";
import { build, createServer, preview } from "vite";
import { installPackage } from "../lib/package-consumer.mjs";
import { withTemporaryDirectory } from "../lib/temporary.mjs";

// Each entry must load its own bindings and produce a GIF in development
// and production without any manual copying of Wasm assets.
await withTemporaryDirectory("wtfgif-browser-", async (temporaryRoot) => {
	const { consumerDir } = installPackage(temporaryRoot);
	writeFileSync(
		join(consumerDir, "index.html"),
		'<script type="module" src="./main.js"></script>',
	);
	const config = {
		root: realpathSync(consumerDir),
		configFile: false,
		logLevel: "error",
	};
	const browser = await chromium.launch();
	try {
		for (const entry of ["wtfgif", "wtfgif/encode"]) {
			writeFileSync(
				join(consumerDir, "main.js"),
				`
					import { initializeWasmGlobally, encodeRgbaGifFrames } from "${entry}";
					globalThis.gif = initializeWasmGlobally().then(() => Array.from(
						encodeRgbaGifFrames({
							width: 1, height: 1, frames: Uint8Array.of(255, 0, 0, 255),
							mode: "smallest",
						})
					));
				`,
			);
			const serverOptions = { host: "127.0.0.1", port: 0 };
			for (const mode of ["production", "development"]) {
				process.env.NODE_ENV = mode;
				if (mode === "production") await build(config);
				const server =
					mode === "production"
						? await preview({ ...config, preview: serverOptions })
						: await (
								await createServer({ ...config, server: serverOptions })
							).listen();
				try {
					const page = await browser.newPage();
					await page.goto(server.resolvedUrls.local[0]);
					const bytes = await page.evaluate(() => globalThis.gif);
					const pixels = new Uint8Array(4);
					new GifReader(Uint8Array.from(bytes)).decodeAndBlitFrameRGBA(
						0,
						pixels,
					);
					deepStrictEqual(pixels, Uint8Array.of(255, 0, 0, 255));
					await page.close();
					console.log(`Vite ${mode} passed for ${entry} in Chromium.`);
				} finally {
					await server.close();
				}
			}
		}
	} finally {
		await browser.close();
	}
});
