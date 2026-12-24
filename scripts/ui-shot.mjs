#!/usr/bin/env node
/** Screenshot the UI (or check the keycap press engine) against the dev server.
 *
 *   node scripts/ui-shot.mjs --tab=editor --width=1440 --out=ui-review/now.png
 *   node scripts/ui-shot.mjs --press          # drag the keycap and print readings
 *
 * Demo mode (?demo=1) is always used, so no keyboard has to be attached.
 */
import { chromium } from 'playwright'

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}
const url = new URL('http://localhost:5173/')
url.searchParams.set('demo', '1')
const width = Number(arg('width', 1440))
const tab = arg('tab', 'editor')
const out = arg('out', `ui-review/shot-${tab}-${width}.png`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 2 })
await page.goto(url.toString(), { waitUntil: 'networkidle' })
await page.waitForTimeout(2200)

if (process.argv.includes('--press')) {
  const read = () => page.evaluate(() => ({
    pos: document.querySelector('#editor [data-pos]').textContent,
    state: document.querySelector('#editor [data-state]').textContent,
    cap: getComputedStyle(document.querySelector('#editor .cap-asm')).transform,
    act: document.querySelector('#editor .thr-act').getAttribute('y1'),
  }))
  const hit = await page.$eval('#editor .cap-hit', (el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height - 10 }
  })
  console.log('rest    ', await read())
  await page.mouse.move(hit.x, hit.y)
  await page.mouse.down()
  await page.waitForTimeout(250)
  console.log('held    ', await read())
  await page.mouse.move(hit.x, hit.y - 14, { steps: 6 })
  await page.waitForTimeout(60)
  console.log('dragged ', await read())
  await page.mouse.up()
  await page.waitForTimeout(500)
  console.log('released', await read())
  await browser.close()
} else {
  if (tab !== 'editor' && tab !== 'full') await page.click(`#tab-${tab}`)
  await page.waitForTimeout(600)
  const target = await page.$(tab === 'full' ? 'body' : `#${tab}`)
  await (tab === 'full' ? page : target).screenshot({ path: out, fullPage: tab === 'full' })
  console.log(out)
  await browser.close()
}
