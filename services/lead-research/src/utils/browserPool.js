const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const logger = require('./logger');

puppeteer.use(StealthPlugin());

class BrowserPool {
    constructor() {
        this.browser = null;
        this.launching = false;
    }

    async getBrowser() {
        if (this.browser && this.browser.connected) {
            return this.browser;
        }

        if (this.launching) {
            // Wait for existing launch to finish
            while (this.launching) {
                await new Promise(r => setTimeout(r, 100));
            }
            return this.browser;
        }

        this.launching = true;
        try {
            logger.info('[BrowserPool] Launching shared browser instance...');
            this.browser = await puppeteer.launch({
                headless: true,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-gpu',
                    '--no-zygote',
                    '--single-process',
                    '--disable-extensions',
                    '--js-flags="--max-old-space-size=256"' // Limit JS memory
                ],
                protocolTimeout: 240000
            });

            this.browser.on('disconnected', () => {
                logger.warn('[BrowserPool] Browser disconnected. Clearing instance.');
                this.browser = null;
            });

            return this.browser;
        } catch (error) {
            logger.error(`[BrowserPool] Failed to launch browser: ${error.message}`);
            throw error;
        } finally {
            this.launching = false;
        }
    }

    async createPage() {
        const browser = await this.getBrowser();
        const page = await browser.newPage();

        // Block heavy resources to save memory
        await page.setRequestInterception(true);
        page.on('request', (req) => {
            const type = req.resourceType();
            if (['image', 'media', 'font', 'stylesheet'].includes(type) && !req.url().includes('google.com')) {
                req.abort();
            } else {
                req.continue();
            }
        });

        return page;
    }
}

module.exports = new BrowserPool();
