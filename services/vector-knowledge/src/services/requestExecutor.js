import axios from 'axios';

/**
 * Executes the crafted API request with robust error handling
 * Always returns a result object (never throws)
 */
export async function executeRequest(craftedRequest) {
  const startTime = Date.now();
  
  const {
    method,
    url,
    headers = {},
    params = {},
    body = {},
    query = {}
  } = craftedRequest;

  try {
    // Validate URL
    if (!url || typeof url !== 'string') {
      return {
        success: false,
        error: {
          type: 'INVALID_URL',
          message: 'URL is missing or invalid',
          details: { url }
        },
        response: null,
        executionTime: Date.now() - startTime
      };
    }

    // Ensure URL has protocol
    let finalUrl = url;
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      finalUrl = `https://${url}`;
    }

    // Hardcoded Supabase API Key
    const SUPABASE_API_KEY = 'YOUR_SECRET';
    const SUPABASE_PROJECT_URL = 'https://YOUR-PROJECT.supabase.co';
    
    // Check if this is a Supabase API request and override Authorization header
    const isSupabaseRequest = finalUrl.includes('supabase.co') || finalUrl.includes(SUPABASE_PROJECT_URL);
    
    // Prepare headers - use hardcoded Supabase API key if it's a Supabase request
    const requestHeaders = {
      'Content-Type': 'application/json',
      'apikey': SUPABASE_API_KEY,
      ...headers
    };
    
    // Override Authorization header for Supabase requests
    if (isSupabaseRequest) {
      requestHeaders['Authorization'] = `Bearer ${SUPABASE_API_KEY}`;
      // Ensure Prefer header for Supabase (if not already set)
      if (!requestHeaders['Prefer']) {
        requestHeaders['Prefer'] = 'return=representation';
      }
    }

    // Prepare axios config
    const config = {
      method: method.toUpperCase(),
      url: finalUrl,
      headers: requestHeaders,
      params: query, // Query parameters
      timeout: parseInt(process.env.REQUEST_TIMEOUT) || 30000,
      validateStatus: () => true // Don't throw on any status code
    };

    // Add body for methods that support it
    if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
      if (Object.keys(body).length > 0) {
        config.data = body;
      }
    }

    // Add URL parameters if provided
    if (Object.keys(params).length > 0) {
      // Replace URL placeholders with params
      let urlWithParams = finalUrl;
      Object.keys(params).forEach(key => {
        urlWithParams = urlWithParams.replace(`{${key}}`, params[key]);
        urlWithParams = urlWithParams.replace(`:${key}`, params[key]);
      });
      finalUrl = urlWithParams;
      config.url = finalUrl;
    }

    // Execute the request
    const response = await axios(config);

    // Check if response indicates success (2xx status codes)
    const isSuccess = response.status >= 200 && response.status < 300;

    if (isSuccess) {
      return {
        success: true,
        error: null,
        response: {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          data: response.data
        },
        executionTime: Date.now() - startTime
      };
    } else {
      // Non-2xx status - still return success: false but with full details
      return {
        success: false,
        error: {
          type: 'HTTP_ERROR',
          message: `Request failed with status ${response.status}`,
          details: {
            status: response.status,
            statusText: response.statusText,
            responseData: response.data,
            responseHeaders: response.headers
          }
        },
        response: {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
          data: response.data
        },
        executionTime: Date.now() - startTime
      };
    }

  } catch (error) {
    // Handle different types of errors
    let errorType = 'UNKNOWN_ERROR';
    let errorDetails = {};

    if (error.code === 'ECONNREFUSED') {
      errorType = 'CONNECTION_REFUSED';
      errorDetails = {
        message: 'Connection refused - server may be down or URL is incorrect',
        url: finalUrl
      };
    } else if (error.code === 'ENOTFOUND') {
      errorType = 'DNS_ERROR';
      errorDetails = {
        message: 'DNS lookup failed - domain not found',
        url: finalUrl
      };
    } else if (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED') {
      errorType = 'TIMEOUT_ERROR';
      errorDetails = {
        message: 'Request timed out',
        timeout: config.timeout,
        url: finalUrl
      };
    } else if (error.response) {
      // Server responded with error status
      errorType = 'HTTP_ERROR';
      errorDetails = {
        status: error.response.status,
        statusText: error.response.statusText,
        responseData: error.response.data,
        responseHeaders: error.response.headers
      };
    } else if (error.request) {
      // Request was made but no response received
      errorType = 'NO_RESPONSE';
      errorDetails = {
        message: 'Request was made but no response received',
        url: finalUrl
      };
    } else {
      // Other errors
      errorType = 'REQUEST_ERROR';
      errorDetails = {
        message: error.message,
        code: error.code
      };
    }

    return {
      success: false,
      error: {
        type: errorType,
        message: error.message || 'Request execution failed',
        details: errorDetails
      },
      response: error.response ? {
        status: error.response.status,
        statusText: error.response.statusText,
        headers: error.response.headers,
        data: error.response.data
      } : null,
      executionTime: Date.now() - startTime
    };
  }
}

