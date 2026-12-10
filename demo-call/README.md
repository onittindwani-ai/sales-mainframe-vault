# {BUSINESS_NAME} WebRTC Caller

A WebRTC-based voice calling system for {BUSINESS_NAME} using Retell AI API.

## Features

- Clean, professional UI with form for customer information
- Dynamic prompt generation via webhook integration
- Secure WebRTC calling with Retell AI agents
- Real-time call status updates

## Setup Instructions

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment Variables

Copy the example environment file and add your credentials:

```bash
cp env.example .env
```

Edit `.env` and add your Retell API credentials:

```
RETELL_API_KEY=your_actual_retell_api_key
RETELL_AGENT_ID=your_actual_agent_id
PORT=3000
PROMPT_WEBHOOK_URL=https://your-n8n-host.example.com/webhook/webrtc-demo-call-sending
```

`PROMPT_WEBHOOK_URL` is the webhook that `POST /api/get-prompt` calls. The page in `index.html` posts straight to its own demo webhook URL, so set that URL in the file.

### 3. Start the Server

```bash
npm start
```

For development with auto-restart:

```bash
npm run dev
```

### 4. Access the Application

Open your browser and go to: `http://localhost:3000`

## How It Works

1. **User fills out the form** with:
   - Full Name
   - Company Name
   - Phone Number
   - Email

2. **Click "Start Call"** triggers:
   - Form data sent to webhook: `https://your-n8n-host.example.com/webhook/give-prompt-to-webrtc-system`
   - Webhook returns a personalized prompt
   - Backend creates Retell web call with the prompt as dynamic variable
   - WebRTC call starts with the AI agent

3. **Dynamic Variables**: The prompt from the webhook is sent to Retell as:
   ```json
   {
     "prompt": "personalized_prompt_from_webhook"
   }
   ```

## API Endpoints

- `POST /api/get-prompt` - Fetches a prompt from the webhook (caller types `segment-1` to `segment-4`)
- `POST /api/create-web-call` - Creates a new WebRTC call with dynamic prompt
- `GET /api/health` - Health check endpoint
- `GET /` - Serves the main application

## Security Notes

- API keys are kept server-side only
- Access tokens expire in 30 seconds
- CORS is enabled for cross-origin requests

## Troubleshooting

1. **"Retell API key not configured"** - Make sure your `.env` file has the correct API key
2. **"Failed to create web call"** - Check your agent ID and API key are valid
3. **Webhook errors** - Verify the webhook URL is accessible and returns a valid prompt

## Dynamic Variables Usage

The system supports dynamic variables through the webhook integration:

- Customer information is sent to the webhook
- Webhook generates a personalized prompt
- Prompt is passed to Retell as a dynamic variable
- AI agent uses this context during the call

Example dynamic variable structure:
```json
{
  "prompt": "Customer John Doe from ABC Corp is interested in {PRODUCT}. Phone: +1234567890, Email: person@example.com"
}
```
