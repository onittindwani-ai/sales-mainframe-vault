// Words specific to your {INDUSTRY}, set as comma separated env vars.
const parseList = (value) => (value || '')
    .split(',')
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);

// Stripped from person names and ignored as location terms.
const INDUSTRY_WORDS = parseList(process.env.INDUSTRY_WORDS);
// Words that mark a phone number as a general front-desk line.
const INDUSTRY_GENERIC_KEYWORDS = parseList(process.env.INDUSTRY_GENERIC_KEYWORDS);

module.exports = { INDUSTRY_WORDS, INDUSTRY_GENERIC_KEYWORDS };
