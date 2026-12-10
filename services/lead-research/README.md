# {BUSINESS_NAME} Lead List Scraper

An industry-grade lead generation system designed to scrape company and contact information using Google Search and direct website crawling.

## Features

- **Company Research**: Scrapes Google for companies matching a specific keyword (e.g., "{CUSTOMER_TYPE} in {CITY}, {REGION}").
- **People Research**: Finds key decision-makers (CEO, Owner, Founder) for identified companies.
- **Data Enrichment**: Extracts phone numbers, emails, addresses, and social links from company websites.
- **Database Integration**: Automatically saves all leads into a Supabase database.
- **Stealth Browsing**: Uses Puppeteer with stealth plugins to mimic human behavior and avoid detection.

## Prerequisites

- Node.js (v18+)
- Supabase Project

## Setup

1. **Install Dependencies**:
   ```bash
   npm install
   ```

2. **Configure Environment Variables**:
   Copy `.env.example` to `.env` and fill in your Supabase credentials:
   ```bash
   cp .env.example .env
   ```
   - `SUPABASE_URL`: Your Supabase Project URL.
   - `SUPABASE_SERVICE_ROLE_KEY`: Your Supabase Service Role Key (for database write access).
   - `PORT`: Server port (default `3000`).
   - `INDUSTRY_WORDS`: Optional, comma separated words for your {INDUSTRY} that are stripped from person names and ignored as location terms.
   - `INDUSTRY_GENERIC_KEYWORDS`: Optional, comma separated words that mark a phone number as a general front-desk line.

3. **Database Setup**:
   Run the SQL commands in `schema.sql` in your Supabase SQL Editor to create the necessary tables.

## Usage

### Start the Server
```bash
npm start
# or
node server.js
```

### API Endpoints

#### 1. Research Companies
**POST** `/api/research/companies`

Input:
```json
{
  "keywordToUse": "{CUSTOMER_TYPE} in {CITY}, {REGION}"
}
```

Output: JSON array of companies found.

#### 2. Research People
**POST** `/api/research/people`

Input:
```json
{
  "keywordToUse": "{CUSTOMER_TYPE} in {CITY}, {REGION}"
}
```

Output: JSON array of people found linked to companies.

## Project Structure

- `server.js`: Main entry point.
- `src/services/researchService.js`: Core research logic.
- `src/utils/scrapers/`: Scraper modules (Google, Company Site).
- `src/config/supabase.js`: Database connection.
- `schema.sql`: Database schema definition.

## Notes

- The scraper uses Puppeteer in headless mode.
- Google requests are rate-limited naturally by browsing speed. For high volume, consider adding proxy rotation.
