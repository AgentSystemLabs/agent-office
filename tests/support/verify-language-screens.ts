// Only used with the isolated demo from verify-native-review.ts. No external URLs or live account.
import type { Page } from 'playwright-core';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

export async function verifyLanguageScreens(page:Page,root:string,base:string) {
  const notes: Record<string,string[]>={};
  const snap=async (file:string, selector:string, photo=true)=>{
    const panel=page.locator(selector).first();
    await panel.waitFor();
    const {english,left,right,over}=await panel.evaluate(el=>{
      const raw=(el as HTMLElement).innerText.split('\n');
      for (const node of el.querySelectorAll('[title],[aria-label],[placeholder]')) {
        if (!(node as HTMLElement).offsetWidth)continue;
        for(const key of ['title','aria-label','placeholder']) {
          const pre=node.getAttribute(key);
          if (pre && !/password|token|secret|sk-|key=|\\|https?:|[a-f0-9]{12}/i.test(pre))raw.push(pre);
        }
      }
      const rect=el.getBoundingClientRect();
      return {left:Math.floor(rect.left), right:Math.floor(innerWidth-rect.right), over:el.scrollWidth-el.clientWidth,
        english:[...new Set(raw.filter(s=>/[a-z]{3}/i.test(s) && !/password|token|secret|sk-|key=|\\|https?:|[a-f0-9]{12}/i.test(s)).map(s=>s.slice(0,155)))]};
    });
    notes[file]=english;
    writeFileSync(path.join(root,'labels.json'),JSON.stringify(notes,null,2));
    assert.ok(left>=-1 && right>=-1 && over<=3, file+' 畫面未完整顯示 '+[left,right,over].join(','));
    if (photo) await page.screenshot({path:path.join(root,file+'.png'), animations:'disabled',
      mask:[page.locator('#project-meta:visible,.prompt-text:visible,.native-details:visible,.settings-pane:visible input[type=text],.term-host:visible')]});
  };
  const unlock=async()=>{
    await page.evaluate(()=>document.exitPointerLock());
    await page.waitForFunction(()=>!document.pointerLockElement);
  };
  const back=async()=>{
    await page.keyboard.press('Escape');
    await page.waitForSelector('#modal-root .modal:visible',{state:'detached'});
    await unlock();
  };
  const menu=async (icon:string)=>{
    await unlock();
    await page.click('.dock-menu');
    await page.waitForSelector('.hud-menu:visible');
    if (icon==='⚙') await snap('menu','.hud-menu');
    await page.locator('[role=menuitem]').filter({hasText:icon}).first().click();
  };
  await page.goto(base+'/?3d=1');
  await page.waitForSelector('#loading',{state:'detached',timeout:40000});
  await page.waitForFunction(()=>!!document.querySelector('.charsel') || !!document.querySelector('.dock-menu'),undefined,{timeout:30000});
  if(await page.locator('.charsel').isVisible()){
    await snap('character','.charsel');
    await page.click('.charsel button[type=submit]');
  }
  await page.waitForSelector('.dock-menu');
  await page.waitForFunction(()=>document.querySelectorAll('#workers li').length>0,undefined,{timeout:30000});
  await menu('⚙');
  const tabs=page.locator('button.settings-tab');
  await tabs.first().waitFor();
  assert.equal(await tabs.count(),5);
  for(let i=0;i<5;i++){
    await tabs.nth(i).click();
    await snap('settings-'+i,'.settings-pane:visible');
  }
  await page.locator('.settings-pane:visible button').filter({hasText:'📝'}).click();
  await page.waitForSelector('.prompt-text');
  assert.ok((await page.inputValue('.prompt-text')).length>0);
  await snap('prompts','.prompts');
  await page.click('.prompts header .close');
  await page.waitForSelector('.settings-pane:visible');
  await back();
  await menu('🤝');
  await page.waitForSelector('.meeting-pattern');
  assert.equal(await page.locator('.meeting-pattern').count(),5);
  for(const pattern of ['debate','lead','mapreduce','redblue','review']){
    await page.locator('.meeting-pattern[data-pattern='+pattern+']').click();
    assert.ok(await page.locator('.meeting-role input').first().inputValue().then(s=>/\p{Script=Han}/u.test(s)));
    await snap('meeting-'+pattern,'.meeting-window',pattern==='lead');
  }
  await page.locator('.meeting-pattern[data-pattern=debate]').click();
  await page.locator('.meeting-role input').first().fill('Save');
  await page.locator('.meeting-count button').last().click();
  assert.equal(await page.locator('.meeting-role input').first().inputValue(),'Save');
  await page.locator('.meeting-field input[spellcheck=false]').first().fill('../invalid');
  assert.match(await page.locator('.meeting-field .bad').innerText(),/路徑/);
  // Never start a meeting: the UI test only opens and closes the form.
  await back();
  for(const [name,icon] of [['help','❓'],['services','🌐'],['accounts','🔑'],['search','🔎'],['elevator','🛗'],['issues','📌'],['pulls','🔀'],['queue3d','📋']]){
    await menu(icon);
    await snap(name,'.modal:visible');
    await back();
  }
  await menu('⚙');
  await page.locator('.settings-tab').last().click();
  await page.setViewportSize({width:420,height:800});
  await snap('narrow-settings','.modal.settings');
  await back();
  await page.click('.dock-menu');
  await snap('narrow-menu','.hud-menu');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1400,height:960});
  console.log('繁中操作檢查通過，已檢視 '+Object.keys(notes).length+' 個介面或狀態。');
}
