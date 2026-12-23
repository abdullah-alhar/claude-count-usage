// Rewrites reference/*.html from build/*.html (run build-counter.mjs first).
// Only for a design change the owner has approved.
import { chromium } from 'playwright'; import fs from 'fs';
const b=await chromium.launch();
for (const [n,w,h] of [['glance-strip',680,380],['placements',720,300],['settings',400,640]]) {
 const p=await b.newPage({viewport:{width:w,height:h}}); await p.goto('file://'+process.cwd()+`/build/${n}.html`);
 const body=await p.evaluate(()=>[...document.querySelectorAll('section')].map(s=>{const c=s.firstElementChild;return `<section style="${s.getAttribute('style')}"><div data-theme="${c.dataset.theme}" style="${c.getAttribute('style')}"><template shadowrootmode="open">${c.shadowRoot.innerHTML}</template></div></section>`}).join('\n'));
 const css=await p.evaluate(()=>document.querySelector('style').textContent);
 fs.writeFileSync(`reference/${n}.html`,`<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${n}</title>\n<style>${css}</style></head>\n<body>${body}</body></html>\n`);
}
await b.close();
