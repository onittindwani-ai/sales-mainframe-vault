import express from 'express';
import dotenv from 'dotenv';
import { executeRequest } from './services/requestExecutor.js';
import { craftRequestWithAI } from './services/aiCrafting.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', service: 'hubspot-rag-middleware' });
});

// Main endpoint - receives request details from n8n RAG agent
app.post('/api/execute', async (req, res) => {
  try {
    const {
      method,
      url,
      headers = {},
      params = {},
      body = {},
      query = {},
      // Additional context the agent might send
      context = {},
      retryCount = 0
    } = req.body;

    // Validate required fields
    if (!method || !url) {
      return res.status(200).json({
        success: false,
        error: {
          type: 'VALIDATION_ERROR',
          message: 'Missing required fields: method and url are required',
          details: {
            received: { method, url },
            required: ['method', 'url']
          }
        },
        response: null,
        metadata: {
          timestamp: new Date().toISOString(),
          retryCount
        }
      });
    }

    // Step 1: Use AI to craft the perfect request
    let craftedRequest;
    try {
      craftedRequest = await craftRequestWithAI({
        method,
        url,
        headers,
        params,
        body,
        query,
        context,
        retryCount
      });
    } catch (aiError) {
      // If AI crafting fails, use original request but log the error
      console.error('AI crafting failed, using original request:', aiError);
      craftedRequest = {
        method: method.toUpperCase(),
        url,
        headers,
        params,
        body,
        query
      };
    }

    // Step 2: Execute the crafted request
    const executionResult = await executeRequest(craftedRequest);

    // Step 3: Always return 200 OK with structured response
    res.status(200).json({
      success: executionResult.success,
      error: executionResult.error || null,
      response: executionResult.response || null,
      metadata: {
        timestamp: new Date().toISOString(),
        retryCount,
        originalRequest: {
          method,
          url,
          hasHeaders: !!headers && Object.keys(headers).length > 0,
          hasParams: !!params && Object.keys(params).length > 0,
          hasBody: !!body && Object.keys(body).length > 0
        },
        craftedRequest: {
          method: craftedRequest.method,
          url: craftedRequest.url,
          headersUsed: Object.keys(craftedRequest.headers || {}),
          paramsUsed: Object.keys(craftedRequest.params || {}),
          bodyKeys: Object.keys(craftedRequest.body || {})
        },
        executionTime: executionResult.executionTime
      }
    });

  } catch (error) {
    // This should never happen, but if it does, still return 200 OK
    console.error('Unexpected error in /api/execute:', error);
    res.status(200).json({
      success: false,
      error: {
        type: 'UNEXPECTED_ERROR',
        message: error.message || 'An unexpected error occurred',
        details: {
          error: error.toString(),
          stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
        }
      },
      response: null,
      metadata: {
        timestamp: new Date().toISOString(),
        retryCount: req.body.retryCount || 0
      }
    });
  }
});

// Export for Vercel serverless
export default app;

// Start server locally (only if not in Vercel environment)
if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    console.log(`🚀 HubSpot RAG Middleware running on port ${PORT}`);
    console.log(`📡 Endpoint: http://localhost:${PORT}/api/execute`);
    console.log(`❤️  Health check: http://localhost:${PORT}/health`);
  });
}

