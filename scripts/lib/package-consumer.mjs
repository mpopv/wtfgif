import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertWasmVariantArtifacts } from "../build/wasm-variants.mjs";
import { root } from "./paths.mjs";

const parsePackResult = (output) => {
	let jsonStart = output.lastIndexOf("[");
	while (jsonStart !== -1) {
		try {
			const result = JSON.parse(output.slice(jsonStart));
			if (Array.isArray(result)) {
				return result[0];
			}
		} catch {
			// npm 10 can print lifecycle output before the JSON payload.
		}
		jsonStart = output.lastIndexOf("[", jsonStart - 1);
	}
	throw new Error("npm pack did not return a JSON payload.");
};

export function installPackage(temporaryRoot) {
	assertWasmVariantArtifacts(root, "dist");
	const consumerDir = join(temporaryRoot, "consumer");
	const run = (command, args, options = {}) =>
		execFileSync(command, args, {
			cwd: consumerDir,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, npm_config_dry_run: "false" },
			...options,
		});

	const packJson = execFileSync(
		"npm",
		[
			"pack",
			"--silent",
			"--ignore-scripts",
			"--pack-destination",
			temporaryRoot,
			"--json",
		],
		{
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, npm_config_dry_run: "false" },
		},
	);
	const packResult = parsePackResult(packJson);
	if (!packResult?.filename) {
		throw new Error("npm pack did not return a package filename.");
	}
	const tarball = resolve(temporaryRoot, packResult.filename);

	mkdirSync(consumerDir);
	writeFileSync(
		join(consumerDir, "package.json"),
		JSON.stringify({ name: "wtfgif-package-test", private: true }, null, 2),
	);
	run("npm", [
		"install",
		"--ignore-scripts",
		"--no-audit",
		"--no-fund",
		tarball,
	]);
	return { consumerDir, run };
}
