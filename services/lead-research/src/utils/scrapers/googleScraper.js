const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const cheerio = require('cheerio');
const logger = require('../logger');

puppeteer.use(StealthPlugin());

/**
 * Searches Google for companies matching the keyword.
 * Yields company objects one by one as they are found.
 * @param {string} keyword 
 * @param {number} limit 
 * @param {object} existingBrowser
 */
async function* findCompanies(keyword, limit = 10, existingBrowser = null) {
    let browser = existingBrowser;
    let page = null;
    let localBrowser = false;
    const seenUrls = new Set();
    let count = 0;

    try {
        if (!browser) {
            logger.info(`[GoogleScraper] Launching browser for keyword: "${keyword}" with limit: ${limit}`);
            browser = await puppeteer.launch({
                headless: true,
                args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--single-process'],
                protocolTimeout: 120000 // Increase timeout for Railway
            });
            localBrowser = true;
        }

        page = await browser.newPage();
        await page.setViewport({ width: 1366, height: 768 });

        let pageNum = 0;

        while (count < limit) {
            const startParam = pageNum * 10;
            const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(keyword)}&hl=en&start=${startParam}`;

            logger.info(`[GoogleScraper] Navigating to page ${pageNum + 1}: ${searchUrl}`);

            await page.goto(searchUrl, {
                waitUntil: 'domcontentloaded',
                timeout: 60000
            });

            // Handle cookie consent / "Before you continue" on first page load
            if (pageNum === 0) {
                try {
                    // Check for "Before you continue" or "Consent" specific elements
                    const consentButton = await page.evaluateHandle(() => {
                        const buttons = Array.from(document.querySelectorAll('button, div[role="button"]'));
                        return buttons.find(b => {
                            const text = b.textContent.toLowerCase();
                            return text.includes('accept all') ||
                                text.includes('i agree') ||
                                text.includes('agree') ||
                                text.includes('accept');
                        });
                    });

                    if (consentButton && consentButton.asElement()) {
                        logger.info('[GoogleScraper] Found potential consent button. Clicking...');
                        await consentButton.click();
                        await page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 10000 }).catch(e => { });
                    }
                } catch (e) {
                    // Ignore
                }
            }

            // Wait for results anchor or detect block
            try {
                await page.waitForSelector('#search', { timeout: 15000 });
            } catch (e) {
                // If #search is missing, let's debug what we see
                const pageTitle = await page.title();
                const bodyText = await page.evaluate(() => document.body.innerText.substring(0, 500));

                logger.warn(`[GoogleScraper] #search not found. Title: "${pageTitle}"`);

                if (bodyText.includes('unusual traffic') || bodyText.includes('captcha')) {
                    logger.error('[GoogleScraper] BLOCKED by Google CAPTCHA.');
                }

                break;
            }

            const content = await page.content();
            const $ = cheerio.load(content);

            let paramsFoundOnPage = 0;
            const results = $('.g').toArray(); // Convert to array to iterate and yield

            for (const el of results) {
                if (count >= limit) break; // Hard stop

                const titleEl = $(el).find('h3');
                const linkEl = $(el).find('a');

                const title = titleEl.first().text().trim();
                const url = linkEl.attr('href');
                const snippet = $(el).find('.VwiC3b').text().trim() || '';

                if (title && url && !url.includes('google.com')) {
                    if (!seenUrls.has(url)) {
                        seenUrls.add(url);

                        const company = {
                            name: title,
                            business_url: url,
                            description: snippet,
                            source: 'Google'
                        };

                        count++;
                        paramsFoundOnPage++;
                        logger.info(`[GoogleScraper] Found company: ${title} (${url})`);

                        // YIELD IMMEDIATELY
                        yield company;
                    }
                }
            }

            // Also look for "Places" / "Map Pack" results if available in HTML (class names are tricky)
            // Often in a block with class 'rllt__details'
            $('.rllt__details').each((i, el) => {
                // Implementation for map packs can be added here if improved selectors are found
            });

            logger.info(`[GoogleScraper] Extracted ${paramsFoundOnPage} new companies from page ${pageNum + 1}. Total so far: ${count}/${limit}`);

            if (paramsFoundOnPage === 0) {
                logger.warn('[GoogleScraper] No organic results found on this page. Stopping.');
                break;
            }
            if (count >= limit) {
                logger.info('[GoogleScraper] Limit reached. Stopping.');
                break;
            }

            pageNum++;
            const delay = Math.floor(Math.random() * 2000) + 1000;
            await new Promise(r => setTimeout(r, delay));
        }

        logger.info(`[GoogleScraper] Finished. Total unique companies found: ${count}`);

    } catch (error) {
        logger.error(`[GoogleScraper] Error: ${error.message}`);
        throw error;
    } finally {
        if (page) await page.close().catch(() => { });
        if (localBrowser && browser) await browser.close().catch(() => { });
    }
}

module.exports = { findCompanies };
