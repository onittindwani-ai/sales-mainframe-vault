const puppeteer = require('puppeteer-extra');
const cheerio = require('cheerio');
const logger = require('../logger');
const { INDUSTRY_WORDS, INDUSTRY_GENERIC_KEYWORDS } = require('../../config/industry');

// More robust patterns
const PHONE_REGEX = /(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g;
const EMAIL_REGEX = /[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9._-]+/gi;
// US Address matching is hard, but try to find State Zip patterns
const ADDRESS_REGEX = /\b\d+\s+[a-zA-Z0-9\s,.]+((AL)|(AK)|(AZ)|(AR)|(CA)|(CO)|(CT)|(DE)|(DC)|(FL)|(GA)|(HI)|(ID)|(IL)|(IN)|(IA)|(KS)|(KY)|(LA)|(ME)|(MD)|(MA)|(MI)|(MN)|(MS)|(MO)|(MT)|(NE)|(NV)|(NH)|(NJ)|(NM)|(NY)|(NC)|(ND)|(OH)|(OK)|(OR)|(PA)|(RI)|(SC)|(SD)|(TN)|(TX)|(UT)|(VT)|(VA)|(WA)|(WV)|(WI)|(WY))\s+\d{5}\b/gi;

async function scrapePage(page, url, searchKeyword = '') {
    try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });

        // Use evaluate to get formatted text (handles spacing better than cheerio)
        const text = await page.evaluate(() => document.body.innerText);
        const html = await page.content();
        const $ = cheerio.load(html);

        // Find emails
        const allHtmlContent = html + " " + text;
        const emails = [...new Set(allHtmlContent.match(EMAIL_REGEX) || [])];

        // Find phones with context filtering and location matching
        const phoneResults = [];
        const seenPhones = new Set();

        const GENERIC_KEYWORDS = ['book', 'booking', 'customer', 'service', 'support', 'client', 'visitor', 'schedule', 'generic', 'main', 'office', 'reception', 'info', 'primary', 'fax', 'toll-free', 'automated', ...INDUSTRY_GENERIC_KEYWORDS];
        const PERSONAL_KEYWORDS = ['owner', 'direct', 'cell', 'mobile', 'personal', 'exec', 'ceo', 'president', 'founder', 'contact', 'handler', 'manager', 'person', 'ext'];

        // 1. Extract from tel: links (Very high confidence)
        $('a[href^="tel:"]').each((i, el) => {
            const tel = $(el).attr('href').replace('tel:', '').trim();
            const clean = tel.replace(/\D/g, '');
            if (clean.length >= 10 && clean.length <= 11) {
                const formatted = clean.length === 11 && clean.startsWith('1') ? clean.substring(1) : clean;
                const display = `(${formatted.substring(0, 3)}) ${formatted.substring(3, 6)}-${formatted.substring(6)}`;
                if (!seenPhones.has(formatted)) {
                    phoneResults.push({ number: display, score: 200, clean: formatted });
                    seenPhones.add(formatted);
                }
            }
        });

        // 2. Scan text and HTML
        const allMatches = [...allHtmlContent.matchAll(PHONE_REGEX)];
        const locationTerms = searchKeyword.toLowerCase()
            .replace(/in\s+|at\s+/, '')
            .split(/[\s,]+/)
            .filter(term => term.length > 1 && !['services', ...INDUSTRY_WORDS].includes(term));

        const TOLL_FREE_PREFIXES = ['800', '888', '877', '866', '855', '844', '833'];

        for (const match of allMatches) {
            const phone = match[0].trim();
            const cleanPhone = phone.replace(/\D/g, '');
            const formatted = cleanPhone.length === 11 && cleanPhone.startsWith('1') ? cleanPhone.substring(1) : cleanPhone;

            if (TOLL_FREE_PREFIXES.some(p => formatted.startsWith(p)) || formatted.length !== 10) continue;
            if (seenPhones.has(formatted)) continue;

            const start = Math.max(0, match.index - 120);
            const end = Math.min(allHtmlContent.length, match.index + phone.length + 120);
            const context = allHtmlContent.substring(start, end).toLowerCase();

            const isGeneric = GENERIC_KEYWORDS.some(word => context.includes(word));
            const isPersonal = PERSONAL_KEYWORDS.some(word => context.includes(word));
            const hasLocation = locationTerms.some(term => context.includes(term));

            let score = 50;
            if (isPersonal) score += 60;
            if (hasLocation) score += 40;
            if (isGeneric) score -= 80;

            phoneResults.push({ number: phone, score: score, clean: formatted });
            seenPhones.add(formatted);
        }

        // Sort by score and take unique numbers
        const sortedPhones = phoneResults
            .sort((a, b) => b.score - a.score)
            .map(p => p.number);
        const phones = [...new Set(sortedPhones)];

        // Find address
        const addresses = [...new Set(text.match(ADDRESS_REGEX) || [])];

        // Find links
        const links = [];
        const socialLinks = [];

        // Pattern scanning for LinkedIn in raw HTML (meta tags, scripts, etc.)
        // Regex matches /company/, /school/, or /in/ and avoids share/shitty links
        const linkedinRegex = /https?:\/\/(www\.)?linkedin\.com\/(company|school|in)\/[a-zA-Z0-9-._]+\/?(?![^?\s]*share)/g;
        const linkedinPatterns = html.match(linkedinRegex);
        if (linkedinPatterns) linkedinPatterns.forEach(l => socialLinks.push(l));

        $('a').each((i, el) => {
            const href = $(el).attr('href');
            if (!href) return;

            const linkText = $(el).text().toLowerCase();

            // Collect all valid LinkedIn profiles
            if (href.includes('linkedin.com/')) {
                const isValidProfile = href.includes('/company/') || href.includes('/school/') || href.includes('/in/');
                const isGarbage = href.includes('/share') || href.includes('/updates') || href.includes('/jobs/') || href.includes('/login');

                if (isValidProfile && !isGarbage) {
                    socialLinks.push(href);
                }
                return;
            }

            if (href && !href.startsWith('#') && !href.startsWith('javascript') && !href.startsWith('tel:') && !href.startsWith('mailto:')) {
                try {
                    const fullUrl = new URL(href, url).href;
                    const isInternal = fullUrl.includes(new URL(url).hostname);

                    if (isInternal) {
                        if (linkText.includes('contact') || linkText.includes('about') || href.includes('contact')) {
                            links.push(fullUrl);
                        }
                    }
                } catch (e) { }
            }
        });

        return { emails, phones, addresses, links, socialLinks: [...new Set(socialLinks)] };
    } catch (e) {
        logger.warn(`[CompanyScraper] Failed to scrape ${url}: ${e.message}`);
        return { emails: [], phones: [], addresses: [], links: [], socialLinks: [] };
    }
}

