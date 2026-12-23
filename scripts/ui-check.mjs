import { chromium } from 'playwright';
// Clicks through every placement in light and dark at four window sizes, on tests/fixtures/counter.html.
// Usage: node scripts/ui-check.mjs. Exits 1 on any failure.
const b=await chromium.launch(); let bad=0; const ok=(n,c,x='')=>{if(!c)bad++;console.log(c?'PASS':'FAIL',n,c?'':JSON.stringify(x))};
const hit=(a,c)=>a.left<c.right&&a.right>c.left&&a.top<c.bottom&&a.bottom>c.top;
await Promise.all([[1600,900],[1200,700],[900,600],[700,460]].flatMap(([w,h])=>['dark','light'].map(async theme=>{
 const p=await b.newPage({viewport:{width:w,height:h}}); const errs=[]; p.on('pageerror',e=>errs.push(e.message)); const T=`${w} ${theme}`;
 await p.goto('file://'+process.cwd()+'/tests/fixtures/counter.html'+(theme==='light'?'?light':'')); await p.waitForTimeout(400);
 const L=s=>p.locator('[data-ccu-counter] '+s).first(), P=s=>p.locator('[data-ccu-settings] '+s).first();
 const geo=()=>p.evaluate(()=>{const r=e=>{const x=e?.getBoundingClientRect();return x&&{left:x.left,top:x.top,right:x.right,bottom:x.bottom}};return {layout:usageUI.chip.layout,theme:usageUI.chip.host.dataset.theme,node:r(usageUI.chip.view.node),panel:settingsCard.isOpen?r(settingsCard.host):null,card:settingsCard.isOpen?r(settingsCard.elements.card):null,controls:[...document.querySelectorAll('header button,[data-testid=model-selector-dropdown],.typing button')].map(r),w:innerWidth,h:innerHeight}});
 for (const place of ['sidebar','header','composer','header','sidebar']) {
  await p.evaluate(x=>browser.storage.local.set({usagePlacement:x}),place); await p.waitForTimeout(350);
  let g=await geo(); const N=`${T} ${place}`;
  if(w>=1200) ok(N+' lands where asked',g.layout===place,g.layout);
  ok(N+' covers no Claude button',!g.controls.some(c=>hit(c,g.node)),g); ok(N+' theme',g.theme===theme,g.theme);
  ok(N+' refresh and gear visible',await L('[aria-label=Refresh]').isVisible()&&await L('[aria-label=Settings]').isVisible());
  await L('[aria-label=Settings]').click(); await p.waitForTimeout(200); g=await geo();
  ok(N+' settings opens beside counter, on screen',g.panel&&!hit(g.panel,g.node)&&g.panel.left>=0&&g.panel.right<=g.w&&g.panel.top>=0&&g.panel.bottom<=g.h,g);
  const at=JSON.stringify(g.panel);
  await p.evaluate(()=>{for(let i=0;i<5;i++){document.querySelector('article').append(document.createElement('p'));usageUI.mountPlacement()}window.dispatchEvent(new Event('scroll'))}); await p.waitForTimeout(250);
  ok(N+' settings stays still while Claude changes',JSON.stringify((await geo()).panel)===at,(await geo()).panel);
  await P('[data-action=more]').click(); await p.waitForTimeout(150); g=await geo(); ok(N+' More options does not move or resize',JSON.stringify(g.panel)===at,[at,g.panel]);
  await P('.sheet-body:not([hidden])').evaluate(e=>{e.scrollTop=80}); await p.waitForTimeout(100); ok(N+' scrolling inside does not move it',JSON.stringify((await geo()).panel)===at);
  if(place==='sidebar'){ await P(':text-is("Copy report")').click(); await p.waitForTimeout(50); ok(N+' report copies logs, network and layout',await p.evaluate(()=>/Claude Count Usage[\s\S]*network[\s\S]*layout/.test(copied)));
   await P('.ut-settings-more').click(); g=await geo(); ok(N+' Advanced opens without moving the panel',await P(':text-is("Copy layout diagnostics")').isVisible()&&JSON.stringify(g.panel)===at); await P('.ut-settings-more').click();
   const sw=P('.ut-switch-input').first(), sw2=p.locator('[data-ccu-settings] .ut-switch-input').nth(1); await sw.click({force:true}); ok(N+' no check means no automatic install',await sw2.isDisabled()); await sw.click({force:true}); ok(N+' automatic install is on by default',await sw2.isEnabled()&&await sw2.isChecked()); }
  ok(N+' nothing is cut off sideways',await P('.sheet-body:not([hidden])').evaluate(e=>e.scrollWidth<=e.clientWidth));
  await P('[aria-label=Back]').click(); await P('[aria-label=Close]').click(); ok(N+' closes',!(await geo()).panel);
 }
 // change placement from inside settings; toggles; escape
 await L('[aria-label=Settings]').click(); for (const pl of ['composer','header','sidebar']) { await P(`[data-placement=${pl}]`).click(); await p.waitForTimeout(300); const g=await geo(); ok(`${T} switch to ${pl} inside settings`,g.panel&&!hit(g.panel,g.node)&&await P(`[data-placement=${pl}]`).getAttribute('aria-pressed')==='true',g); }
 await P('[aria-label=Weekly]').click(); await p.waitForTimeout(100); ok(T+' weekly toggle hides row',await p.evaluate(()=>usageUI.chip.view.node.querySelectorAll('.row')[1].hidden)); await P('[aria-label=Weekly]').click();
 await p.keyboard.press('Escape'); ok(T+' escape closes settings',!(await geo()).panel);
 ok(T+' no page errors',!errs.length,errs); await p.close();
}))); await b.close(); console.log('failures',bad); process.exit(bad ? 1 : 0);
