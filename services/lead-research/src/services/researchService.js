const googleScraper = require('../utils/scrapers/googleScraper');
const duckDuckGoScraper = require('../utils/scrapers/duckDuckGoScraper');
const companyScraper = require('../utils/scrapers/companyScraper');
const supabase = require('../config/supabase');
const logger = require('../utils/logger');
const browserPool = require('../utils/browserPool');
const { INDUSTRY_WORDS } = require('../config/industry');

const NAME_NOISE_WORDS = ['CEO', 'Owner', 'President', 'Founder', 'Partner', 'Manager', 'LinkedIn', 'Facebook', 'Profile', 'Email', 'Phone', 'Number', 'Contact', 'Official', 'Website', 'Page', ...INDUSTRY_WORDS];
const escapeRegex = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAME_NOISE_PATTERN = new RegExp(`\\b(${NAME_NOISE_WORDS.map(escapeRegex).join('|')})\\b`, 'gi');

/**
 * Perform company research based on keyword.
 * Returns an async generator to stream results.
 */
async function* scrapeCompaniesGenerator(keyword, limit = 10, existingBrowser = null) {
    let companyCount = 0;
    let googleFailed = false;
    let browser = existingBrowser || await browserPool.getBrowser();
    let page = null;

    try {
        page = await browserPool.createPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

        // 1. Try Google first
        try {
            logger.info(`Attempting Google Scraping (Limit: ${limit})...`);
            const googleGenerator = googleScraper.findCompanies(keyword, limit, browser);

            for await (const company of googleGenerator) {
                const saved = await processAndSaveCompany(company, keyword, browser);
                if (saved) {
                    companyCount++;
                    yield saved;
                }
            }

        } catch (e) {
            logger.error(`Google Scraping failed: ${e.message}`);
            googleFailed = true;
        }

        // 2. Fallback to DDG if Google failed or found 0 results
        if (companyCount === 0 || googleFailed) {
            if (companyCount === 0) logger.warn('Google returned 0 companies. Switching to DuckDuckGo fallback...');

            try {
                const remainingLimit = limit - companyCount;
                if (remainingLimit > 0) {
                    const ddgGenerator = duckDuckGoScraper.findCompanies(keyword, remainingLimit, browser);
                    for await (const company of ddgGenerator) {
                        const saved = await processAndSaveCompany(company, keyword, browser);
                        if (saved) {
                            companyCount++;
                            yield saved;
                        }
                    }
                }
            } catch (e) {
                logger.error(`DuckDuckGo Scraping failed: ${e.message}`);
            }
        }

        logger.info(`Found and processed ${companyCount} total companies.`);
    } finally {
        if (page) await page.close();
        if (!existingBrowser && browser) await browser.close();
    }
}

/**
 * Helper to save/update company in DB and scrape details
 */
async function processAndSaveCompany(company, keyword, existingBrowser = null) {
    let details = { phones: [] };

    // 1. Visit company website and scrape details FIRST
    if (company.business_url) {
        logger.info(`Scraping website: ${company.business_url}`);
        try {
            details = await companyScraper.extractDetailsFromUrl(company.business_url, keyword, existingBrowser);
        } catch (err) {
            logger.error(`Failed to scrape site details for ${company.name}: ${err.message}`);
        }
    }

    const finalPhone = details.phones?.[0] || null;

    // STRICT 800 FILTER: Ignore lead if number starts with/contains 800
    if (finalPhone && finalPhone.includes('800')) {
        logger.info(`[ResearchService] Ignoring 800 lead: ${company.name} (${finalPhone})`);
        return null;
    }

    // 2. Insert record only if it passed the filter
    const { data: insertedCompany, error } = await supabase
        .from('companies')
        .insert({
            name: company.name,
            business_url: company.business_url,
            description: company.description,
            search_keyword: keyword,
            phone_number: finalPhone,
            full_address: details.addresses?.[0] || null,
            phone_source: details.phoneSource || null,
            scraped_sources: details.scrapedSources || null,
            linkedin_url: details.linkedin_url || null
        })
        .select()
        .single();

    if (error) {
        logger.error(`Error inserting company ${company.name}: ${error.message}`);
        return null;
    }

    return insertedCompany;
}

