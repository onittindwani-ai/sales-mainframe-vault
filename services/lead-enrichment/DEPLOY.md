# Vercel Deployment Guide

## Prerequisites

1. Install Vercel CLI globally (if not already installed):
```bash
npm install -g vercel
```

2. Login to Vercel (if not already logged in):
```bash
vercel login
```

## Deployment Commands

### First Time Deployment

```bash
cd "/path/to/lead-enrichment"
vercel
```

Follow the prompts:
- Set up and deploy? **Yes**
- Which scope? (Select your account)
- Link to existing project? **No** (for first deployment)
- Project name? (Press Enter for default or enter custom name)
- Directory? (Press Enter for current directory)
- Override settings? **No**

### Subsequent Deployments

For production deployment:
```bash
vercel --prod
```

For preview deployment:
```bash
vercel
```

## Project Structure for Vercel

```
.
├── api/
│   └── index.py          # Vercel serverless function entry point
├── main.py               # Main FastAPI application
├── requirements.txt      # Python dependencies
├── vercel.json          # Vercel configuration
└── README.md
```

## Environment Variables (if needed)

If you need to set environment variables in Vercel:

```bash
vercel env add JINA_API_KEY
```

Or set them in the Vercel dashboard:
1. Go to your project settings
2. Navigate to Environment Variables
3. Add `JINA_API_KEY` with your API key value

## Verify Deployment

After deployment, Vercel will provide you with:
- Production URL: `https://your-project.vercel.app`
- Preview URL: `https://your-project-git-branch.vercel.app`

Test the API:
```bash
curl -X POST "https://your-project.vercel.app/enrich" \
  -H "Content-Type: application/json" \
  -d '{"business_name": "Jina AI"}'
```
