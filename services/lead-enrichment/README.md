# Email Enrichment API

A lightweight FastAPI application for enriching business leads by finding associated email addresses using Jina Search SERP API.

## Features

- Receives business name via API request
- Performs web search via Jina Search API
- Extracts and validates email addresses from search results
- Returns the most relevant email address with confidence score

## Installation

```bash
pip install -r requirements.txt
```

## Usage

### Start the server

```bash
python main.py
```

Or using uvicorn directly:

```bash
uvicorn main:app --reload
```

The API will be available at `http://localhost:8000`

### API Endpoint

**POST** `/enrich`

**Request Body:**
```json
{
  "business_name": "Jina AI"
}
```

**Response:**
```json
{
  "email": "person@example.com",
  "confidence": "high",
  "source_url": "https://jina.ai/"
}
```

### Example Request

```bash
curl -X POST "http://localhost:8000/enrich" \
  -H "Content-Type: application/json" \
  -d '{"business_name": "Jina AI"}'
```

## Environment Variables

- `JINA_API_KEY`: your Jina key, set in Vercel as described in `DEPLOY.md`. The endpoints read the key from the `jina_api_key` field of each request body.

## API Documentation

Once the server is running, visit:
- Swagger UI: `http://localhost:8000/docs`
- ReDoc: `http://localhost:8000/redoc`

## How It Works

1. Receives a business name in the request
2. Formats search query as: `"{business_name} email"`
3. Makes request to Jina Search API
4. Extracts email addresses from search results (title, description, content, URL)
5. Scores each email based on:
   - Domain matching business name
   - Proximity to business name in context
   - Professional domain indicators
   - Generic email penalties
6. Returns the highest-scoring email with confidence level

## Configuration

The Jina API key is currently hardcoded in `main.py`. For production use, consider moving it to environment variables.
