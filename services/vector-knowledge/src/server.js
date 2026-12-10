import express from 'express';
import dotenv from 'dotenv';
import axios from 'axios';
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
  res.json({ status: 'healthy', service: 'supabase-rag-middleware' });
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

// Retell AI endpoint - forwards call requests to Retell AI API
app.post('/api/retellai-send-call-request', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const requestBody = req.body;
    
    // Retell AI API configuration
    const RETELL_AI_URL = 'https://api.retellai.com/v2/create-phone-call';
    const RETELL_AI_API_KEY = 'YOUR_SECRET';
    
    // Prepare request to Retell AI
    const retellResponse = await axios.post(
      RETELL_AI_URL,
      requestBody, // Pass through the exact body received
      {
        headers: {
          'Authorization': `Bearer ${RETELL_AI_API_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000,
        validateStatus: () => true // Don't throw on any status code
      }
    );
    
    // Check if response indicates success (2xx status codes)
    const isSuccess = retellResponse.status >= 200 && retellResponse.status < 300;
    
    // Always return 200 OK with structured response
    res.status(200).json({
      success: isSuccess,
      error: isSuccess ? null : {
        type: 'HTTP_ERROR',
        message: `Retell AI API request failed with status ${retellResponse.status}`,
        details: {
          status: retellResponse.status,
          statusText: retellResponse.statusText,
          responseData: retellResponse.data,
          responseHeaders: retellResponse.headers
        }
      },
      response: {
        status: retellResponse.status,
        statusText: retellResponse.statusText,
        headers: retellResponse.headers,
        data: retellResponse.data
      },
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime,
        retellAiRequest: {
          url: RETELL_AI_URL,
          bodyReceived: requestBody
        }
      }
    });
    
  } catch (error) {
    // Handle errors but still return 200 OK
    let errorType = 'UNKNOWN_ERROR';
    let errorDetails = {};
    
    if (error.code === 'ECONNREFUSED') {
      errorType = 'CONNECTION_REFUSED';
      errorDetails = {
        message: 'Connection refused - Retell AI server may be down',
        url: 'https://api.retellai.com/v2/create-phone-call'
      };
    } else if (error.code === 'ENOTFOUND') {
      errorType = 'DNS_ERROR';
      errorDetails = {
        message: 'DNS lookup failed - domain not found',
        url: 'https://api.retellai.com/v2/create-phone-call'
      };
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorType = 'TIMEOUT_ERROR';
      errorDetails = {
        message: 'Request timed out',
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000
      };
    } else if (error.response) {
      errorType = 'HTTP_ERROR';
      errorDetails = {
        status: error.response.status,
        statusText: error.response.statusText,
        responseData: error.response.data,
        responseHeaders: error.response.headers
      };
    } else if (error.request) {
      errorType = 'NO_RESPONSE';
      errorDetails = {
        message: 'Request was made but no response received from Retell AI'
      };
    } else {
      errorType = 'REQUEST_ERROR';
      errorDetails = {
        message: error.message,
        code: error.code
      };
    }
    
    res.status(200).json({
      success: false,
      error: {
        type: errorType,
        message: error.message || 'Retell AI request failed',
        details: errorDetails
      },
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        headers: error.response.headers,
        data: error.response.data
      } : null,
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime
      }
    });
  }
});

// Instantly AI endpoint - gets email UUID from Instantly API
app.post('/api/get-instantly-email-uuid', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const { lead, eaccount, email_type, campaign_id, instantly_api_key } = req.body;
    
    // Validate required fields
    if (!lead || !eaccount || !campaign_id || !instantly_api_key) {
      return res.status(200).json({
        success: false,
        error: {
          type: 'VALIDATION_ERROR',
          message: 'Missing required fields: lead, eaccount, campaign_id, and instantly_api_key are required',
          details: {
            received: { lead, eaccount, campaign_id, email_type, instantly_api_key: !!instantly_api_key },
            required: ['lead', 'eaccount', 'campaign_id', 'instantly_api_key']
          }
        },
        response: null,
        metadata: {
          timestamp: new Date().toISOString(),
          executionTime: Date.now() - startTime
        }
      });
    }
    
    // Instantly API configuration
    const INSTANTLY_API_URL = 'https://api.instantly.ai/api/v2/emails';
    
    // Prepare query parameters
    const queryParams = {
      campaign_id: campaign_id,
      eaccount: eaccount,
      email_type: 'received', // Hardcoded as "received" always
      lead: lead
    };
    
    // Prepare request to Instantly API
    const instantlyResponse = await axios.get(
      INSTANTLY_API_URL,
      {
        params: queryParams,
        headers: {
          'Authorization': instantly_api_key, // Use the API key directly from request body (already includes "Bearer " prefix)
          'Content-Type': 'application/json'
        },
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000,
        validateStatus: () => true // Don't throw on any status code
      }
    );
    
    // Check if response indicates success (2xx status codes)
    const isSuccess = instantlyResponse.status >= 200 && instantlyResponse.status < 300;
    
    // Always return 200 OK with structured response
    res.status(200).json({
      success: isSuccess,
      error: isSuccess ? null : {
        type: 'HTTP_ERROR',
        message: `Instantly API request failed with status ${instantlyResponse.status}`,
        details: {
          status: instantlyResponse.status,
          statusText: instantlyResponse.statusText,
          responseData: instantlyResponse.data,
          responseHeaders: instantlyResponse.headers
        }
      },
      response: {
        status: instantlyResponse.status,
        statusText: instantlyResponse.statusText,
        headers: instantlyResponse.headers,
        data: instantlyResponse.data
      },
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime,
        instantlyRequest: {
          url: INSTANTLY_API_URL,
          queryParams: queryParams
        }
      }
    });
    
  } catch (error) {
    // Handle errors but still return 200 OK
    let errorType = 'UNKNOWN_ERROR';
    let errorDetails = {};
    
    if (error.code === 'ECONNREFUSED') {
      errorType = 'CONNECTION_REFUSED';
      errorDetails = {
        message: 'Connection refused - Instantly API server may be down',
        url: 'https://api.instantly.ai/api/v2/emails'
      };
    } else if (error.code === 'ENOTFOUND') {
      errorType = 'DNS_ERROR';
      errorDetails = {
        message: 'DNS lookup failed - domain not found',
        url: 'https://api.instantly.ai/api/v2/emails'
      };
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorType = 'TIMEOUT_ERROR';
      errorDetails = {
        message: 'Request timed out',
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000
      };
    } else if (error.response) {
      errorType = 'HTTP_ERROR';
      errorDetails = {
        status: error.response.status,
        statusText: error.response.statusText,
        responseData: error.response.data,
        responseHeaders: error.response.headers
      };
    } else if (error.request) {
      errorType = 'NO_RESPONSE';
      errorDetails = {
        message: 'Request was made but no response received from Instantly API'
      };
    } else {
      errorType = 'REQUEST_ERROR';
      errorDetails = {
        message: error.message,
        code: error.code
      };
    }
    
    res.status(200).json({
      success: false,
      error: {
        type: errorType,
        message: error.message || 'Instantly API request failed',
        details: errorDetails
      },
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        headers: error.response.headers,
        data: error.response.data
      } : null,
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime
      }
    });
  }
});

// Instantly reply to email endpoint - sends email reply via Instantly API
app.post('/api/instantly-reply-to-email', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const { Authorization, 'Content-Type': ContentType, eaccount, reply_to_uuid, subject, body_html, body_text } = req.body;
    
    // Validate required fields
    if (!Authorization || !eaccount || !reply_to_uuid || !subject || !body_html || !body_text) {
      return res.status(200).json({
        success: false,
        error: {
          type: 'VALIDATION_ERROR',
          message: 'Missing required fields: Authorization, eaccount, reply_to_uuid, subject, body_html, and body_text are required',
          details: {
            received: { 
              hasAuthorization: !!Authorization,
              eaccount, 
              reply_to_uuid, 
              subject, 
              hasBodyHtml: !!body_html,
              hasBodyText: !!body_text
            },
            required: ['Authorization', 'eaccount', 'reply_to_uuid', 'subject', 'body_html', 'body_text']
          }
        },
        response: null,
        metadata: {
          timestamp: new Date().toISOString(),
          executionTime: Date.now() - startTime
        }
      });
    }
    
    // Instantly API configuration
    const INSTANTLY_API_URL = 'https://api.instantly.ai/api/v2/emails/reply';
    
    // Prepare request body for Instantly API
    const instantlyRequestBody = {
      eaccount: eaccount,
      reply_to_uuid: reply_to_uuid,
      subject: subject,
      body: {
        html: body_html,
        text: body_text
      }
    };
    
    // Prepare request to Instantly API
    const instantlyResponse = await axios.post(
      INSTANTLY_API_URL,
      instantlyRequestBody,
      {
        headers: {
          'Authorization': Authorization, // Use Authorization value directly from request
          'Content-Type': 'application/json'
        },
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000,
        validateStatus: () => true // Don't throw on any status code
      }
    );
    
    // Check if response indicates success (2xx status codes)
    const isSuccess = instantlyResponse.status >= 200 && instantlyResponse.status < 300;
    
    // Always return 200 OK with structured response
    res.status(200).json({
      success: isSuccess,
      error: isSuccess ? null : {
        type: 'HTTP_ERROR',
        message: `Instantly API request failed with status ${instantlyResponse.status}`,
        details: {
          status: instantlyResponse.status,
          statusText: instantlyResponse.statusText,
          responseData: instantlyResponse.data,
          responseHeaders: instantlyResponse.headers
        }
      },
      response: {
        status: instantlyResponse.status,
        statusText: instantlyResponse.statusText,
        headers: instantlyResponse.headers,
        data: instantlyResponse.data
      },
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime,
        instantlyRequest: {
          url: INSTANTLY_API_URL,
          bodySent: instantlyRequestBody
        }
      }
    });
    
  } catch (error) {
    // Handle errors but still return 200 OK
    let errorType = 'UNKNOWN_ERROR';
    let errorDetails = {};
    
    if (error.code === 'ECONNREFUSED') {
      errorType = 'CONNECTION_REFUSED';
      errorDetails = {
        message: 'Connection refused - Instantly API server may be down',
        url: 'https://api.instantly.ai/api/v2/emails/reply'
      };
    } else if (error.code === 'ENOTFOUND') {
      errorType = 'DNS_ERROR';
      errorDetails = {
        message: 'DNS lookup failed - domain not found',
        url: 'https://api.instantly.ai/api/v2/emails/reply'
      };
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorType = 'TIMEOUT_ERROR';
      errorDetails = {
        message: 'Request timed out',
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000
      };
    } else if (error.response) {
      errorType = 'HTTP_ERROR';
      errorDetails = {
        status: error.response.status,
        statusText: error.response.statusText,
        responseData: error.response.data,
        responseHeaders: error.response.headers
      };
    } else if (error.request) {
      errorType = 'NO_RESPONSE';
      errorDetails = {
        message: 'Request was made but no response received from Instantly API'
      };
    } else {
      errorType = 'REQUEST_ERROR';
      errorDetails = {
        message: error.message,
        code: error.code
      };
    }
    
    res.status(200).json({
      success: false,
      error: {
        type: errorType,
        message: error.message || 'Instantly API request failed',
        details: errorDetails
      },
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        headers: error.response.headers,
        data: error.response.data
      } : null,
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime
      }
    });
  }
});

// Cal.com appointment booking endpoint - creates booking via Cal.com API
app.post('/api/cal-appointment-booking', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const { name, email, start_time } = req.body;
    
    // Validate required fields
    if (!name || !email || !start_time) {
      return res.status(200).json({
        success: false,
        error: {
          type: 'VALIDATION_ERROR',
          message: 'Missing required fields: name, email, and start_time are required',
          details: {
            received: { 
              hasName: !!name,
              hasEmail: !!email,
              hasStartTime: !!start_time
            },
            required: ['name', 'email', 'start_time']
          }
        },
        response: null,
        metadata: {
          timestamp: new Date().toISOString(),
          executionTime: Date.now() - startTime
        }
      });
    }
    
    // Cal.com API configuration
    const CAL_COM_API_URL = 'https://api.cal.com/v2/bookings';
    const CAL_COM_API_KEY = 'YOUR_SECRET';
    
    // Extract any additional fields from request body (excluding required fields)
    const { name: _, email: __, start_time: ___, attendee: additionalAttendeeFields, ...otherAdditionalFields } = req.body;
    
    // Prepare request body for Cal.com API (with hardcoded defaults and pass-through additional fields)
    const calComRequestBody = {
      attendee: {
        language: 'en',
        name: name,
        email: email,
        timeZone: process.env.BUSINESS_TIMEZONE || 'UTC',
        phoneNumber: '',
        ...(additionalAttendeeFields || {}) // Merge any additional attendee fields
      },
      start: start_time,
      eventTypeId: Number(process.env.CAL_EVENT_TYPE_ID) || 0,
      bookingFieldsResponses: {},
      ...otherAdditionalFields // Pass through any other additional fields at root level
    };
    
    // Prepare request to Cal.com API
    const calComResponse = await axios.post(
      CAL_COM_API_URL,
      calComRequestBody,
      {
        headers: {
          'Authorization': `Bearer ${CAL_COM_API_KEY}`,
          'Content-Type': 'application/json',
          'cal-api-version': '2024-08-13'
        },
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000,
        validateStatus: () => true // Don't throw on any status code
      }
    );
    
    // Check if response indicates success (2xx status codes)
    const isSuccess = calComResponse.status >= 200 && calComResponse.status < 300;
    
    // Always return 200 OK with structured response
    res.status(200).json({
      success: isSuccess,
      error: isSuccess ? null : {
        type: 'HTTP_ERROR',
        message: `Cal.com API request failed with status ${calComResponse.status}`,
        details: {
          status: calComResponse.status,
          statusText: calComResponse.statusText,
          responseData: calComResponse.data,
          responseHeaders: calComResponse.headers
        }
      },
      response: {
        status: calComResponse.status,
        statusText: calComResponse.statusText,
        headers: calComResponse.headers,
        data: calComResponse.data
      },
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime,
        calComRequest: {
          url: CAL_COM_API_URL,
          bodySent: calComRequestBody
        }
      }
    });
    
  } catch (error) {
    // Handle errors but still return 200 OK
    let errorType = 'UNKNOWN_ERROR';
    let errorDetails = {};
    
    if (error.code === 'ECONNREFUSED') {
      errorType = 'CONNECTION_REFUSED';
      errorDetails = {
        message: 'Connection refused - Cal.com API server may be down',
        url: 'https://api.cal.com/v2/bookings'
      };
    } else if (error.code === 'ENOTFOUND') {
      errorType = 'DNS_ERROR';
      errorDetails = {
        message: 'DNS lookup failed - domain not found',
        url: 'https://api.cal.com/v2/bookings'
      };
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorType = 'TIMEOUT_ERROR';
      errorDetails = {
        message: 'Request timed out',
        timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000
      };
    } else if (error.response) {
      errorType = 'HTTP_ERROR';
      errorDetails = {
        status: error.response.status,
        statusText: error.response.statusText,
        responseData: error.response.data,
        responseHeaders: error.response.headers
      };
    } else if (error.request) {
      errorType = 'NO_RESPONSE';
      errorDetails = {
        message: 'Request was made but no response received from Cal.com API'
      };
    } else {
      errorType = 'REQUEST_ERROR';
      errorDetails = {
        message: error.message,
        code: error.code
      };
    }
    
    res.status(200).json({
      success: false,
      error: {
        type: errorType,
        message: error.message || 'Cal.com API request failed',
        details: errorDetails
      },
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        headers: error.response.headers,
        data: error.response.data
      } : null,
      metadata: {
        timestamp: new Date().toISOString(),
        executionTime: Date.now() - startTime
      }
    });
  }
});

// Export for Vercel serverless
export default app;

// Start server locally (only if not in Vercel environment)
if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    console.log(`🚀 Supabase RAG Middleware running on port ${PORT}`);
    console.log(`📡 Supabase Endpoint: http://localhost:${PORT}/api/execute`);
    console.log(`📞 Retell AI Endpoint: http://localhost:${PORT}/api/retellai-send-call-request`);
    console.log(`📧 Instantly Email UUID Endpoint: http://localhost:${PORT}/api/get-instantly-email-uuid`);
    console.log(`📨 Instantly Reply to Email Endpoint: http://localhost:${PORT}/api/instantly-reply-to-email`);
    console.log(`📅 Cal.com Appointment Booking Endpoint: http://localhost:${PORT}/api/cal-appointment-booking`);
    console.log(`❤️  Health check: http://localhost:${PORT}/health`);
  });
}

