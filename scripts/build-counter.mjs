import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('build', { recursive: true });
const screens = {
	'glance-strip': [680, 380, 'display:flex;gap:40px', [
		['sidebar', 'Collapsed (default): everything visible, no click needed', false, [
			{ visible: true, percent: 16, time: '4h 48m', reset: '12:30 AM' },
			{ visible: true, percent: 24, time: '13h 48m', reset: 'Wed 09:30 AM' }
		], {
			caption: 'Severity: warning (70%+) · critical (90%+)',
			meters: [
				{ visible: true, percent: 75, time: '1h 12m', reset: '12:30 AM' },
				{ visible: true, percent: 92, time: '4h 10m', reset: 'Wed 09:30 AM' }
			]
		}],
		['sidebar', 'Expanded: opens inline, nothing floats over your chat', true]
	]],
	placements: [720, 300, 'display:flex;flex-direction:column;gap:22px', [
		['composer', 'Placement: above composer (one slim line, same data, same gear)'],
		['header', 'Placement: header (compact pill; click expands a dropdown, gear always present)']
	]],
	settings: [400, 640]
};

for (const [screen, [width, height, layout, examples]] of Object.entries(screens)) {
	writeFileSync('build/' + screen + '.html', `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${screen}</title>
<style>body{margin:0;background:#0E0E10;width:${width}px;height:${height}px}</style>
<body><div id="preview"></div><script src="../content-components/usage_chip.js"></script>
<script>
const root = CounterView.root(document.getElementById('preview'));
${examples ? `const canvas = document.createElement('div');
canvas.className = 'w';
canvas.style.cssText = 'width:${width}px;height:${height}px;padding:20px;${layout}';
root.append(canvas);
for (const [placement, caption, expanded = false, meters = null, extra = null] of ${JSON.stringify(examples)}) {
	const example = document.createElement('div');
	const label = document.createElement('div');
	label.className = 'cap';
	label.textContent = caption;
	const view = CounterView.strip(placement, false);
	view.update({ peak: true, expanded, stamp: 'Last reading · 07:39 PM', plan: 'Free',
		meters: meters || [{visible:true,percent:16,time:'4h 48m',reset:'12:30 AM'},
			{visible:true,percent:24,time:'13h 48m',reset:'Wed 09:30 AM'}] });
	example.append(label, view.node);
	if (extra) {
		const extraWrap = document.createElement('div');
		extraWrap.style.marginTop = '20px';
		const extraLabel = document.createElement('div');
		extraLabel.className = 'cap';
		extraLabel.textContent = extra.caption;
		const extraView = CounterView.strip(placement, false);
		extraView.update({ peak: true, expanded: false, stamp: 'Last reading · 07:39 PM', plan: 'Free',
			meters: extra.meters });
		extraWrap.append(extraLabel, extraView.node);
		example.append(extraWrap);
	}
	canvas.append(example);
}` : 'root.append(CounterView.settings());'}
</script></body></html>\n`);
}
