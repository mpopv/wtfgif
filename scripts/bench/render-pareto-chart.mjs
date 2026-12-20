import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { root } from "../lib/paths.mjs";
import { coordinate, escapeXml, niceMaximum } from "./lib/svg.mjs";

const COLORS = {
	wtfgif: "#00785e",
	native: "#285cc0",
	wasm: "#8145ad",
	javascript: "#475767",
};
const FAMILY_LABELS = {
	wtfgif: "wtfgif (Rust/Wasm)",
	native: "sharp (native libvips)",
	wasm: "Other Wasm builds",
	javascript: "JavaScript",
};
const WASM_LIBRARIES = new Set([
	"gifski-wasm",
	"wasm-vips",
	"magick-wasm",
	"ffmpeg-wasm",
]);
const FRONTIER_COLOR = "#b34b3f";

function family(id) {
	if (id.startsWith("wtfgif")) return "wtfgif";
	if (id.startsWith("sharp")) return "native";
	if (WASM_LIBRARIES.has(id)) return "wasm";
	return "javascript";
}

function formatQuality(row) {
	return row.quality.psnrDb === null
		? "lossless"
		: `${row.quality.psnrDb.toFixed(2)} dB`;
}

function overlaps(a, b) {
	return (
		a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
	);
}

function bounds(x1, y1, x2, y2, gap = 0) {
	return {
		left: Math.min(x1, x2) - gap,
		right: Math.max(x1, x2) + gap,
		top: Math.min(y1, y2) - gap,
		bottom: Math.max(y1, y2) + gap,
	};
}

// Keep each label clear of the data, the frontier and earlier labels.
// Prefer short leaders. Route them through open space in crowded areas.
function placeLabels(points, plot, steps) {
	const obstacles = points.map(({ x, y }) => bounds(x, y, x, y, 11));
	for (let i = 1; i < steps.length; i++) {
		obstacles.push(bounds(...steps[i - 1], ...steps[i], 4));
	}
	// Separate points in the highest size band into two rows. Pack labels
	// from right to left in time order so their leaders do not cross.
	const height = 57;
	const top = Math.min(...points.map((point) => point.y));
	const group = points.filter(
		(point) => point.y < top + 24 && !point.row.paretoOptimal,
	);
	const placed = [];
	const above = top - 54;
	const below = Math.max(...group.map((point) => point.y)) + 15;
	const labelWidth = (point) => Math.max(126, point.name.length * 7.5 + 10);
	for (const side of [0, 1]) {
		let right = plot.right;
		const y = side ? below : above;
		const labelTop = side ? y : y - height;
		for (const point of group.filter((_, i) => i % 2 === side).reverse()) {
			const width = labelWidth(point);
			const center = Math.min(right - width / 2, point.x + 56);
			const box = bounds(
				center - width / 2,
				labelTop,
				center + width / 2,
				labelTop + height,
			);
			if (
				box.left < plot.left ||
				box.top < plot.top ||
				box.bottom > plot.bottom ||
				obstacles.some((other) => overlaps(box, other))
			)
				continue;
			placed.push({
				point,
				box,
				x: Math.max(
					center - width / 2 + 12,
					Math.min(point.x, center + width / 2 - 12),
				),
				y,
			});
			obstacles.push(box);
			right = box.left - 4;
		}
	}
	const leaders = [];
	for (const point of points.filter(
		(point) => !placed.some((label) => label.point === point),
	)) {
		const width = labelWidth(point);
		let best;
		for (let dy = 0; dy < plot.bottom - plot.top; dy += 12) {
			if (best && dy > best.cost + height) break;
			for (const offset of dy ? [-dy, dy] : [0]) {
				const top = point.y + offset - height / 2;
				if (top < plot.top || top + height > plot.bottom) continue;
				for (const dx of [
					12,
					-width - 12,
					-width / 2,
					-width / 4,
					(-3 * width) / 4,
					50,
					-width - 50,
					100,
					-width - 100,
					plot.right - width - point.x,
					plot.left - point.x,
				]) {
					const left = point.x + dx;
					if (left < plot.left || left + width > plot.right) continue;
					const box = bounds(left, top, left + width, top + height);
					if (obstacles.some((other) => overlaps(box, other))) continue;
					const x = Math.max(left, Math.min(point.x, box.right));
					const y = Math.max(top, Math.min(point.y, box.bottom));
					const line = bounds(point.x, point.y, x, y, 1);
					const cost =
						Math.hypot(x - point.x, y - point.y) +
						80 * placed.filter((label) => overlaps(line, label.box)).length +
						80 * leaders.filter((leader) => overlaps(leader, box)).length +
						12 * leaders.filter((leader) => overlaps(leader, line)).length;
					if (!best || cost < best.cost)
						best = { point, box, x, y, line, cost };
				}
			}
		}
		if (!best) throw new Error(`Cannot place the label for ${point.name}`);
		placed.push(best);
		obstacles.push(best.box);
		leaders.push(best.line);
	}
	return placed;
}

