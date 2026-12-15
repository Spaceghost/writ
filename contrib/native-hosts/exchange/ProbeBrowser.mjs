import { pathToFileURL } from 'node:url';

// Only the probes load Playwright. The shipped application has no browser
// executable or test dependencies.
export async function launchBrowser() {
  const engine = process.env.WRIT_ENGINE || 'chromium';
  if (!['chromium', 'firefox', 'webkit'].includes(engine)) throw Error('Unknown test engine.');
  const drivers = await import(pathToFileURL(process.env.WRIT_PW));
  const executablePath = engine === 'chromium' ? process.env.WRIT_CHROME : undefined;
  const browser = await drivers[engine].launch({ executablePath });
  console.log('Browser', engine, browser.version());
  return browser;
}
