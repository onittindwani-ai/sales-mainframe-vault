# {PRODUCT} Frontend Dashboard

A comprehensive Next.js dashboard application for managing leads, campaigns, and analytics.

## Features

- **Dashboard Analytics**: Real-time metrics and performance tracking
- **ICP Performance**: Major ICP and Sub-ICP analytics with interactive charts
- **Campaign Management**: Create and manage email campaigns
- **Lead Management**: Track and analyze lead data
- **Sales Pipeline**: Visualize sales processes
- **AI Integration**: Google Generative AI for lead research

## Tech Stack

- **Framework**: Next.js 15 with App Router
- **UI**: React 19, Tailwind CSS, Radix UI, shadcn/ui
- **Charts**: Recharts for data visualization
- **Database**: Supabase
- **External APIs**: Instantly AI, Google Generative AI
- **Animations**: Framer Motion

## Getting Started

### Prerequisites

- Node.js 18+ 
- npm or pnpm

### Installation

```bash
# Install dependencies
npm install

# Run development server
npm run dev

# Build for production
npm run build

# Start production server
npm start
```

## Deployment

⚠️ **CRITICAL**: This project is deployed **DIRECTLY on Vercel**, NOT through GitHub or GitLab!

### ⚠️ IMPORTANT DEPLOYMENT INSTRUCTIONS

**This project is directly deployed on Vercel, NOT through GitHub or GitLab!**

- **To push changes**: Always run `vercel --prod` (or `npm run deploy`)
- **NEVER use Git commands** (`git push`, `git commit`, etc.) - They will NOT work for deployment!
- This project uses direct Vercel CLI deployment instead of Git-based deployment

### Deployment Commands

```bash
# Deploy to Vercel (preview/testing)
npm run deploy-preview
# OR
vercel

# Deploy to Vercel (production)
npm run deploy
# OR
vercel --prod
```

### Why Direct Vercel Deployment?

This project contains large files and dependencies that exceed Git repository size limits. Therefore, we use **direct Vercel CLI deployment** instead of Git-based deployment.

**❌ DO NOT USE**: `git push`, `git commit`, or any Git commands for deployment  
**✅ USE INSTEAD**: `vercel --prod` or `npm run deploy` to push changes to production

## Project Structure

```
├── app/                    # Next.js App Router pages
├── components/             # React components
├── lib/                   # Utility functions
├── public/                # Static assets
└── styles/                # Global styles
```

## Environment Variables

Create a `.env.local` file with the following variables (see `.env.example` for the full list):

```env
# Clerk (required for authentication - get keys at https://dashboard.clerk.com)
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_...
CLERK_SECRET_KEY=sk_...

# Supabase, Instantly, OpenAI, etc.
...
```

### Vercel deployment – fix "npm run build exited with 1"

If your Vercel build fails, add the **same** env vars in Vercel:

1. Open your project on [Vercel](https://vercel.com) → **Settings** → **Environment Variables**.
2. Add (for Production, Preview, Development as needed):
   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` = your Clerk publishable key
   - `CLERK_SECRET_KEY` = your Clerk secret key
3. **Redeploy**: run `vercel --prod` again (or trigger a new deployment from the Vercel dashboard).

Without these, the app can build but authentication will not work until you add them and redeploy.

## Contributing

1. Make your changes
2. Test locally with `npm run dev`
3. Deploy using `npm run deploy-preview` for testing
4. Deploy to production with `npm run deploy` or `vercel --prod`

**⚠️ Remember**: This project is deployed directly on Vercel, NOT through GitHub/GitLab. Always use `vercel --prod` to push changes, never use Git commands!

## License

Private project - All rights reserved.

