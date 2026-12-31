export async function menu(page,group,label){
  const root=page.locator('.'+group+'-menu')
  const trigger=root.locator('.menu-trigger')
  if(await trigger.getAttribute('aria-expanded')!=='true')await trigger.click()
  if(label)await root.locator('.reading-menu').getByText(label,{exact:!['查找','跳转定位'].includes(label)}).click()
}
export async function sources(page,pin=false){
  if(await page.locator('main.library-view').count())return
  if(await page.locator('aside').isVisible())await page.locator('aside').getByRole('button',{name:/^全部日志/}).click()
  else await page.locator('.source-picker').click()
  await page.locator('main.library-view').waitFor()
  if(pin){
    if(!await page.locator('aside').isVisible())await page.locator('.library-nav-toggle').click()
    if(await page.locator('aside.drawer').isVisible())await page.locator('aside').getByTitle('切换侧栏').click()
  }
}
export async function chart(page){
  await page.locator('.distribution-toggle').waitFor()
  await page.locator('.query-state').waitFor({state:'detached'})
  if(await page.locator('main>.chart-switch').isVisible())return
  await page.locator('.distribution-toggle').click()
}
export async function theme(page,name){
  await menu(page,'more')
  const item=page.locator('.more-menu').getByText('切换'+name)
  if(await item.count())await item.click()
  else await page.keyboard.press('Escape')
}