async function extractDetailsFromUrl(url, searchKeyword = '', existingBrowser = null) {
    let browser = existingBrowser;
    let page = null;
    let localBrowser = false;
    try {
        logger.info(`[CompanyScraper] Starting deep scrape for: ${url} (Location: ${searchKeyword})`);

        if (!browser) {
            browser = await puppeteer.launch({
                headless: true,
                args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--single-process'],
                protocolTimeout: 120000
            });
            localBrowser = true;
        }

        page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

        // 1. Scrape Home Page
        const homeData = await scrapePage(page, url, searchKeyword);

        let allPhones = new Set(homeData.phones);
        let allEmails = new Set(homeData.emails);
        let allAddresses = new Set(homeData.addresses);
        let allVisitedUrls = [url];
        let phoneSource = homeData.phones.length > 0 ? url : null;

        // BETTER LINKEDIN DETECTION
        const findGoodLinkedin = (links) => {
            if (!links || !Array.isArray(links)) return null;
            return links.find(l =>
                (l.includes('linkedin.com/company/') || l.includes('linkedin.com/school/')) &&
                !l.includes('/share') &&
                !l.includes('/in/') // Block personal profiles for companies
            );
        };

        let linkedinUrl = findGoodLinkedin(homeData.socialLinks) || null;

        // 2. If missing info, check Contact/About pages
        const contactLinks = homeData.links.filter(l => l.toLowerCase().includes('contact'));
        const aboutLinks = homeData.links.filter(l => l.toLowerCase().includes('about') && !l.toLowerCase().includes('contact'));

        const pagesToVisit = [...new Set([...contactLinks, ...aboutLinks])].slice(0, 2);

        for (const link of pagesToVisit) {
            logger.info(`[CompanyScraper] Visiting extra page for info/social: ${link}`);
            const extraData = await scrapePage(page, link, searchKeyword);
            allVisitedUrls.push(link);

            if (extraData.phones.length > 0 && !phoneSource) {
                phoneSource = link;
            }
            if (!linkedinUrl) {
                linkedinUrl = findGoodLinkedin(extraData.socialLinks);
            }

            extraData.phones.forEach(p => allPhones.add(p));
            extraData.emails.forEach(e => allEmails.add(e));
            extraData.addresses.forEach(a => allAddresses.add(a));
        }

        const result = {
            emails: Array.from(allEmails).slice(0, 3),
            phones: Array.from(allPhones).slice(0, 3),
            addresses: Array.from(allAddresses).slice(0, 1),
            relevantInternalLinks: homeData.links.slice(0, 5),
            phoneSource: phoneSource || 'Not found',
            linkedin_url: linkedinUrl, // Changed key to match schema exactly
            socialLinks: Array.from(new Set([...(homeData.socialLinks || [])])), // Include social links for people scraper
            scrapedSources: allVisitedUrls.join(', ')
        };

        logger.info(`[CompanyScraper] Results for ${url} -> LinkedIn: ${result.linkedin_url ? 'FOUND' : 'NOT FOUND'}, Phones: ${result.phones.length}`);
        return result;

    } catch (error) {
        logger.error(`[CompanyScraper] Critical error scraping ${url}: ${error.message}`);
        return { error: error.message };
    } finally {
        if (page) await page.close().catch(() => { });
        if (localBrowser && browser) await browser.close().catch(() => { });
    }
}

module.exports = { extractDetailsFromUrl, scrapePage };
