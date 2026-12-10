const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const cheerio = require('cheerio');
const logger = require('../logger');

puppeteer.use(StealthPlugin());

/**
 * Searches DuckDuckGo for companies matching the keyword.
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
            logger.info(`[DDGScraper] Launching browser for keyword: "${keyword}" with limit: ${limit}`);
            browser = await puppeteer.launch({
                headless: true,
                args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--single-process'],
                protocolTimeout: 120000
            });
            localBrowser = true;
        }

        page = await browser.newPage();
        await page.setViewport({ width: 1366, height: 768 });

        // Use the HTML version of DuckDuckGo for simpler scraping and less blocking
        const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(keyword)}`;

        logger.info(`[DDGScraper] Navigating to: ${searchUrl}`);

        await page.goto(searchUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 60000
        });

        let pageNum = 0;

        while (count < limit) {
            // Wait for results
            try {
                await page.waitForSelector('.result, #links', { timeout: 10000 });
            } catch (e) {
                logger.warn('[DDGScraper] Results selector not found.');
                break;
            }

            const content = await page.content();
            const $ = cheerio.load(content);
            let paramsFoundOnPage = 0;

            // Parse results
            const results = $('.result').toArray();
            for (const el of results) {
                if (count >= limit) break;

                const titleEl = $(el).find('.result__a');
                const snippetEl = $(el).find('.result__snippet');

                const title = titleEl.text().trim();
                let url = titleEl.attr('href');
                const description = snippetEl.text().trim();

                if (url) {
                    // Fix DDG tracking/redirect URLs
                    if (url.includes('duckduckgo.com/l/') && url.includes('uddg=')) {
                        try {
                            const urlObj = new URL(url.startsWith('//') ? 'https:' + url : url);
                            const uddg = urlObj.searchParams.get('uddg');
                            if (uddg) {
                                url = decodeURIComponent(uddg);
                            }
                        } catch (e) {
                            const match = url.match(/uddg=([^&]+)/);
                            if (match && match[1]) {
                                url = decodeURIComponent(match[1]);
                            }
                        }
                    }
                }

                if (title && url) {
                    // Check for duplicates
                    if (!seenUrls.has(url)) {
                        seenUrls.add(url);

                        const company = {
                            name: title,
                            business_url: url,
                            description: description || '',
                            source: 'DuckDuckGo'
                        };

                        count++;
                        paramsFoundOnPage++;
                        logger.info(`[DDGScraper] Found company: ${title} (${url})`);

                        // YIELD IMMEDIATELY
                        yield company;
                    }
                }
            }

            logger.info(`[DDGScraper] Extracted ${paramsFoundOnPage} new companies from page ${pageNum + 1}. Total so far: ${count}/${limit}`);

            if (count >= limit) break;

            // Handle Pagination
            try {
                const nextForm = await page.$('.nav-link form');
                if (nextForm) {
                    logger.info('[DDGScraper] Found next page form. Submitting...');
                    await Promise.all([
                        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
                        nextForm.evaluate(form => form.submit())
                    ]);
                    pageNum++;
                } else {
                    logger.info('[DDGScraper] No next page form found. Stopping.');
                    break;
                }
            } catch (e) {
                logger.warn(`[DDGScraper] Error navigating to next page: ${e.message}`);
                break;
            }

            const delay = Math.floor(Math.random() * 2000) + 1000;
            await new Promise(r => setTimeout(r, delay));
        }

        logger.info(`[DDGScraper] Finished. Total unique companies found: ${count}`);

    } catch (error) {
        logger.error(`[DDGScraper] Critical error: ${error.message}`);
    } finally {
        if (page) await page.close().catch(() => { });
        if (localBrowser && browser) await browser.close().catch(() => { });
    }
}

module.exports = { findCompanies };
