import axios from 'axios';

/**
 * Uses AI to craft the perfect API request from the details provided by n8n agent
 */
export async function craftRequestWithAI(requestDetails) {
  const {
    method,
    url,
    headers = {},
    params = {},
    body = {},
    query = {},
    context = {},
    retryCount = 0
  } = requestDetails;

  // Webhook configuration
  const webhookUrl = process.env.AI_WEBHOOK_URL || 'https://your-n8n-host.example.com/webhook/hubspot-code-rag-ai';
  const webhookAuthToken = process.env.AI_WEBHOOK_AUTH_TOKEN || 'YOUR_SECRET';

  try {
    // Prepare the prompt for AI
    const prompt = `You are an expert API request crafting assistant. Your task is to analyze the provided API request details and craft the perfect, correct API request.

Original Request Details:
- Method: ${method}
- URL: ${url}
- Headers: ${JSON.stringify(headers, null, 2)}
- Query Parameters: ${JSON.stringify(query, null, 2)}
- URL Parameters: ${JSON.stringify(params, null, 2)}
- Body: ${JSON.stringify(body, null, 2)}
${retryCount > 0 ? `- Retry Count: ${retryCount} (this is a retry attempt)` : ''}
${Object.keys(context).length > 0 ? `- Additional Context: ${JSON.stringify(context, null, 2)}` : ''}

Your task:
1. Validate and correct the URL format
2. Ensure headers are properly formatted (especially Authorization, Content-Type, etc.)
3. Validate and structure the request body correctly
4. Handle query parameters properly
5. Fix any URL encoding issues
6. Ensure the request follows REST API best practices

Return ONLY a valid JSON object with this exact structure:
{
  "method": "HTTP_METHOD",
  "url": "corrected_url",
  "headers": {},
  "params": {},
  "body": {},
  "query": {}
}

Important:
- Use the corrected URL in the "url" field
- Include all necessary headers (especially Authorization if provided)
- Preserve all data from the original request
- Fix any obvious errors (URL encoding, missing protocols, etc.)
- Return ONLY the JSON, no explanations or markdown`;

    // Call AI webhook
    const aiResponse = await axios.post(
      webhookUrl,
      {
        prompt: prompt
      },
      {
        headers: {
          'Authorization': `Bearer ${webhookAuthToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 30000
      }
    );

    // Extract the crafted request from AI response
    let craftedRequest;
    let responseContent = '';
    
    // Handle webhook response - could be direct JSON or text with JSON
    if (typeof aiResponse.data === 'string') {
      responseContent = aiResponse.data;
    } else if (aiResponse.data.response) {
      responseContent = aiResponse.data.response;
    } else if (aiResponse.data.content) {
      responseContent = aiResponse.data.content;
    } else if (aiResponse.data.message) {
      responseContent = aiResponse.data.message;
    } else if (aiResponse.data.text) {
      responseContent = aiResponse.data.text;
    } else if (aiResponse.data.choices && aiResponse.data.choices[0]) {
      responseContent = aiResponse.data.choices[0].message?.content || aiResponse.data.choices[0].text || '';
    } else {
      // Try direct JSON
      craftedRequest = aiResponse.data;
    }
    
    // If we have text content, extract JSON from it
    if (responseContent && !craftedRequest) {
      const jsonMatch = responseContent.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        craftedRequest = JSON.parse(jsonMatch[0]);
      } else {
        // Try parsing the whole response
        try {
          craftedRequest = JSON.parse(responseContent);
        } catch (e) {
          // If parsing fails, use original request
          throw new Error('Could not parse AI response as JSON');
        }
      }
    }
    
    // If still no crafted request, use original
    if (!craftedRequest) {
      throw new Error('No valid crafted request received from AI');
    }

    // Validate and merge with original (fallback to original if AI fails)
    return {
      method: (craftedRequest.method || method).toUpperCase(),
      url: craftedRequest.url || url,
      headers: { ...headers, ...(craftedRequest.headers || {}) },
      params: { ...params, ...(craftedRequest.params || {}) },
      body: craftedRequest.body !== undefined ? craftedRequest.body : body,
      query: { ...query, ...(craftedRequest.query || {}) }
    };

  } catch (error) {
    console.error('Error in AI crafting:', error.message);
    // Fallback to original request if AI fails
    return {
      method: method.toUpperCase(),
      url,
      headers,
      params,
      body,
      query
    };
  }
}

