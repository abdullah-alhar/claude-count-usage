// Renders the live counter markup into build/*.html for scripts/visual-diff.mjs.
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('build', { recursive: true });
const normal = [{ visible: true, percent: 16, time: '4h 48m' }, { visible: true, percent: 24, time: '13h 48m' }];
const high = [{ visible: true, percent: 75, time: '1h 12m' }, { visible: true, percent: 92, time: '4h 10m' }];
const none = [{ visible: true, percent: null, time: '–' }, { visible: true, percent: null, time: '–' }];
const waiting = 'Send a message to see your usage.';
const screens = {
	'glance-strip': [680, 380, [
		['dark', 'sidebar', 250, normal], ['light', 'sidebar', 250, normal],
		['dark', 'sidebar', 250, high], ['light', 'sidebar', 250, high],
		['dark', 'sidebar', 250, none, waiting], ['light', 'sidebar', 250, none, waiting]
	]],
	placements: [720, 300, [
		['dark', 'composer', 680, normal], ['light', 'composer', 680, normal],
		['dark', 'header', 560, normal], ['light', 'header', 560, high]
	]],
	settings: [400, 640, [['dark', 'settings', 340]]]
};
const themes = { dark: ['#1f1f1e', '#f0eee6'], light: ['#f5f4ee', '#1f1e1d'] };

for (const [screen, [width, height, examples]] of Object.entries(screens)) {
	writeFileSync('build/' + screen + '.html', `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>${screen}</title>
<style>body{margin:0;width:${width}px;height:${height}px;background:#1f1f1e;font-family:system-ui,sans-serif;display:flex;flex-wrap:wrap;align-content:flex-start}
section{box-sizing:border-box;padding:16px 20px;flex:1 1 ${screen === 'glance-strip' ? '50%' : '100%'}}</style>
<body><script src="../content-components/usage_chip.js"></script>
<script>
for (const [theme, placement, width, meters, message] of ${JSON.stringify(examples)}) {
	const box = document.createElement('section');
	const [background, color] = ${JSON.stringify(themes)}[theme];
	Object.assign(box.style, { background, color });
	const host = document.createElement('div');
	host.style.width = width + 'px';
	box.append(host);
	document.body.append(box);
	const root = CounterView.root(host);
	CounterView.syncTheme(host);
	if (placement === 'settings') {
		root.append(CounterView.settings());
		continue;
	}
	const live = document.createElement('div');
	live.className = 'w live ' + placement;
	const view = CounterView.strip(placement);
	view.update({ meters, peak: !message, message });
	live.append(view.node);
	root.append(live);
}
</script></body></html>\n`);
}
