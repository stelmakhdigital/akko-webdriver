import puppeteer from 'puppeteer'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
const UDD = '/tmp/akko-hid-profile'
rmSync(UDD, { recursive: true, force: true })
mkdirSync(`${UDD}/Default`, { recursive: true })
const base = '/sys/devices/pci0000:00/0000:00:14.0/usb3/3-14'
const devs = ['3-14:1.0/0003:38EE:0001.0007/hidraw/hidraw0',
              '3-14:1.1/0003:38EE:0001.0008/hidraw/hidraw1',
              '3-14:1.2/0003:38EE:0001.0009/hidraw/hidraw2'].map((p) => ({
  name: 'Akko Keyboard', 'vendor-id': 0x38ee, 'product-id': 0x0001,
  guid: `${base}/${p}`,
}))
writeFileSync(`${UDD}/Default/Preferences`, JSON.stringify({
  profile: { content_settings: { exceptions: {
    'hid-guard': { 'http://localhost:5173,*': { setting: 1, source: 1, last_modified: '0' } },
    'hid-chooser-data': { 'http://localhost:5173,*': { setting: devs, source: 1, last_modified: '0' } },
  } } },
}))
const browser = await puppeteer.launch({
  headless: true, userDataDir: UDD, args: ['--no-sandbox', '--disable-dev-shm-usage'],
})
const page = await browser.newPage()
const promptP = page.waitForDevicePrompt({ timeout: 8000 }).catch(() => null)
await page.goto('http://localhost:5173/', { waitUntil: 'networkidle2' })
await new Promise((r) => setTimeout(r, 300))
await page.click('#connect')
const prompt = await promptP
if (prompt) { console.log('PROMPT снова:', prompt.devices.map((d) => d.name)); await prompt.dismiss().catch(() => {}) }
await new Promise((r) => setTimeout(r, 3000))
console.log('status:', await page.$eval('#status', (e) => e.textContent))
console.log('CARD:', (await page.$eval('#info', (e) => e.innerText)).replace(/\s*\n\s*/g, ' | '))
await browser.close()