export function renderParetoChart(receipt) {
	const width = 1200;
	const height = 1000;
	const plot = { left: 82, right: width - 40, top: 144, bottom: 805 };
	const rows = receipt.results.toSorted((a, b) => a.medianMs - b.medianMs);
	const labels = new Map(
		receipt.implementations.map((value) => [value.id, value.label]),
	);
	const start = Math.log10(rows[0].medianMs) - 0.5;
	const end = Math.log10(rows.at(-1).medianMs) + 0.42;
	const sizes = rows.map((row) => row.bytes / 1024);
	const step = niceMaximum(
		Math.max(1, Math.max(...sizes) - Math.min(...sizes)) / 5,
	);
	const low = Math.max(0, Math.floor(Math.min(...sizes) / step));
	const high = Math.ceil(Math.max(...sizes) / step) + 1;
	const x = (ms) =>
		coordinate(
			plot.left +
				((Math.log10(ms) - start) / (end - start)) * (plot.right - plot.left),
		);
	const y = (kib) =>
		coordinate(
			plot.bottom -
				((kib / step - low) / (high - low)) * (plot.bottom - plot.top),
		);
	const points = rows.map((row) => ({
		row,
		x: x(row.medianMs),
		y: y(row.bytes / 1024),
		family: family(row.implementation),
		name: labels.get(row.implementation) ?? row.implementation,
		detail: `${row.medianMs.toFixed(row.medianMs < 10 ? 3 : 1)} ms · ${(row.bytes / 1024).toFixed(1)} KiB`,
	}));
	const frontier = points.filter((point) => point.row.paretoOptimal);
	const steps = [];
	for (const point of frontier) {
		if (steps.length) steps.push([point.x, steps.at(-1)[1]]);
		steps.push([point.x, point.y]);
	}
	const fixture = receipt.fixture;
	const elements = [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title desc">`,
		'<title id="title">GIF encoding time and file size</title>',
		`<desc id="desc">${escapeXml(`Median encode time and file size for ${rows.length} configurations. The Pareto frontier includes ${frontier.map((point) => point.name).join(", ")}. Diamonds mark the frontier for time, size and RGB PSNR with exact playback. Each label gives the time, size and RGB PSNR.`)}</desc>`,
		'<rect width="100%" height="100%" fill="#ffffff"/>',
		'<g font-family="ui-sans-serif, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" fill="#172630">',
		'<text x="40" y="45" font-size="27" font-weight="700">GIF encoding time and file size</text>',
		`<text x="${width - 40}" y="43" font-size="14" font-weight="600" fill="#51606a" text-anchor="end">${escapeXml(`wtfgif source ${receipt.environment.commit.slice(0, 7)}${receipt.environment.dirty ? " + local changes" : ""}   ·   Node.js ${receipt.environment.node}   ·   ${receipt.environment.cpu}`)}</text>`,
		`<text x="40" y="74" font-size="15" fill="#51606a">${escapeXml(`${fixture.label}   ·   ${fixture.frameCount} frames at ${fixture.width}×${fixture.height}   ·   First encode after initialization in ${receipt.benchmark.processesPerImplementation} fresh processes per configuration`)}</text>`,
		...Object.entries(FAMILY_LABELS).map(([key, label], index) => {
			const x = 40 + index * 190;
			return `<circle cx="${x + 6}" cy="110" r="6" fill="${COLORS[key]}"/><text x="${x + 20}" y="115" font-size="14" fill="#344956">${escapeXml(label)}</text>`;
		}),
		`<path d="M760 110 h40" stroke="${FRONTIER_COLOR}" stroke-width="2" stroke-dasharray="6 4"/><text x="812" y="115" font-size="14" fill="${FRONTIER_COLOR}">Time and size</text>`,
		'<path d="M966 102 l8 8 -8 8 -8 -8 Z" fill="#344956"/><text x="986" y="115" font-size="14" fill="#344956">Time, size and PSNR</text>',
	];
	for (let decade = Math.floor(start); decade <= Math.ceil(end); decade++) {
		for (const multiplier of [1, 2, 5]) {
			const time = Number((multiplier * 10 ** decade).toPrecision(2));
			const gridX = x(time);
			if (gridX < plot.left || gridX > plot.right) continue;
			elements.push(
				`<line x1="${gridX}" y1="${plot.top}" x2="${gridX}" y2="${plot.bottom}" stroke="#e3e8eb"/>`,
				`<text x="${gridX}" y="${plot.bottom + 21}" text-anchor="middle" font-size="13" fill="#526571">${time} ms</text>`,
			);
		}
	}
	for (let i = low; i <= high; i++) {
		const gridY = y(i * step);
		elements.push(
			`<line x1="${plot.left}" y1="${gridY}" x2="${plot.right}" y2="${gridY}" stroke="#e3e8eb"/>`,
			`<text x="${plot.left - 12}" y="${gridY + 4}" text-anchor="end" font-size="13" fill="#526571">${coordinate(i * step)} KiB</text>`,
		);
	}
	elements.push(
		`<text x="${(plot.left + plot.right) / 2}" y="${plot.bottom + 48}" text-anchor="middle" font-size="14" fill="#344956">Median encode time (logarithmic scale)</text>`,
		`<polyline points="${steps.map((step) => step.join(",")).join(" ")}" fill="none" stroke="${FRONTIER_COLOR}" stroke-width="2" stroke-dasharray="6 4"/>`,
	);
	const placed = placeLabels(points, plot, steps);
	for (const { point, x, y } of placed) {
		elements.push(
			`<line x1="${point.x}" y1="${point.y}" x2="${coordinate(x)}" y2="${coordinate(y)}" stroke="${COLORS[point.family]}" opacity="0.6" stroke-width="1.2"/>`,
		);
	}
	for (const point of points) {
		const color = COLORS[point.family];
		if (point.row.paretoOptimal) {
			elements.push(
				`<circle cx="${point.x}" cy="${point.y}" r="9" fill="#fff" stroke="${FRONTIER_COLOR}" stroke-width="1.6"/>`,
			);
		}
		elements.push(
			point.row.qualityParetoOptimal
				? `<path d="M${point.x} ${coordinate(point.y - 8)} l8 8 -8 8 -8 -8 Z" fill="${color}" stroke="#fff" stroke-width="1.5"/>`
				: `<circle cx="${point.x}" cy="${point.y}" r="5" fill="${color}" stroke="#fff" stroke-width="1.5"/>`,
		);
	}
	for (const { point, box } of placed) {
		const left = coordinate(box.left + 5);
		elements.push(
			`<rect x="${coordinate(box.left)}" y="${coordinate(box.top)}" width="${coordinate(box.right - box.left)}" height="57" fill="#fff" fill-opacity="0.95"/>`,
			`<text x="${left}" y="${coordinate(box.top + 16)}" font-size="14" font-weight="700" fill="${COLORS[point.family]}">${escapeXml(point.name)}</text>`,
			`<text x="${left}" y="${coordinate(box.top + 33)}" font-size="13" fill="#344956">${escapeXml(point.detail)}</text>`,
			`<text x="${left}" y="${coordinate(box.top + 49)}" font-size="13" fill="#51606a">${formatQuality(point.row)} PSNR</text>`,
		);
	}
	const inexact = points.filter(
		(point) => point.row.quality.alphaAgreementPercent < 100,
	);
	const accuracy = inexact.map(
		({ name, row }) =>
			`${name} (${row.quality.alphaAgreementPercent.toFixed(2)}%)`,
	);
	elements.push(
		`<line x1="40" y1="876" x2="${width - 40}" y2="876" stroke="#d6e0e5"/>`,
		`<text x="40" y="902" font-size="14" font-weight="600" fill="${FRONTIER_COLOR}">The dashed line marks the Pareto frontier for time and file size. Smaller files are lower. Faster encoders are farther left.</text>`,
		'<text x="40" y="926" font-size="14" fill="#344956">Diamonds mark the frontier for time, size and RGB PSNR among outputs with exact transparency, loop count and frame delays.</text>',
		'<text x="40" y="950" font-size="14" fill="#344956">Higher PSNR means less color error on opaque pixels.</text>',
		`<text x="40" y="974" font-size="14" fill="#51606a">${escapeXml(accuracy.length ? `Transparency matched every pixel except in ${new Intl.ListFormat("en").format(accuracy)}.` : "Transparency matched every pixel.")}</text>`,
		"</g>",
		"</svg>",
	);
	return `${elements.join("\n")}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const input = process.argv[2] ?? path.join(root, "benchmarks", "pareto.json");
	const output =
		process.argv[3] ?? path.join(root, "docs", "encoder-pareto.svg");
	const receipt = JSON.parse(await readFile(input, "utf8"));
	await writeFile(output, renderParetoChart(receipt));
	console.log(`Rendered ${path.relative(root, output)}`);
}
