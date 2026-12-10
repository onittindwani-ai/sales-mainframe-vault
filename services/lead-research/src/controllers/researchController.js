const researchService = require('../services/researchService');
const logger = require('../utils/logger');

let activeJobs = 0;
const MAX_CONCURRENT_JOBS = 2; // Only allow 2 background scrapes at once

async function waitForSlot() {
    while (activeJobs >= MAX_CONCURRENT_JOBS) {
        await new Promise(r => setTimeout(r, 5000)); // Wait 5s before checking again
    }
}

exports.researchCompanies = async (req, res) => {
    try {
        const { keywordToUse, scrapingLimit } = req.body;
        if (!keywordToUse) {
            return res.status(400).json({ error: 'Missing keywordToUse' });
        }

        const limit = scrapingLimit ? parseInt(scrapingLimit) : 10;
        logger.info(`Starting research for companies with keyword: ${keywordToUse}, limit: ${limit}`);

        // For large limits, process in background to avoid timeouts
        if (limit > 20) {
            // Background processing with concurrency control
            (async () => {
                try {
                    await waitForSlot();
                    activeJobs++;
                    logger.info(`Slot acquired. Background jobs running: ${activeJobs}/${MAX_CONCURRENT_JOBS}`);
                    await researchService.scrapeCompanies(keywordToUse, limit);
                } catch (err) {
                    logger.error(`Background Companies job failed: ${err.message}`);
                } finally {
                    activeJobs--;
                    logger.info(`Slot released. Background jobs running: ${activeJobs}/${MAX_CONCURRENT_JOBS}`);
                }
            })();

            return res.status(202).json({
                success: true,
                message: "City queued for research. It will process when a slot is available.",
                limit,
                status: "queued"
            });
        }

        // For small limits, wait and return data
        const results = await researchService.scrapeCompanies(keywordToUse, limit);
        res.status(200).json({ success: true, count: results.length, data: results });

    } catch (error) {
        logger.error(`Error in researchCompanies: ${error.message}`);
        res.status(500).json({ error: error.message });
    }
};

exports.researchPeople = async (req, res) => {
    try {
        const { keywordToUse, scrapingLimit } = req.body;
        if (!keywordToUse) {
            return res.status(400).json({ error: 'Missing keywordToUse' });
        }

        const limit = scrapingLimit ? parseInt(scrapingLimit) : 10;
        logger.info(`Starting research for people with keyword: ${keywordToUse}, limit: ${limit}`);

        // For large limits, process in background to avoid timeouts
        if (limit > 20) {
            // Background processing with concurrency control
            (async () => {
                try {
                    await waitForSlot();
                    activeJobs++;
                    logger.info(`Slot acquired. Background jobs running: ${activeJobs}/${MAX_CONCURRENT_JOBS}`);
                    await researchService.scrapePeopleForKeyword(keywordToUse, limit);
                } catch (err) {
                    logger.error(`Background People job failed: ${err.message}`);
                } finally {
                    activeJobs--;
                    logger.info(`Slot released. Background jobs running: ${activeJobs}/${MAX_CONCURRENT_JOBS}`);
                }
            })();

            return res.status(202).json({
                success: true,
                message: "Person search queued. It will process when a slot is available.",
                limit,
                status: "queued"
            });
        }

        // For small limits, wait and return data
        const results = await researchService.scrapePeopleForKeyword(keywordToUse, limit);
        res.status(200).json({ success: true, count: results.length, data: results });

    } catch (error) {
        logger.error(`Error in researchPeople: ${error.message}`);
        res.status(500).json({ error: error.message });
    }
};