/**
 * Perform company research based on keyword (non-streaming wrapper for compatibility).
 */
async function scrapeCompanies(keyword, limit = 10) {
    const results = [];
    try {
        for await (const company of scrapeCompaniesGenerator(keyword, limit)) {
            results.push(company);
        }
    } catch (err) {
        logger.error(`ScrapeCompanies failed: ${err.message}`);
    }
    return results;
}

/**
 * Perform deep people research based on keyword.
 * Returns an async generator to stream results.
 */
async function* scrapePeopleGenerator(keyword, limit = 10) {
    let browser = null;
    let mainPage = null;

    try {
        browser = await browserPool.getBrowser();
        mainPage = await browserPool.createPage();
        await mainPage.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

        const processedNames = new Set();

        // Use the company generator to process companies one by one
        for await (const company of scrapeCompaniesGenerator(keyword, limit, browser)) {
            if (!company.id) continue;

            const peopleQuery = `${company.name} ${keyword} owner CEO contact phone`;
            logger.info(`Searching for executives at ${company.name}...`);

            let peopleLinks = [];
            try {
                const searchPage = await browserPool.createPage();
                await searchPage.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36');

                const googleGen = googleScraper.findCompanies(peopleQuery, 7, browser);
                for await (const link of googleGen) {
                    peopleLinks.push(link);
                }

                if (peopleLinks.length === 0) {
                    const ddgGen = duckDuckGoScraper.findCompanies(peopleQuery, 7, browser);
                    for await (const link of ddgGen) {
                        peopleLinks.push(link);
                    }
                }
                await searchPage.close().catch(() => { });
            } catch (e) {
                logger.error(`People search failed for ${company.name}: ${e.message}`);
            }

            logger.info(`[PeopleSearch] Found ${peopleLinks.length} potential links for ${company.name}`);

            for (const link of peopleLinks) {
                // 1. IMPROVED EXEC DETECTION
                const isExec = link.name.includes('CEO') || link.name.includes('Owner') ||
                    link.name.includes('President') || link.name.includes('Founder') ||
                    link.name.includes('Partner') || link.name.includes('Manager') ||
                    link.description.includes('CEO') || link.description.includes('Owner') ||
                    link.description.includes('President') || link.description.includes('Partner') ||
                    link.name.includes('LinkedIn') || link.name.includes('Facebook');

                if (!isExec) continue;

                // 2. SMART NAME CLEANING
                let rawName = link.name.split(/[-|]/)[0].trim();

                // Handle "Doe, Jane" -> "Jane Doe"
                if (rawName.includes(',')) {
                    const parts = rawName.split(',');
                    rawName = `${parts[1].trim()} ${parts[0].trim()}`;
                }

                // Helper to strip common junk/titles from name
                const stripTitles = (str) => {
                    return str.replace(NAME_NOISE_PATTERN, '').trim();
                };

                const cleanPersonName = stripTitles(rawName);
                const junkWords = ['about', 'contact', 'email', 'phone', 'website', 'official', 'profile', 'directory', 'primary', 'page', 'results', 'information'];

                if (junkWords.some(word => cleanPersonName.toLowerCase() === word) || cleanPersonName.split(' ').length > 6 || cleanPersonName.length < 3) {
                    logger.info(`[PeopleSearch] Skipping junk name candidate: ${rawName} (Cleaned: ${cleanPersonName})`);
                    continue;
                }

                logger.info(`Deep scraping person: ${cleanPersonName} at ${link.business_url}`);

                const title = link.name.split(/[-|]/).find(p =>
                    p.includes('CEO') || p.includes('Owner') || p.includes('President') ||
                    p.includes('Founder') || p.includes('Partner') || p.includes('Manager')
                )?.trim() || 'Executive';

                // Deduplicate by name per company
                const personKey = `${cleanPersonName.toLowerCase()}_${company.id}`;
                if (processedNames.has(personKey)) continue;
                processedNames.add(personKey);

                logger.info(`Source found for ${cleanPersonName}: ${link.business_url}`);

                const details = await companyScraper.extractDetailsFromUrl(link.business_url, keyword, browser);
                let finalPhone = details.phones?.[0] || null;
                let finalEmail = details.emails?.[0] || null;

                // 3. SNIPPET BACKUP
                if (!finalPhone) {
                    const snippetPhones = link.description.match(/(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g);
                    if (snippetPhones && snippetPhones.length > 0) {
                        finalPhone = snippetPhones[0];
                        logger.info(`[PeopleSearch] SNIPPET BACKUP: Found phone for ${cleanPersonName}`);
                    }
                }
                if (!finalEmail) {
                    const snippetEmails = link.description.match(/[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9._-]+/gi);
                    if (snippetEmails && snippetEmails.length > 0) {
                        finalEmail = snippetEmails[0];
                        logger.info(`[PeopleSearch] SNIPPET BACKUP: Found email for ${cleanPersonName}`);
                    }
                }

                // 4. SECONDARY SEARCH: Target the owner on the company domain
                if (!finalPhone && !finalEmail) {
                    logger.info(`[PeopleSearch] Exhausting options. Targeted search for: ${cleanPersonName}...`);
                    try {
                        const personQuery = `"${cleanPersonName}" ${company.name} contact info`;
                        const personGen = googleScraper.findCompanies(personQuery, 2, browser);
                        for await (const pLink of personGen) {
                            const pPhone = pLink.description.match(/(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
                            const pEmail = pLink.description.match(/[a-zA-Z0-9._-]+@[a-zA-Z0-9._-]+\.[a-zA-Z0-9._-]+/i);
                            if (pPhone) finalPhone = pPhone[0];
                            if (pEmail) finalEmail = pEmail[0];
                            if (finalPhone || finalEmail) break;
                        }
                    } catch (e) {
                        logger.error(`Targeted search failed for ${cleanPersonName}: ${e.message}`);
                    }
                }

                // 5. FINAL FILTERS
                if (!finalPhone && !finalEmail) {
                    logger.info(`[PeopleSearch] Skipping lead with NO CONTACT INFO: ${cleanPersonName}`);
                    continue;
                }
                if (finalPhone && finalPhone.includes('800')) {
                    logger.info(`[ResearchService] Ignoring person with 800 number: ${cleanPersonName} (${finalPhone})`);
                    continue;
                }

                const personalLinkedin = details.socialLinks?.find(l => l.includes('linkedin.com/in/')) ||
                    (link.business_url.includes('linkedin.com/in/') ? link.business_url : null);

                const nameParts = cleanPersonName.split(' ');
                const firstName = nameParts[0];
                const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;

                const person = {
                    company_id: company.id,
                    full_name: cleanPersonName,
                    first_name: firstName,
                    last_name: lastName,
                    job_title: title,
                    email: finalEmail,
                    phone_number: finalPhone,
                    source_url: link.business_url,
                    linkedin_url: personalLinkedin
                };

                try {
                    const { data, error } = await supabase.from('people').insert(person).select().single();
                    if (error) {
                        logger.error(`Error saving person ${cleanPersonName}: ${error.message}`);
                    } else if (data) {
                        logger.info(`SUCCESS: Saved ${cleanPersonName} at ${company.name} | Phone: ${finalPhone || 'No'} | Email: ${finalEmail || 'No'}`);
                        yield data;
                    }
                } catch (saveError) {
                    logger.error(`DB Error: ${saveError.message}`);
                }
            }
        }
    } catch (err) {
        logger.error(`ScrapePeopleGenerator failed: ${err.message}`);
    } finally {
        if (mainPage) await mainPage.close().catch(() => { });
    }
}

/**
 * Perform deep people research based on keyword (non-streaming wrapper).
 */
async function scrapePeopleForKeyword(keyword, limit = 10) {
    const results = [];
    for await (const person of scrapePeopleGenerator(keyword, limit)) {
        results.push(person);
    }
    return results;
}

module.exports = { scrapeCompanies, scrapePeopleForKeyword };
