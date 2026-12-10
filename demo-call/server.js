require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('.'));
app.use('/public', express.static(path.join(__dirname, 'public')));

// Enhanced logging middleware
app.use((req, res, next) => {
    console.log(`\n=== ${new Date().toISOString()} ===`);
    console.log(`${req.method} ${req.url}`);
    console.log('Headers:', req.headers);
    if (req.body && Object.keys(req.body).length > 0) {
        console.log('Body:', JSON.stringify(req.body, null, 2));
    }
    next();
});

// Retell API configuration
const RETELL_API_KEY = process.env.RETELL_API_KEY || 'YOUR_RETELL_API_KEY_HERE';
const RETELL_AGENT_ID = process.env.RETELL_AGENT_ID || 'YOUR_AGENT_ID_HERE';

const PROMPT_WEBHOOK_URL = process.env.PROMPT_WEBHOOK_URL || 'https://your-n8n-host.example.com/webhook/webrtc-demo-call-sending';

// Endpoint to get prompt from webhook (proxy to avoid CORS)
app.post('/api/get-prompt', async (req, res) => {
    try {
        const { fullName, companyName, phoneNumber, email, callerType } = req.body;

        if (!fullName || !companyName || !phoneNumber || !email || !callerType) {
            return res.status(400).json({ error: 'All fields are required' });
        }

        console.log('📤 Sending request to webhook with data:', { fullName, companyName, phoneNumber, email, callerType });

        // Determine webhook URL based on caller type
        let webhookUrl;
        switch (callerType) {
            case 'segment-1':
                webhookUrl = PROMPT_WEBHOOK_URL;
                break;
            case 'segment-2':
                webhookUrl = PROMPT_WEBHOOK_URL;
                break;
            case 'segment-3':
                webhookUrl = PROMPT_WEBHOOK_URL;
                break;
            case 'segment-4':
                webhookUrl = PROMPT_WEBHOOK_URL;
                break;
            default:
                return res.status(400).json({ error: 'Invalid caller type' });
        }

        // Call the appropriate webhook from server-side to avoid CORS
        console.log('🌐 Making webhook request to:', webhookUrl);
        const webhookResponse = await fetch(webhookUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                fullName,
                companyName,
                phoneNumber,
                email,
                callerType
            })
        });

        console.log('📥 Webhook response status:', webhookResponse.status);
        console.log('📥 Webhook response headers:', Object.fromEntries(webhookResponse.headers.entries()));

        if (!webhookResponse.ok) {
            const errorText = await webhookResponse.text();
            console.error('❌ Webhook error response:', errorText);
            return res.status(webhookResponse.status).json({ 
                error: 'Webhook request failed',
                details: errorText
            });
        }

        const webhookData = await webhookResponse.json();
        console.log('✅ Webhook response data received');
        console.log('📄 Prompt length:', webhookData.prompt ? webhookData.prompt.length : 'No prompt');
        console.log('📄 Prompt preview:', webhookData.prompt ? webhookData.prompt.substring(0, 200) + '...' : 'No prompt');

        const prompt = webhookData.prompt || webhookData;

        if (!prompt) {
            return res.status(400).json({ error: 'No prompt received from webhook' });
        }

        res.json({ prompt });

    } catch (error) {
        console.error('Error calling webhook:', error);
        res.status(500).json({ 
            error: 'Internal server error',
            details: error.message
        });
    }
});

// Endpoint to create web call with dynamic prompt
app.post('/api/create-web-call', async (req, res) => {
    try {
        console.log('\n=== BACKEND: /api/create-web-call ENDPOINT CALLED ===');
        console.log('⏰ Backend endpoint called at:', new Date().toISOString());
        console.log('📥 Request headers:', req.headers);
        console.log('📥 Request body received:', JSON.stringify(req.body, null, 2));
        
        const webhookData = req.body || {};

        if (!RETELL_API_KEY || RETELL_API_KEY === 'YOUR_RETELL_API_KEY_HERE') {
            console.error('❌ Retell API key not configured');
            return res.status(500).json({ error: 'Retell API key not configured' });
        }

        console.log('✅ Environment variables loaded:');
        console.log('🔑 API Key (first 10 chars):', RETELL_API_KEY.substring(0, 10) + '...');

        // Use all fields from webhook response as dynamic variables
        console.log('🔄 Processing webhook data for dynamic variables...');
        console.log('📄 Available webhook data keys:', Object.keys(webhookData));
        
        // Extract retell_agent_id from webhook response
        const retellAgentId = webhookData.retell_agent_id;
        
        if (!retellAgentId) {
            console.error('❌ Retell Agent ID not found in webhook response');
            return res.status(500).json({ error: 'Retell Agent ID not found in webhook response' });
        }

        console.log('🤖 Agent ID from webhook:', retellAgentId);
        
        // Pass through all webhook response fields as dynamic variables
        const dynamicVariables = { ...webhookData };

        console.log('📝 All dynamic variables being sent:');
        console.log('📝 Dynamic variables count:', Object.keys(dynamicVariables).length);
        Object.keys(dynamicVariables).forEach(key => {
            if (typeof dynamicVariables[key] === 'string' && dynamicVariables[key].length > 100) {
                console.log(`  - ${key}:`, dynamicVariables[key].substring(0, 100) + '... (truncated)');
            } else {
                console.log(`  - ${key}:`, dynamicVariables[key]);
            }
        });

        // Create web call with Retell API
        console.log('🚀 Creating Retell web call...');
        console.log('🌐 Retell API URL: https://api.retellai.com/v2/create-web-call');
        
        const requestBody = {
            agent_id: retellAgentId,
            metadata: {},
            retell_llm_dynamic_variables: dynamicVariables
        };
        
        console.log('📤 EXACT REQUEST BODY BEING SENT TO RETELL API:');
        console.log(JSON.stringify(requestBody, null, 2));
        
        const retellStartTime = Date.now();
        console.log('⏰ Retell API request started at:', new Date().toISOString());
        
        const retellResponse = await fetch('https://api.retellai.com/v2/create-web-call', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${RETELL_API_KEY}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody)
        });

        const retellEndTime = Date.now();
        const retellDuration = retellEndTime - retellStartTime;
        console.log('⏰ Retell API response received at:', new Date().toISOString());
        console.log('⏱️ Retell API response time:', retellDuration + 'ms');
        console.log('📥 Retell API response status:', retellResponse.status);
        console.log('📥 Retell API response headers:', Object.fromEntries(retellResponse.headers.entries()));

        if (!retellResponse.ok) {
            const errorText = await retellResponse.text();
            console.error('❌ Retell API error response:', errorText);
            console.error('❌ Retell API error status:', retellResponse.status);
            return res.status(retellResponse.status).json({ 
                error: 'Failed to create web call',
                details: errorText
            });
        }

        const callData = await retellResponse.json();
        console.log('✅ Retell web call created successfully!');
        console.log('📄 Retell API response data:', JSON.stringify(callData, null, 2));
        console.log('🎫 Access token (first 20 chars):', callData.access_token ? callData.access_token.substring(0, 20) + '...' : 'No token');
        console.log('📞 Call ID:', callData.call_id);
        
        console.log('📤 Sending response back to frontend:');
        const responseData = {
            access_token: callData.access_token,
            call_id: callData.call_id
        };
        console.log(JSON.stringify(responseData, null, 2));
        
        res.json(responseData);

    } catch (error) {
        console.error('❌ BACKEND ERROR in /api/create-web-call:');
        console.error('❌ Error message:', error.message);
        console.error('❌ Error stack:', error.stack);
        console.error('❌ Error occurred at:', new Date().toISOString());
        
        res.status(500).json({ 
            error: 'Internal server error',
            details: error.message
        });
    }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'OK',
        timestamp: new Date().toISOString(),
        retell_configured: RETELL_API_KEY !== 'YOUR_RETELL_API_KEY_HERE' && RETELL_AGENT_ID !== 'YOUR_AGENT_ID_HERE'
    });
});

// Explicit favicon route to ensure it loads in all environments
app.get('/favicon.png', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'favicon.png'));
});
app.get('/favicon.ico', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'favicon.png'));
});

// Serve the main HTML file
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log('Make sure to set RETELL_API_KEY and RETELL_AGENT_ID environment variables');
});
